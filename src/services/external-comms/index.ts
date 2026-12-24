import { setTimeout as delay } from "node:timers/promises";
import logger from "@/lib/logger";
import { slackSettings } from "./slack-settings";
import type { SlackSettings } from "./config/slack-config";
import { acquireExternalConnectionLock } from "./connection-lock";
import { HEALTH_HEARTBEAT_MS, flushSlackHealthNotice, recordSlackOutbound } from "./health";
import { SocketWatchdog, type HealthNotice } from "./watchdog";
import { InboundQueue, type InboundHandler } from "./inbound";
import { ProviderRegistry } from "./provider";
import { SlackProvider } from "./slack";
import { InboundWorker } from "./worker";
import { configuredSlackCompany, createInboundRouter } from "./routing";
import { drainAdminRelays } from "./admin-relay";
import { reconcileOutboundReceipts } from "./outbound-receipts";
import { drainUserNotices } from "./user-notices";

const log = logger.child({ module: "external-comms" });
const SLACK = "slack";
const TICK_MS = 2_000;
const globalState = globalThis as typeof globalThis & {
  chorusExternalComms?: {
    registry: ProviderRegistry;
    handlers: Map<string, InboundHandler>;
    slack?: Promise<void>;
    stop?: AbortController;
    provider?: SlackProvider;
    queue?: InboundQueue;
    tokens?: string;
  };
};
const state: NonNullable<typeof globalState.chorusExternalComms> = globalState.chorusExternalComms ??= {
  registry: new ProviderRegistry(),
  handlers: new Map(),
};

export const externalProviders = state.registry;

export function registerExternalInboundHandler(provider: string, handler: InboundHandler): () => void {
  state.handlers.set(provider, handler);
  return () => {
    if (state.handlers.get(provider) === handler) state.handlers.delete(provider);
  };
}

// Settings that need a new socket (and worker) when they change; everything else is read live.
const tokenKey = ({ appToken, botToken }: SlackSettings) => [appToken, botToken].join("\0");
const connectionKey = (settings: SlackSettings) => [tokenKey(settings), settings.adminUserId].join("\0");

// Idempotent: starts the Slack runner when the current settings enable it, stops it when they do not.
export function startExternalComms(): void {
  const settings = slackSettings();
  if (!settings.enabled) {
    state.stop?.abort();
    return;
  }
  const { appToken, botToken, adminUserId } = settings;
  const quietWindowMs = settings.subscriptionWindowMs;
  if (!appToken || !botToken || !adminUserId || !Number.isFinite(quietWindowMs) || quietWindowMs <= 0) {
    log.error("Slack external communications requires app and bot tokens, an admin user ID, and a positive subscription quiet window");
    state.stop?.abort(); // Unusable settings must not leave a runner on the old credentials.
    return;
  }
  if (state.slack) return;
  if (process.env.CHORUS_USE_PGLITE === "1") {
    log.error("Slack external communications requires a PostgreSQL server for its dedicated connection lock");
    return;
  }

  const after = process.env.EXTERNAL_COMMS_SLACK_DM_HISTORY_AFTER || undefined;
  if (after && !/^\d{1,13}(?:\.\d{1,6})?$/.test(after)) {
    log.error("EXTERNAL_COMMS_SLACK_DM_HISTORY_AFTER must be a Slack timestamp");
    return;
  }

  const queue = state.queue ??= new InboundQueue(SLACK);
  let provider = state.provider;
  if (!provider) {
    provider = state.provider = new SlackProvider({
      appToken, botToken,
      subscribe: request => queue.subscribe(request),
      onOutbound: recordSlackOutbound,
    });
    state.tokens = tokenKey(settings);
    state.registry.register(provider);
  }
  const route = createInboundRouter(provider, () => slackSettings().subscriptionWindowMs);
  const stop = state.stop = new AbortController();
  state.slack = supervise(provider, queue, { route, after, stop: stop.signal }).finally(() => {
    if (state.stop !== stop) return;
    state.slack = undefined;
    state.stop = undefined;
    // Re-enabled while this runner was still draining.
    if (!stop.signal.aborted) return;
    try {
      startExternalComms();
    } catch {
      log.error("Could not restart Slack external communications");
    }
  });
}

interface ReplaySettings {
  route: InboundHandler;
  after?: string;
  stop: AbortSignal;
}

async function supervise(provider: SlackProvider, queue: InboundQueue, replay: ReplaySettings) {
  while (!replay.stop.aborted) {
    try {
      const settings = slackSettings();
      const tokens = tokenKey(settings);
      if (settings.appToken && settings.botToken && tokens !== state.tokens) {
        provider.setTokens({ appToken: settings.appToken, botToken: settings.botToken });
        state.tokens = tokens;
      }
      const lock = await acquireExternalConnectionLock(provider.id);
      if (lock) {
        log.info({ provider: provider.id, pid: process.pid }, "External socket ownership acquired");
        try {
          await runOwnedSocket(lock, provider, queue, replay);
        } finally {
          await lock.close();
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
  provider: SlackProvider,
  queue: InboundQueue,
  replay: ReplaySettings,
) {
  const started = slackSettings();
  const startedKey = connectionKey(started);
  const admin = started.adminUserId!;
  const worker = new InboundWorker(
    queue,
    { user: admin, open: async () => ({ channel: await provider.openDirectMessage(admin), after: replay.after }) },
    request => provider.readInbound(request),
    () => slackSettings().subscriptionWindowMs,
    () => state.handlers.get(provider.id) ?? replay.route,
    () => !lock.signal.aborted,
    request => provider.send(request),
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
  }, notice => { notices.push(notice); }, lock.initialHealth, () => slackSettings().watchdog);

  let lastPublished = "";
  let publishAt = 0;
  try {
    // Leaving the loop releases the lock; supervise() then reconnects with the new tokens or admin.
    const owned = () => !lock.signal.aborted && !replay.stop.aborted && connectionKey(slackSettings()) === startedKey;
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
          const receiptCompanyUuid = await configuredSlackCompany();
          const recovered = await reconcileOutboundReceipts(provider, slackSettings().subscriptionWindowMs, current).catch(() => {
            log.warn("Could not reconcile Slack outbound receipts and will retry");
            return undefined;
          });
          if (current()) await worker.tick({ receiptCompanyUuid, recovered });
        })().catch(() => {
          log.warn("Could not process Slack inbound replies and will retry");
        }).finally(() => { processingInbound = undefined; });
      }
      if (!lock.signal.aborted && !publishingAdminRelays) {
        publishingAdminRelays = drainAdminRelays(provider, () => !lock.signal.aborted).catch(() => {
          log.warn("Could not drain Slack admin relays and will retry");
        }).finally(() => { publishingAdminRelays = undefined; });
      }
      if (!lock.signal.aborted && !publishingUserNotices) {
        publishingUserNotices = drainUserNotices(provider, () => !lock.signal.aborted).catch(() => {
          log.warn("Could not drain Slack user notices and will retry");
        }).finally(() => { publishingUserNotices = undefined; });
      }
      if (!lock.signal.aborted && !publishingNotices) {
        publishingNotices = flushSlackHealthNotice(() => !lock.signal.aborted).catch(() => {
          log.warn("Could not send Slack health notifications and will retry");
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
