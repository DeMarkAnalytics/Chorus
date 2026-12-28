import { setTimeout as delay } from "node:timers/promises";
import logger from "@/lib/logger";
import { acquireExternalConnectionLock } from "./connection-lock";
import { HEALTH_HEARTBEAT_MS, flushHealthNotice, recordOutbound } from "./health";
import { SocketWatchdog, type HealthNotice } from "./watchdog";
import { InboundQueue, type InboundHandler } from "./inbound";
import { ProviderRegistry, wasRejected, type ExternalChannelProvider, type ExternalProviderModule } from "./provider";
import { currentSettings, currentValues, type ConfigValues } from "./settings";
import { InboundWorker } from "./worker";
import { configuredCompany, createInboundRouter } from "./routing";
import { drainAdminRelays } from "./admin-relay";
import { reconcileOutboundReceipts } from "./outbound-receipts";
import { drainUserNotices } from "./user-notices";

const log = logger.child({ module: "external-comms" });
const TICK_MS = 2_000;

/** What one provider needs to run. Nothing in it is shared with another provider. */
interface Runner {
  extension: ExternalProviderModule;
  queue: InboundQueue;
  provider: ExternalChannelProvider;
  /** `connectionKey` of the credentials the provider holds. */
  credentials: string;
  running?: Promise<void>;
  stop?: AbortController;
}

const globalState = globalThis as typeof globalThis & {
  chorusExternalComms?: {
    registry: ProviderRegistry;
    handlers: Map<string, InboundHandler>;
    runners: Map<string, Runner>;
  };
};
const state: NonNullable<typeof globalState.chorusExternalComms> = globalState.chorusExternalComms ??= {
  registry: new ProviderRegistry(),
  handlers: new Map(),
  runners: new Map(),
};

export const externalProviders = state.registry;

export function registerExternalInboundHandler(provider: string, handler: InboundHandler): () => void {
  state.handlers.set(provider, handler);
  return () => {
    if (state.handlers.get(provider) === handler) state.handlers.delete(provider);
  };
}

// Settings that need a new socket (and worker) when they change; everything else is read live.
function socketKey(extension: ExternalProviderModule): string {
  const values = currentValues(extension);
  return [extension.connectionKey(values), extension.commonSettings(values).adminUser].join("\0");
}

function startProblem(extension: ExternalProviderModule, values: ConfigValues): string | undefined {
  const { adminUser, subscriptionWindowMs } = extension.commonSettings(values);
  if (!adminUser) return "an admin user ID is required";
  if (!Number.isFinite(subscriptionWindowMs) || subscriptionWindowMs <= 0) return "the subscription quiet window must be positive";
  return extension.startProblem?.(values);
}

function createRunner(extension: ExternalProviderModule, values: ConfigValues): Runner {
  const { id } = extension;
  const queue = new InboundQueue(id);
  const provider = extension.create(values, {
    subscribe: request => queue.subscribe(request),
    onOutbound: result => recordOutbound(id, result),
  });
  state.registry.register(provider);
  const runner = { extension, queue, provider, credentials: extension.connectionKey(values) };
  state.runners.set(id, runner);
  return runner;
}

// Idempotent: starts the provider's runner when its current settings enable it, stops it when they do not.
export function startExternalComms(extension: ExternalProviderModule): void {
  const { id, displayName } = extension;
  const existing = state.runners.get(id);
  const values = currentValues(extension);
  if (!extension.commonSettings(values).enabled) {
    existing?.stop?.abort();
    return;
  }
  const problem = startProblem(extension, values);
  if (problem) {
    log.error({ provider: id }, `${displayName} external communications cannot start: ${problem}`);
    existing?.stop?.abort(); // Unusable settings must not leave a runner on the old credentials.
    return;
  }
  if (existing?.running) return;
  if (process.env.CHORUS_USE_PGLITE === "1") {
    log.error({ provider: id }, `${displayName} external communications requires a PostgreSQL server for its dedicated connection lock`);
    return;
  }

  const runner = existing ?? createRunner(extension, values);
  const route = createInboundRouter(runner.provider, () => currentSettings(extension).subscriptionWindowMs);
  const stop = runner.stop = new AbortController();
  runner.running = supervise(runner, { route, stop: stop.signal }).finally(() => {
    if (runner.stop !== stop) return;
    runner.running = undefined;
    runner.stop = undefined;
    // Re-enabled while this runner was still draining.
    if (!stop.signal.aborted) return;
    try {
      startExternalComms(extension);
    } catch {
      log.error({ provider: id }, "Could not restart external communications");
    }
  });
}

interface ReplaySettings {
  route: InboundHandler;
  stop: AbortSignal;
}

async function supervise(runner: Runner, replay: ReplaySettings) {
  const { extension, provider } = runner;
  while (!replay.stop.aborted) {
    try {
      const values = currentValues(extension);
      const credentials = extension.connectionKey(values);
      if (credentials !== runner.credentials && !startProblem(extension, values)) {
        provider.configure(values);
        runner.credentials = credentials;
      }
      const lock = await acquireExternalConnectionLock(provider.id);
      if (lock) {
        log.info({ provider: provider.id, pid: process.pid }, "External socket ownership acquired");
        try {
          await runOwnedSocket(lock, runner, replay);
        } finally {
          await lock.close({ switchedOff: replay.stop.aborted });
        }
      }
    } catch {
      log.warn({ provider: provider.id }, "External socket ownership unavailable and will retry");
    }
    await delay(TICK_MS, undefined, { ref: false, signal: replay.stop }).catch(() => {});
  }
}

