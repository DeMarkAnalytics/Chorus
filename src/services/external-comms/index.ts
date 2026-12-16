import { setTimeout as delay } from "node:timers/promises";
import logger from "@/lib/logger";
import { acquireExternalConnectionLock } from "./connection-lock";
import { HEALTH_HEARTBEAT_MS, notifySlackHealth, recordSlackOutbound } from "./health";
import { SocketWatchdog, type HealthNotice } from "./watchdog";
import { InboundQueue, type InboundHandler } from "./inbound";
import { ProviderRegistry, type ReadRequest } from "./provider";
import { SlackProvider } from "./slack";
import { InboundWorker } from "./worker";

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
  state.slack = supervise(provider, queue, {
    adminConversation: async () => ({ channel: await provider.openDirectMessage(admin), after }),
    quietWindowMs: quietDays * DAY_MS,
  });
}

interface ReplaySettings {
  adminConversation: () => Promise<ReadRequest>;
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
    () => state.handlers.get(provider.id),
    () => !lock.signal.aborted,
  );
  const unsubscribe = provider.onInbound(async (message) => {
    if (lock.signal.aborted) throw new Error("External socket ownership lost");
    await queue.persist(message);
  });
  const notices: HealthNotice[] = [];
  let publishingNotices: Promise<void> | undefined;
  const watchdog = new SocketWatchdog(provider, connected => {
    worker.setConnected(connected);
    if (connected) {
      log.info({ provider: provider.id, pid: process.pid }, "External socket connected");
      void worker.tick();
    }
  }, notice => { notices.push(notice); });

  let lastPublished = "";
  let publishAt = 0;
  try {
    while (!lock.signal.aborted) {
      await lock.check();
      if (lock.signal.aborted) break;
      const now = Date.now();
      void watchdog.tick(now);
      void worker.tick();
      const snapshot = { ...watchdog.snapshot(now), lastInboundAt: provider.health().lastInboundAt };
      const serialized = JSON.stringify(snapshot);
      if (serialized !== lastPublished || now >= publishAt) {
        await lock.publishHealth(snapshot);
        lastPublished = serialized;
        publishAt = now + HEALTH_HEARTBEAT_MS;
      }
      if (!lock.signal.aborted && notices.length && !publishingNotices) {
        publishingNotices = notifySlackHealth(notices[0]).then(() => { notices.shift(); }).catch(() => {
          log.warn("Could not send Slack health notifications and will retry");
        }).finally(() => { publishingNotices = undefined; });
      }
      await delay(TICK_MS, undefined, { ref: false, signal: lock.signal }).catch(() => {});
    }
  } finally {
    unsubscribe();
    await watchdog.stop();
    await publishingNotices;
  }
}
