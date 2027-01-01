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
  entityType: "task" | "idea" | "proposal" | "document" | "project" | "project_group" | "swarm_run";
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

/**
 * A task changed that tasks in other projects wait for. Server only: `projectUuid` names a project that a viewer
 * of a waiting task may not see, so never send this event to a client.
 */
export interface DependencyChangedEvent {
  companyUuid: string;
  /** The project of the changed task. */
  projectUuid: string;
  waitingTasks: { uuid: string; projectUuid: string }[];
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
  // `swarm_worker` (add-swarm-run-single-agent): an interrupt of one swarm attempt,
  // addressed `swarm_worker:<workerUuid>` + the attempt's `sessionId`.
  entityType?: "task" | "idea" | "proposal" | "document" | "daemon_session" | "swarm_worker";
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

const CONTROL_EVENT_PREFIX = "control:";

/**
 * EventBus channel name for a daemon connection's reverse control commands.
 * Keyed per connection (NOT per agent) so an interrupt reaches only the one daemon
 * stream holding the subprocess, never every connection of the agent.
 */
export function controlEventName(connectionUuid: string): string {
  return `${CONTROL_EVENT_PREFIX}${connectionUuid}`;
}

// Single Redis channel for all events (ElastiCache Serverless doesn't support PSUBSCRIBE)
const REDIS_CHANNEL = "chorus:events";

/** Envelope wrapping event data with origin ID for dedup + channel for local dispatch */
interface RedisEnvelope {
  _origin: string;
  channel: string;
  data: unknown;
}

// While the publisher is not ready, events for other instances wait in a short list
// instead of being dropped. The limits keep a long Redis outage from filling memory.
const KEPT_EVENTS_MAX = 500;
const KEPT_EVENTS_MAX_AGE_MS = 15_000;
// Serialized length. A notification can carry free text (titles, an instruction),
// so the number of events alone does not limit the memory.
const KEPT_EVENT_MAX_LENGTH = 16_000;

/** A serialized envelope waiting for the publisher, with the time it was emitted. */
interface KeptEvent {
  message: string;
  at: number;
}

/**
 * Only events that are still correct a few seconds later, and normally small, are kept.
 * Everything else is dropped for other instances while the publisher is not ready:
 * a late `interrupt` or `resume` could hit a newer run, `browse_directory` has its
 * own deadline, presence is short-lived, an old execution snapshot could replace a
 * newer one, and transcript or session activity events have no real size limit.
 */
function isKeptUntilPublisherReady(channel: string, data: unknown): boolean {
  if (["change", "dependency_changed", "project_access_changed", "account_access_changed"].includes(channel)) {
    return true;
  }
  if (channel.startsWith("notification:")) return true;
  if (channel.startsWith(CONTROL_EVENT_PREFIX)) {
    return (data as { command?: unknown } | null | undefined)?.command === "deliver_turn";
  }
  return false;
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
  /** Events emitted while the publisher was not ready, oldest first */
  private _keptEvents: KeptEvent[] = [];
  /** Set by the first dropped event of an outage */
  private _keptEventsDropWarned = false;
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
    pub?.on("ready", this._onPublisherReady);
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

  private readonly _onPublisherReady = () => {
    const pub = this._redisConnection?.pub;
    if (pub) this._sendKeptEvents(pub);
  };

  private _publish(pub: Redis, message: string) {
    pub.publish(REDIS_CHANNEL, message).catch(() => {
      // Silently fail — local emit still works
    });
  }

  /** One warning per outage, however many events are dropped. */
  private _warnKeptEventDropped() {
    if (this._keptEventsDropWarned) return;
    this._keptEventsDropWarned = true;
    ebLogger.warn(
      { maxEvents: KEPT_EVENTS_MAX, maxAgeMs: KEPT_EVENTS_MAX_AGE_MS, maxLength: KEPT_EVENT_MAX_LENGTH },
      "Redis publisher not ready: dropping events for other instances that are too old, too many or too large",
    );
  }

  private _dropOldestKeptEvent() {
    this._keptEvents.shift();
    this._warnKeptEventDropped();
  }

  private _dropExpiredKeptEvents(now: number) {
    while (this._keptEvents.length > 0 && now - this._keptEvents[0].at > KEPT_EVENTS_MAX_AGE_MS) {
      this._dropOldestKeptEvent();
    }
  }

  private _keepEvent(message: string) {
    if (message.length > KEPT_EVENT_MAX_LENGTH) {
      this._warnKeptEventDropped();
      return;
    }
    const now = Date.now();
    this._dropExpiredKeptEvents(now);
    if (this._keptEvents.length >= KEPT_EVENTS_MAX) this._dropOldestKeptEvent();
    this._keptEvents.push({ message, at: now });
  }

  /** Sends what was kept, oldest first, once the publisher is ready. */
  private _sendKeptEvents(pub: Redis) {
    if (this._keptEvents.length > 0) {
      this._dropExpiredKeptEvents(Date.now());
      const kept = this._keptEvents;
      this._keptEvents = [];
      for (const { message } of kept) this._publish(pub, message);
    }
    // The next outage gets its own warning.
    this._keptEventsDropWarned = false;
  }

  private _serialize(channel: string, data: unknown): string {
    const envelope: RedisEnvelope = { _origin: this._instanceId, channel, data };
    return JSON.stringify(envelope);
  }

  // Override emit to publish to Redis when available
  emit(event: string | symbol, ...args: unknown[]): boolean {
    if (typeof event === "string" && isRedisEnabled()) {
      const pub = getRedisPublisher();
      if (pub?.status === "ready") {
        const message = this._serialize(event, args[0]);
        // ioredis sets the status one tick before its "ready" event, so kept
        // events may still be waiting here. They go first to keep the order.
        this._sendKeptEvents(pub);
        this._publish(pub, message);
      } else if (pub && pub === this._redisConnection?.pub && isKeptUntilPublisherReady(event, args[0])) {
        // Events are only kept for the publisher that connect() listens to.
        this._keepEvent(this._serialize(event, args[0]));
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

  emitDependencyChanged(event: DependencyChangedEvent) {
    this.emit("dependency_changed", event);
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
    pub?.off("ready", this._onPublisherReady);
    this._keptEvents = [];
    this._keptEventsDropWarned = false;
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
