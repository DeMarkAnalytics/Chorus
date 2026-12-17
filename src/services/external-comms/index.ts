import { setTimeout as delay } from "node:timers/promises";
import logger from "@/lib/logger";
import { acquireExternalConnectionLock } from "./connection-lock";
import { HEALTH_HEARTBEAT_MS, flushSlackHealthNotice, recordSlackOutbound } from "./health";
import { SocketWatchdog, type HealthNotice } from "./watchdog";
import { InboundQueue, type InboundHandler } from "./inbound";
import { ProviderRegistry, type ReadRequest } from "./provider";
import { SlackProvider } from "./slack";
import { InboundWorker } from "./worker";
import { configuredSlackCompany, createInboundRouter } from "./routing";
import { drainAdminRelays } from "./admin-relay";
import { reconcileOutboundReceipts } from "./outbound-receipts";

const log = logger.child({ module: "external-comms" });
const SLACK = "slack";
const TICK_MS = 2_000;
const DAY_MS = 24 * 60 * 60 * 1_000;
const globalState = globalThis as typeof globalThis & {
  chorusExternalComms?: {
    registry: ProviderRegistry;
    handlers: Map<string, InboundHandler>;
    slack?: Promise<void>;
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

export function startExternalComms(): void {
  if (process.env.EXTERNAL_COMMS_SLACK_ENABLED !== "true" || state.slack) return;
  const appToken = process.env.SLACK_APP_TOKEN;
  const botToken = process.env.SLACK_BOT_TOKEN;
  const admin = process.env.EXTERNAL_COMMS_SLACK_ADMIN_USER_ID;
  const after = process.env.EXTERNAL_COMMS_SLACK_DM_HISTORY_AFTER || undefined;
  const quietDays = Number(process.env.EXTERNAL_COMMS_SUBSCRIPTION_QUIET_DAYS ?? 14);
  if (!appToken || !botToken || !admin || !Number.isFinite(quietDays) || quietDays <= 0) {
    log.error("Slack external communications requires app and bot tokens, an admin user ID, and a positive subscription quiet window");
    return;
  }
  if (process.env.CHORUS_USE_PGLITE === "1") {
    log.error("Slack external communications requires a PostgreSQL server for its dedicated connection lock");
    return;
  }

  if (after && !/^\d{1,13}(?:\.\d{1,6})?$/.test(after)) {
    log.error("EXTERNAL_COMMS_SLACK_DM_HISTORY_AFTER must be a Slack timestamp");
    return;
  }

  const queue = new InboundQueue(SLACK);
  const provider = new SlackProvider({
    appToken, botToken,
    subscribe: request => queue.subscribe(request),
    onOutbound: recordSlackOutbound,
  });
  state.registry.register(provider);
  const route = createInboundRouter(provider, quietDays * DAY_MS);
  state.slack = supervise(provider, queue, {
    adminConversation: {
      user: admin,
      open: async () => ({ channel: await provider.openDirectMessage(admin), after }),
    },
    quietWindowMs: quietDays * DAY_MS,
    route,
  });
}

interface ReplaySettings {
  route: InboundHandler;
  adminConversation: { user: string; open: () => Promise<ReadRequest> };
  quietWindowMs: number;
}

async function supervise(provider: SlackProvider, queue: InboundQueue, replay: ReplaySettings) {
  while (true) {
    try {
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
    await delay(TICK_MS, undefined, { ref: false });
  }
}

async function runOwnedSocket(
  lock: NonNullable<Awaited<ReturnType<typeof acquireExternalConnectionLock>>>,
  provider: SlackProvider,
  queue: InboundQueue,
  replay: ReplaySettings,
) {
  const worker = new InboundWorker(
    queue,
    replay.adminConversation,
    request => provider.readInbound(request),
    replay.quietWindowMs,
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
    if (!isReady(generation)) throw new Error("External socket has not published its health");
    await queue.persist(message);
    if (!isReady(generation)) throw new Error("External socket changed before acknowledging delivery");
  });
  const notices: HealthNotice[] = [];
  let publishingNotices: Promise<void> | undefined;
  let publishingAdminRelays: Promise<void> | undefined;
  let processingInbound: Promise<void> | undefined;
  const watchdog = new SocketWatchdog(provider, connected => {
    socketGeneration++;
    readyGeneration = undefined;
    if (!connected) worker.setConnected(false);
  }, notice => { notices.push(notice); }, lock.initialHealth);

  let lastPublished = "";
  let publishAt = 0;
  try {
    while (!lock.signal.aborted) {
      await lock.check();
      if (lock.signal.aborted) break;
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
          const recovered = await reconcileOutboundReceipts(provider, replay.quietWindowMs, current).catch(() => {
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
    await Promise.all([publishingNotices, publishingAdminRelays, processingInbound]);
  }
}
