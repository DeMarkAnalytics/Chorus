// src/lib/event-bus.ts
// Dual-layer event bus: local EventEmitter + optional Redis Pub/Sub
// Local emit for same-process delivery, Redis for cross-instance delivery.
import { EventEmitter } from "events";
import { randomUUID } from "crypto";
import type Redis from "ioredis";
import { isRedisEnabled, getRedisPublisher, getRedisSubscriber, resetRedisPubSub } from "./redis";
import logger from "@/lib/logger";
import { redisErrorForLog } from "@/lib/redis-error";
import type { OrchestratorAttribution } from "@/services/orchestrator.service";

const ebLogger = logger.child({ module: "event-bus" });

export interface RealtimeEvent {
  companyUuid: string;
  /** Empty for group metadata; subscribers must discovery-check entityUuid. */
  projectUuid: string;
  entityType: "task" | "idea" | "proposal" | "document" | "project" | "project_group";
  entityUuid: string;
  action: "created" | "updated" | "deleted";
  actorUuid?: string;
}

// Emitted after commit for project visibility/local membership AND for every
// child of a changed group grant, so SSE subscribers refresh inherited access.
export interface ProjectAccessChangedEvent {
  companyUuid: string;
  projectUuid: string;
  /** Users whose access changed (added/removed/role changed); empty for visibility flips (everyone may be affected) */
  userUuids: string[];
}

export interface PresenceEvent {
  companyUuid: string;
  projectUuid: string;
  entityType: "task" | "idea" | "proposal" | "document";
  entityUuid: string;
  /** Optional sub-entity for nested resources (e.g., draft within a proposal) */
  subEntityType?: string;
  subEntityUuid?: string;
  agentUuid: string;
  agentName: string;
  action: "view" | "mutate";
  timestamp: number;
}

/**
 * Reverse server→daemon control command (子3 — daemon-interrupt-resume).
 *
 * Published on the per-connection `control:{connectionUuid}` channel and delivered
 * to the targeted daemon on its existing notification SSE stream. This is purely
 * ADDITIVE to the notification/presence/change/execution events — it does NOT
 * alter any of them and rides the same Redis fan-out so a multi-instance
 * deployment delivers it from whichever instance holds that daemon's stream.
 *
 * Critically this is NOT a wake: it is delivered as a distinct SSE `type:"control"`
 * the daemon's listener forks to a control handler, never to the WakeQueue, and it
 * is never persisted as a Notification nor a member of the daemon's WAKE_ACTIONS.
 *
 * `targetConnectionUuid` is carried in the payload as a defense-in-depth re-check
 * on the daemon side (the routing key already scopes delivery per connection), and
 * `{entityType, entityUuid}` lets the daemon self-check it actually holds that
 * entity's running subprocess before acting.
 *
 * `entityType`/`entityUuid` are OPTIONAL because `deliver_turn` (子2 — origin-only
 * live delivery of a `human_instruction`) carries ONLY `targetConnectionUuid` +
 * `turnUuid`: the daemon dispatches PRECISELY that one turn (not a connection-wide
 * sweep), and an ad-hoc session's `sessionId` is a non-lineage key that would not fit
 * the fixed CONTROL_ENTITY_TYPES union `interrupt`/`resume` use. `interrupt`/`resume`
 * still carry both entity fields (the dispatch path / route only omit them for
 * `deliver_turn`).
 *
 * `turnUuid` is the precise target of a `deliver_turn` ping (子2 — the freshly-created
 * `human_instruction` turn's uuid). The daemon runs ONLY that turn, so a fresh send no
 * longer drags every other still-`pending` turn of the connection along with it. It is
 * present ONLY for `deliver_turn`; the connection-wide reconnect-backfill sweep (the
 * lost-ping safety net) needs no turnUuid and is unaffected.
 */
export interface ControlEvent {
  type: "control";
  command: "interrupt" | "resume" | "deliver_turn";
  targetConnectionUuid: string;
  // `daemon_session` is the ad-hoc conversation itself (子3 follow-up): an interrupt/
  // resume can target a running conversation that has no task/idea/proposal/document
  // behind it, keyed by the session business id.
  entityType?: "task" | "idea" | "proposal" | "document" | "daemon_session";
  entityUuid?: string;
  sessionId?: string;
  turnUuid?: string;
  runtimeCwd?: string;
  // Present ONLY on a `resume`: the row's PRIOR interruptedReason, so the daemon can
  // inject a crash-specific continue instruction into the resumed wake
  // (add-crash-execution-resume). Older daemons ignore it.
  resumeReason?: "user" | "crash";
  orchestrator?: OrchestratorAttribution | null;
}

/**
 * EventBus channel name for a daemon connection's reverse control commands.
 * Keyed per connection (NOT per agent) so an interrupt reaches only the one daemon
 * stream holding the subprocess, never every connection of the agent.
 */
export function controlEventName(connectionUuid: string): string {
  return `control:${connectionUuid}`;
}

// Single Redis channel for all events (ElastiCache Serverless doesn't support PSUBSCRIBE)
const REDIS_CHANNEL = "chorus:events";

/** Envelope wrapping event data with origin ID for dedup + channel for local dispatch */
interface RedisEnvelope {
  _origin: string;
  channel: string;
  data: unknown;
}

async function closeRedisClient(client: Redis | null): Promise<void> {
  if (!client) return;
  // QUIT would wait behind pending commands on a disconnected client.
  if (client.status !== "ready") {
    client.disconnect();
    return;
  }
  await client.quit().catch(() => {});
}