async function runOwnedSocket(
  lock: NonNullable<Awaited<ReturnType<typeof acquireExternalConnectionLock>>>,
  { extension, queue, provider }: Runner,
  replay: ReplaySettings,
) {
  const startedKey = socketKey(extension);
  const { adminUser, historyStart: after } = currentSettings(extension);
  const admin = adminUser!;
  const settings = () => currentSettings(extension);
  const worker = new InboundWorker(
    queue,
    { user: admin, open: async () => ({ channel: await provider.openDirectMessage(admin), after }) },
    request => provider.readInbound(request),
    () => settings().subscriptionWindowMs,
    () => state.handlers.get(provider.id) ?? replay.route,
    () => !lock.signal.aborted,
    request => provider.send(request),
    provider.capabilities.sendReceipts ? undefined : error => wasRejected(provider, error),
  );
  let socketGeneration = 0;
  let readyGeneration: number | undefined;
  const isReady = (generation: number) => readyGeneration === generation && !lock.signal.aborted;
  const unsubscribe = provider.onInbound(async (message) => {
    if (lock.signal.aborted) throw new Error("External socket ownership lost");
    if (!message.directMessage && !message.thread) return;
    const generation = socketGeneration;
    // Save early DMs that a replacement owner may not be able to backfill.
    await queue.persist(message);
    if (!isReady(generation)) throw new Error("External socket changed before acknowledging delivery");
  });
  const notices: HealthNotice[] = [];
  let publishingNotices: Promise<void> | undefined;
  let publishingAdminRelays: Promise<void> | undefined;
  let publishingUserNotices: Promise<void> | undefined;
  let processingInbound: Promise<void> | undefined;
  const watchdog = new SocketWatchdog(provider, connected => {
    socketGeneration++;
    readyGeneration = undefined;
    if (!connected) worker.setConnected(false);
  }, notice => { notices.push(notice); }, lock.outage, () => settings().watchdog);

  let lastPublished = "";
  let publishAt = 0;
  try {
    // Leaving the loop releases the lock; supervise() then reconnects with the new credentials or admin.
    const owned = () => !lock.signal.aborted && !replay.stop.aborted && socketKey(extension) === startedKey;
    while (owned()) {
      await lock.check();
      if (!owned()) break;
      const now = Date.now();
      void watchdog.tick(now);
      const generation = socketGeneration;
      const snapshot = { ...watchdog.snapshot(now), lastInboundAt: provider.health().lastInboundAt };
      const serialized = JSON.stringify(snapshot);
      const opening = snapshot.connected && readyGeneration !== generation;
      if (opening || serialized !== lastPublished || now >= publishAt || notices.length) {
        const pending = notices.splice(0);
        await lock.publishHealth(snapshot, pending);
        lastPublished = serialized;
        publishAt = now + HEALTH_HEARTBEAT_MS;
        // Only a committed snapshot from this socket can open its delivery gate.
        if (opening && generation === socketGeneration && !lock.signal.aborted) {
          readyGeneration = generation;
          worker.setConnected(true);
          log.info({ provider: provider.id, pid: process.pid }, "External socket connected");
        }
      }
      if (!processingInbound && isReady(generation)) {
        const current = () => isReady(generation);
        processingInbound = (async () => {
          const receiptCompanyUuid = await configuredCompany(provider.id);
          const recovered = await reconcileOutboundReceipts(provider, settings().subscriptionWindowMs, current).catch(() => {
            log.warn({ provider: provider.id }, "Could not reconcile outbound receipts and will retry");
            return undefined;
          });
          if (current()) await worker.tick({ receiptCompanyUuid, recovered });
        })().catch(() => {
          log.warn({ provider: provider.id }, "Could not process inbound replies and will retry");
        }).finally(() => { processingInbound = undefined; });
      }
      if (!lock.signal.aborted && !publishingAdminRelays) {
        publishingAdminRelays = drainAdminRelays(provider, () => !lock.signal.aborted).catch(() => {
          log.warn({ provider: provider.id }, "Could not drain admin relays and will retry");
        }).finally(() => { publishingAdminRelays = undefined; });
      }
      if (!lock.signal.aborted && !publishingUserNotices) {
        publishingUserNotices = drainUserNotices(provider, () => !lock.signal.aborted).catch(() => {
          log.warn({ provider: provider.id }, "Could not drain user notices and will retry");
        }).finally(() => { publishingUserNotices = undefined; });
      }
      if (!lock.signal.aborted && !publishingNotices) {
        publishingNotices = flushHealthNotice(provider.id, () => !lock.signal.aborted).catch(() => {
          log.warn({ provider: provider.id }, "Could not send health notifications and will retry");
        }).finally(() => { publishingNotices = undefined; });
      }
      await delay(TICK_MS, undefined, { ref: false, signal: lock.signal }).catch(() => {});
    }
  } finally {
    unsubscribe();
    await watchdog.stop();
    await Promise.all([publishingNotices, publishingAdminRelays, publishingUserNotices, processingInbound]);
  }
}