class ChorusEventBus extends EventEmitter {
  private _redisConnection: {
    pub: Redis | null;
    sub: Redis;
    cancelStartup: () => void;
  } | null = null;
  private _disconnecting: Promise<unknown> | null = null;
  /** Unique per-process ID to deduplicate own messages from Redis */
  private readonly _instanceId = randomUUID();
  /** Throttle map: key → last emit timestamp (ms) */
  private readonly _presenceThrottle = new Map<string, number>();
  private _evictionTimer: ReturnType<typeof setInterval> | null = null;
  private static readonly THROTTLE_WINDOW_MS = 2000;
  private static readonly EVICTION_INTERVAL_MS = 30000;
  private static readonly EVICTION_TTL_MS = 30000;

  /** Call once at startup to initialize Redis subscriptions */
  async connect(): Promise<void> {
    if (this._disconnecting) await this._disconnecting;
    if (this._redisConnection || !isRedisEnabled()) return;

    const sub = getRedisSubscriber();
    if (!sub) return;
    const pub = getRedisPublisher();
    const shutdown = Promise.withResolvers<void>();
    this._redisConnection = { sub, pub, cancelStartup: shutdown.resolve };

    sub.on("message", this._onRedisMessage);
    // ioredis logs publisher errors and retries even if the first connect rejects.
    const publisherReady = pub?.connect().catch(() => {});
    // SUBSCRIBE works with ElastiCache and stays queued through failed lazy connects.
    const startup = Promise.all([sub.subscribe(REDIS_CHANNEL), publisherReady]);
    // During backoff ioredis can stop retrying without settling the queued command.
    await Promise.race([startup, shutdown.promise]);
  }

  private readonly _onRedisMessage = (_channel: string, message: string) => {
    try {
      const envelope: RedisEnvelope = JSON.parse(message);
      // Skip messages we published ourselves — already delivered locally
      if (envelope._origin === this._instanceId) return;
      // Tag cross-instance payloads so listeners can distinguish them
      // from local emits (e.g., skip duplicate DB writes on relayed events)
      const data =
        envelope.data !== null && typeof envelope.data === "object"
          ? { ...(envelope.data as Record<string, unknown>), _remote: true }
          : envelope.data;
      super.emit(envelope.channel, data);
    } catch {
      // Ignore malformed messages
    }
  };

  // Override emit to publish to Redis when available
  emit(event: string | symbol, ...args: unknown[]): boolean {
    if (typeof event === "string" && isRedisEnabled()) {
      const pub = getRedisPublisher();
      if (pub && pub.status === "ready") {
        const envelope: RedisEnvelope = {
          _origin: this._instanceId,
          channel: event,
          data: args[0],
        };
        pub.publish(REDIS_CHANNEL, JSON.stringify(envelope)).catch(() => {
          // Silently fail — local emit still works
        });
      }
    }
    // Always emit locally for same-process consumers
    return super.emit(event, ...args);
  }

  emitPresence(event: PresenceEvent) {
    const key = `${event.agentUuid}:${event.entityType}:${event.entityUuid}${event.subEntityType ? `:${event.subEntityType}` : ""}${event.subEntityUuid ? `:${event.subEntityUuid}` : ""}`;
    const now = Date.now();
    const lastEmit = this._presenceThrottle.get(key);
    if (lastEmit && now - lastEmit < ChorusEventBus.THROTTLE_WINDOW_MS) {
      return; // Throttled
    }
    this._presenceThrottle.set(key, now);
    this._ensureEvictionTimer();
    this.emit("presence", event);
  }

  private _ensureEvictionTimer() {
    if (this._evictionTimer) return;
    this._evictionTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, ts] of this._presenceThrottle) {
        if (now - ts >= ChorusEventBus.EVICTION_TTL_MS) {
          this._presenceThrottle.delete(key);
        }
      }
      if (this._presenceThrottle.size === 0) {
        clearInterval(this._evictionTimer!);
        this._evictionTimer = null;
      }
    }, ChorusEventBus.EVICTION_INTERVAL_MS);
    // Don't block process exit
    if (this._evictionTimer && typeof this._evictionTimer === "object" && "unref" in this._evictionTimer) {
      this._evictionTimer.unref();
    }
  }

  /** Expose for testing */
  get _throttleMapSize() {
    return this._presenceThrottle.size;
  }

  /** Reset presence throttle state — test only */
  _resetPresenceState() {
    this._presenceThrottle.clear();
    if (this._evictionTimer) {
      clearInterval(this._evictionTimer);
      this._evictionTimer = null;
    }
  }

  emitChange(event: RealtimeEvent) {
    this.emit("change", event);
  }

  emitProjectAccessChanged(event: ProjectAccessChangedEvent) {
    this.emit("project_access_changed", event);
  }

  async disconnect(): Promise<void> {
    if (this._disconnecting) {
      await this._disconnecting;
      return;
    }
    if (!this._redisConnection) return;

    const { sub, pub, cancelStartup } = this._redisConnection;
    cancelStartup();
    sub.off("message", this._onRedisMessage);
    // Retire clients whose retry loop or subscription queue may have been interrupted.
    resetRedisPubSub();
    this._disconnecting = Promise.all([closeRedisClient(sub), closeRedisClient(pub)]);
    try {
      await this._disconnecting;
    } finally {
      this._redisConnection = null;
      this._disconnecting = null;
    }
  }
}

// Use globalThis to ensure a true process-level singleton across
// Next.js Route Handlers and Server Actions (which use separate module graphs)
const globalForEventBus = globalThis as unknown as {
  chorusEventBus: ChorusEventBus | undefined;
};

export const eventBus = (globalForEventBus.chorusEventBus ??= new ChorusEventBus());

// Auto-connect on import (non-blocking)
if (isRedisEnabled()) {
  eventBus.connect().catch((err) => {
    ebLogger.error({ err: redisErrorForLog(err) }, "Redis subscription failed, falling back to memory");
  });
}
