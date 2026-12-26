// Wakes a stopped agent from the Pending list, now or when it can run again, and hides a stop from the list.

import { randomUUID } from "node:crypto";
import type { DaemonConnection, DaemonExecution, PendingStopDecision, Prisma } from "@/generated/prisma/client";
import { didUpdate } from "@/lib/conditional-update";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { executionSessionId } from "@/lib/session-anchor";
import { isCliLeased } from "@/services/daemon-cli-lease";
import { isEffectivelyOnline } from "@/services/daemon-connection.service";
import type { ControlEntityType } from "@/services/daemon-control.service";
import { publishExecutionChange } from "@/services/daemon-execution.service";
import { resumeFailedConversation, resumeInterruptedRun } from "@/services/daemon-resume.service";
import { settleWakeTurn } from "@/services/daemon-session.service";
import { findPendingStop, type PendingStop } from "@/services/pending-actions.service";
import { WAKE_ERROR, type WakeState } from "@/services/pending-stop-decisions";
import { WAKE_NOT_STARTED, conversationTarget } from "@/services/pending-stops";
import type { UserAuthContext } from "@/types/auth";

const log = logger.child({ module: "pending-wake" });
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** Agents that share an account report the reset a little apart. */
const AFTER_RESET_MS = 2 * MINUTE_MS;
const START_LIMIT_MS = 5 * MINUTE_MS;
const JOINED_AFTER_MS = MINUTE_MS;
const SAME_DISCONNECT_MS = 5_000;
const WAIT_LIMIT_MS = 7 * 24 * HOUR_MS;
const SENDS_PER_POLL = 20;

const RUN_KEY = "exec_interrupted:";
const TURN_KEY = "exec_failed_turn:";

// ===== What a person decides =====

export type StopRefusal = "stale" | "forbidden" | "unsupported" | "unavailable";
export type WakeResult =
  | { ok: true; wake: { state: WakeState; wakeAt: string | null; error: string | null } }
  | { ok: false; reason: StopRefusal };
export type StopResult = { ok: true } | { ok: false; reason: StopRefusal };

/** The viewer's own stop as they saw it, or why it can't be acted on. */
async function currentStop(auth: UserAuthContext, itemKey: string, version: string, now: Date): Promise<PendingStop | StopRefusal> {
  if (![RUN_KEY, TURN_KEY, "agent_offline:"].some((prefix) => itemKey.startsWith(prefix))) return "unsupported";
  const stop = await findPendingStop(auth, itemKey, now);
  return stop?.item.version === version ? stop : "stale";
}

/** The stop's one decision row, created when nobody has decided anything yet. */
async function decisionFor(auth: UserAuthContext, { item, agentUuid, stoppedAt }: PendingStop): Promise<string> {
  const key = { companyUuid: auth.companyUuid, itemKey: item.key, itemVersion: item.version };
  await prisma.pendingStopDecision.createMany({
    data: { ...key, agentUuid, stoppedAt, decidedByUuid: auth.actorUuid }, skipDuplicates: true,
  });
  const { uuid } = await prisma.pendingStopDecision.findUniqueOrThrow({
    where: { companyUuid_itemKey_itemVersion: key }, select: { uuid: true },
  });
  return uuid;
}

const change = (where: Prisma.PendingStopDecisionWhereUniqueInput, data: Prisma.PendingStopDecisionUpdateInput, db: Pick<typeof prisma, "pendingStopDecision"> = prisma) =>
  didUpdate(db.pendingStopDecision.update({ where, data, select: { uuid: true } }));

/** Wakes the agent now, or keeps the wake until its limit resets or it is online. */
export async function requestStopWake(auth: UserAuthContext, itemKey: string, version: string, at?: Date): Promise<WakeResult> {
  const now = at ?? new Date();
  const stop = await currentStop(auth, itemKey, version, now);
  if (typeof stop === "string") return { ok: false, reason: stop };
  if (!stop.facts) return { ok: false, reason: "unsupported" };
  if (!stop.canEdit) return { ok: false, reason: "forbidden" };
  if (stop.facts.unavailableReason) return { ok: false, reason: "unavailable" };
  const uuid = await decisionFor(auth, stop);
  const requested = await change(
    { uuid, dismissedAt: null, OR: [{ wakeState: null }, { wakeState: { in: ["failed", "cancelled"] } }] },
    { wakeState: "waiting", wakeAt: null, blockedSince: null, lastError: null, requestedAt: now, decidedByUuid: auth.actorUuid },
  );
  if (!requested) return { ok: false, reason: "stale" };
  await sendStopWake(uuid, at);
  const { wakeState, wakeAt, lastError } = await prisma.pendingStopDecision.findUniqueOrThrow({ where: { uuid } });
  return { ok: true, wake: { state: wakeState as WakeState, wakeAt: wakeAt?.toISOString() ?? null, error: lastError } };
}

export async function cancelStopWake(auth: UserAuthContext, itemKey: string, version: string, now = new Date()): Promise<StopResult> {
  const stop = await currentStop(auth, itemKey, version, now);
  if (typeof stop === "string") return { ok: false, reason: stop };
  if (!stop.facts) return { ok: false, reason: "unsupported" };
  if (!stop.canEdit) return { ok: false, reason: "forbidden" };
  const cancelled = !!stop.decision && await change(
    { uuid: stop.decision.uuid, dismissedAt: null, wakeState: "waiting" }, { wakeState: "cancelled", blockedSince: null },
  );
  return cancelled ? { ok: true } : { ok: false, reason: "stale" };
}

/** Hides this one stop. A waiting wake stays as it is, but isn't sent. */
export async function dismissStop(auth: UserAuthContext, itemKey: string, version: string, now = new Date()): Promise<StopResult> {
  const stop = await currentStop(auth, itemKey, version, now);
  if (typeof stop === "string") return { ok: false, reason: stop };
  const dismissed = await change({
    uuid: await decisionFor(auth, stop), dismissedAt: null,
    OR: [{ wakeState: null }, { wakeState: { in: ["waiting", "failed", "cancelled"] } }],
  }, { dismissedAt: now, blockedSince: null });
  return dismissed ? { ok: true } : { ok: false, reason: "stale" };
}

export async function undoDismissStop(auth: UserAuthContext, itemKey: string, version: string, now = new Date()): Promise<StopResult> {
  const stop = await currentStop(auth, itemKey, version, now);
  if (typeof stop === "string") return { ok: false, reason: stop };
  const restored = !!stop.decision && await change({ uuid: stop.decision.uuid, dismissedAt: { not: null } }, { dismissedAt: null });
  return restored ? { ok: true } : { ok: false, reason: "stale" };
}

// ===== Sending =====

const NOT_SENT = { sentAt: null, resumeTurnUuid: null, resumeStartedAt: null, previousStartedAt: null, resumedFrom: null };

/** Sends a waiting wake, at most once however many callers try. Or keeps it waiting, or ends it with the reason. */
export async function sendStopWake(uuid: string, at?: Date): Promise<void> {
  const waiting = await prisma.pendingStopDecision.findUnique({ where: { uuid } });
  if (!waiting) return;
  const { companyUuid, itemKey } = waiting;
  const run = itemKey.startsWith(RUN_KEY) ? await prisma.daemonExecution.findFirst({
    where: { companyUuid, uuid: itemKey.slice(RUN_KEY.length) }, select: { startedAt: true, interruptedReason: true },
  }) : null;
  // Not the start of the poll: runs that start after this can have joined the wake.
  const now = at ?? new Date();
  // The turn's uuid is fixed here, so a server that stops halfway leaves no turn that nobody knows of.
  const claim = {
    wakeState: "sending", sentAt: now, resumeTurnUuid: randomUUID(),
    ...(run ? { resumeStartedAt: now, previousStartedAt: run.startedAt, resumedFrom: run.interruptedReason } : {}),
  };
  if (!await change({ uuid, wakeState: "waiting", dismissedAt: null }, claim)) return;
  const decision: PendingStopDecision = { ...waiting, ...claim };
  try {
    const next = await trySend(decision, now);
    await change({ uuid, wakeState: "sending" }, next === "sent" ? { wakeState: "sent", blockedSince: null } : { ...NOT_SENT, ...next });
  } catch (err) {
    log.error({ err, decisionUuid: uuid }, "Could not send a wake");
    await giveBack(decision, WAKE_ERROR.notSent);
  }
}

/** `sent`, or what the claimed decision becomes instead. */
async function trySend(decision: PendingStopDecision, now: Date): Promise<"sent" | Prisma.PendingStopDecisionUpdateInput> {
  const { companyUuid, decidedByUuid, itemKey, itemVersion, wakeAt, blockedSince } = decision;
  const cancelled = { wakeState: "cancelled", blockedSince: null };
  const wait = { wakeState: "waiting", wakeAt, blockedSince: null };

  // On behalf of the person who asked, with the access they have now.
  const person = await prisma.user.findFirst({
    where: { companyUuid, uuid: decidedByUuid, status: "active", deletedAt: null }, select: { uuid: true },
  });
  const stop = person && await findPendingStop({ type: "user", companyUuid, actorUuid: decidedByUuid }, itemKey, now);
  if (!stop?.target || !stop.facts || !stop.canEdit || stop.item.version !== itemVersion) return cancelled;
  const { target, facts } = stop;
  if (facts.unavailableReason || !facts.session || !target.connectionUuid) {
    return { wakeState: "failed", lastError: facts.unavailableReason ?? WAKE_ERROR.notSent, blockedSince: null };
  }
  if (facts.limitResetsAt) return { ...wait, wakeAt: new Date(facts.limitResetsAt.getTime() + AFTER_RESET_MS) };
  if (!facts.online) return wait;

  // The server refuses the run's report while a terminal holds the conversation, and another pending message
  // would lose its turn to this wake.
  const blocked = isCliLeased(facts.session, now) ? WAKE_ERROR.terminalOpen
    : await prisma.daemonSessionTurn.findFirst({ where: { sessionUuid: facts.session.uuid, status: "pending" }, select: { uuid: true } })
      ? WAKE_ERROR.messageWaiting : null;
  if (blocked) {
    const since = blockedSince ?? now;
    return now.getTime() - since.getTime() >= HOUR_MS
      ? { wakeState: "failed", lastError: blocked, blockedSince: null }
      : { ...wait, blockedSince: since };
  }

  const { agentUuid, connectionUuid, conversation, entityUuid, runUuid } = target;
  const entityType = target.entityType as ControlEntityType;
  const turnUuid = decision.resumeTurnUuid!;
  const sessionId = executionSessionId(conversation);
  if (!runUuid) {
    await resumeFailedConversation({ companyUuid, connectionUuid, session: facts.session, entityType, entityUuid, sessionId, turnUuid });
    return "sent";
  }
  const result = await resumeInterruptedRun({
    companyUuid, agentUuid, connectionUuid, entityType, entityUuid, sessionId, wake: { startedAt: decision.resumeStartedAt!, turnUuid },
  });
  if (result.ok) return "sent";
  if (result.reason === "offline") return wait;
  if (result.reason === "no_turn") throw new Error("Could not create the turn of the wake");
  return cancelled;
}

/** Brings the item back with the reason. Does nothing when the agent has started after all. */
async function giveBack(decision: PendingStopDecision, lastError: string): Promise<void> {
  const { uuid, companyUuid, itemKey, resumeTurnUuid, resumeStartedAt, previousStartedAt, resumedFrom } = decision;
  if (resumeTurnUuid && !await settleWakeTurn(companyUuid, resumeTurnUuid, "not_started")) {
    const turn = await prisma.daemonSessionTurn.findUnique({ where: { uuid: resumeTurnUuid }, select: { interruptedReason: true } });
    if (turn && turn.interruptedReason !== WAKE_NOT_STARTED) return;
  }
  const runUuid = itemKey.startsWith(RUN_KEY) ? itemKey.slice(RUN_KEY.length) : null;
  await prisma.$transaction(async (tx) => {
    const updatedAt = new Date();
    // The resume had set the run to `running`; the next snapshot or a disconnect may have ended it.
    const putBack = !!runUuid && !!resumeStartedAt && await didUpdate(tx.daemonExecution.update({
      where: {
        uuid: runUuid, companyUuid, status: { in: ["running", "queued", "ended"] },
        OR: [{ startedAt: null }, { startedAt: resumeStartedAt }],
      },
      data: { status: "interrupted", interruptedReason: resumedFrom, startedAt: previousStartedAt, updatedAt },
      select: { uuid: true },
    }));
    await change(
      { uuid, wakeState: { in: ["sending", "sent"] } },
      { wakeState: "failed", lastError, blockedSince: null, ...(putBack ? { itemVersion: updatedAt.toISOString() } : {}) },
      tx,
    );
  });
  if (runUuid) {
    const run = await prisma.daemonExecution.findFirst({ where: { uuid: runUuid, companyUuid }, select: { connectionUuid: true } });
    if (run) await publishExecutionChange(companyUuid, run.connectionUuid);
  }
}

// ===== Scheduler =====

let polling = false;

/** Ends wakes that waited too long, checks whether sent ones started, and sends those that are due. */
export async function pollStopWakes(at?: Date): Promise<void> {
  if (polling) return;
  polling = true;
  const now = at ?? new Date();
  try {
    await endOldWakes(now);
    const sent = await prisma.pendingStopDecision.findMany({
      where: { OR: [
        { wakeState: "sent" }, { wakeState: "sending", sentAt: { lte: new Date(now.getTime() - START_LIMIT_MS) } },
      ] },
    });
    for (const decision of sent) await isolated(decision.uuid, () => checkStarted(decision, now));
    for (const uuid of await dueWakes(now)) await isolated(uuid, () => sendStopWake(uuid, at));
  } catch (err) {
    log.error({ err }, "Wake poll failed");
  } finally {
    polling = false;
  }
}

/** One wake that fails never holds up the others. */
async function isolated(decisionUuid: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (err) {
    log.error({ err, decisionUuid }, "Could not process a wake");
  }
}

async function endOldWakes(now: Date): Promise<void> {
  const before = { lte: new Date(now.getTime() - WAIT_LIMIT_MS) };
  await prisma.pendingStopDecision.updateMany({
    where: { wakeState: "waiting", dismissedAt: null, requestedAt: before, OR: [{ wakeAt: null }, { wakeAt: before }] },
    data: { wakeState: "failed", lastError: WAKE_ERROR.notBackOnline, blockedSince: null },
  });
}

/** The oldest due wakes whose agent isn't offline. Blocked ones come last, so they can't fill every poll. */
async function dueWakes(now: Date): Promise<string[]> {
  const due = await prisma.pendingStopDecision.findMany({
    where: { wakeState: "waiting", dismissedAt: null, OR: [{ wakeAt: null }, { wakeAt: { lte: now } }] },
    orderBy: [{ requestedAt: "asc" }, { uuid: "asc" }],
    select: { uuid: true, itemKey: true, blockedSince: true },
  });
  if (due.length === 0) return [];
  const uuidsOf = (prefix: string) => due.flatMap(({ itemKey }) => itemKey.startsWith(prefix) ? itemKey.slice(prefix.length) : []);
  const [runs, turns] = await Promise.all([
    prisma.daemonExecution.findMany({ where: { uuid: { in: uuidsOf(RUN_KEY) } }, select: { uuid: true, connectionUuid: true } }),
    prisma.daemonSessionTurn.findMany({
      where: { uuid: { in: uuidsOf(TURN_KEY) } }, select: { uuid: true, session: { select: { originConnectionUuid: true } } },
    }),
  ]);
  const connectionOf = new Map([
    ...runs.map((run) => [RUN_KEY + run.uuid, run.connectionUuid] as const),
    ...turns.map((turn) => [TURN_KEY + turn.uuid, turn.session.originConnectionUuid] as const),
  ]);
  const connections = await prisma.daemonConnection.findMany({
    where: { uuid: { in: [...connectionOf.values()].flatMap((uuid) => uuid ?? []) } },
    select: { uuid: true, status: true, lastSeenAt: true },
  });
  const offline = new Set(connections.filter((c) => !isEffectivelyOnline(c.status, c.lastSeenAt, now.getTime())).map((c) => c.uuid));
  const isOffline = ({ itemKey }: { itemKey: string }) => offline.has(connectionOf.get(itemKey) ?? "");
  // The hour that a blocked wake waits counts only while the agent can end it.
  const paused = due.filter((wake) => wake.blockedSince && isOffline(wake)).map(({ uuid }) => uuid);
  if (paused.length > 0) {
    await prisma.pendingStopDecision.updateMany({ where: { uuid: { in: paused }, wakeState: "waiting" }, data: { blockedSince: null } });
  }
  return due
    .filter((wake) => !isOffline(wake))
    .sort((a, b) => Number(a.blockedSince !== null) - Number(b.blockedSince !== null))
    .slice(0, SENDS_PER_POLL)
    .map(({ uuid }) => uuid);
}

const markStarted = (uuid: string) => change({ uuid, wakeState: { in: ["sending", "sent"] } }, { wakeState: "started", blockedSince: null });

/** Whether the agent took up a sent wake. */
async function checkStarted(decision: PendingStopDecision, now: Date): Promise<void> {
  const { uuid, companyUuid, agentUuid, itemKey, resumeTurnUuid, resumeStartedAt } = decision;
  const sentAt = decision.sentAt!;
  const waited = now.getTime() - sentAt.getTime();
  const notStarted = () => giveBack(decision, waited >= HOUR_MS ? WAKE_ERROR.notStartedHour : WAKE_ERROR.notStarted);
  const turn = resumeTurnUuid ? await prisma.daemonSessionTurn.findUnique({
    where: { uuid: resumeTurnUuid },
    select: {
      status: true, interruptedReason: true, session: { select: { sessionId: true, directIdeaUuid: true, originConnectionUuid: true } },
    },
  }) : null;
  // The server stopped before it had created the turn, or before it had finished giving the item back.
  if (!resumeTurnUuid || !turn || turn.interruptedReason === WAKE_NOT_STARTED) return notStarted();
  // The daemon has reported. If the run failed, that turn has the error and is a new item.
  if (turn.status !== "pending") return void await markStarted(uuid);

  const { session } = turn;
  const run = itemKey.startsWith(RUN_KEY) ? await prisma.daemonExecution.findFirst({
    where: { companyUuid, uuid: itemKey.slice(RUN_KEY.length) }, select: { connectionUuid: true, entityType: true, entityUuid: true },
  }) : null;
  const item = run ?? conversationTarget(session);
  const connectionUuid = run?.connectionUuid ?? session.originConnectionUuid ?? "";
  const lane = executionSessionId(session.sessionId);
  const [runs, connection] = await Promise.all([
    prisma.daemonExecution.findMany({
      where: {
        companyUuid, agentUuid, connectionUuid, sessionId: lane,
        // Other runs have no conversation key. Theirs is the Idea, or the item when it has no Idea.
        ...(lane ? {} : { OR: [{ directIdeaUuid: session.sessionId }, { entityUuid: session.sessionId }] }),
      },
      select: { entityType: true, entityUuid: true, status: true, startedAt: true, updatedAt: true },
    }),
    prisma.daemonConnection.findFirst({
      where: { companyUuid, uuid: connectionUuid }, select: { status: true, lastSeenAt: true, startedAt: true, connectedAt: true },
    }),
  ]);

  // Its own row comes first: another run of the conversation can start while the wake waits behind it.
  const own = runs.find((row) => row.entityType === item?.entityType && row.entityUuid === item.entityUuid);
  if (own && connection && await isStillQueued(own, { ...connection, uuid: connectionUuid }, sentAt, now)) return;

  // The daemon merged the wake with other work of the conversation, and reported only the other turn.
  const joined = runs.flatMap(({ startedAt }) =>
    startedAt && startedAt > sentAt && startedAt.getTime() !== resumeStartedAt?.getTime() ? [startedAt.getTime()] : []);
  if (joined.length > 0) {
    if (now.getTime() - Math.min(...joined) <= JOINED_AFTER_MS) return;
    if (await settleWakeTurn(companyUuid, resumeTurnUuid, "merged")) await markStarted(uuid);
    return;
  }
  if (waited >= START_LIMIT_MS) await notStarted();
}

/** Whether the daemon still has the wake in its queue, as far as its last reports tell. */
async function isStillQueued(
  row: Pick<DaemonExecution, "status" | "startedAt" | "updatedAt">,
  connection: Pick<DaemonConnection, "uuid" | "status" | "lastSeenAt" | "startedAt" | "connectedAt">,
  sentAt: Date, now: Date,
): Promise<boolean> {
  const { startedAt: processStart, lastSeenAt, connectedAt } = connection;
  const online = isEffectivelyOnline(connection.status, lastSeenAt, now.getTime());
  const withinHour = (since: Date) => now.getTime() - since.getTime() < HOUR_MS;
  // A daemon that restarted has an empty queue.
  if (row.status === "queued") return (!processStart || row.updatedAt >= processStart) && (online || withinHour(lastSeenAt));

  // A disconnect ends the row, also when the stream is already back. The same daemon keeps the wake, but reports
  // its runs only when something changes.
  const { updatedAt: endedAt } = row;
  const disconnected = !online || connectedAt > sentAt;
  if (row.status !== "ended" || row.startedAt || endedAt <= sentAt || !withinHour(endedAt)) return false;
  if (!disconnected || !processStart || processStart >= sentAt) return false;
  // A report without the wake ends its row first and then writes the runs it has. A disconnect ends all rows at once.
  const reported = await prisma.daemonExecution.findFirst({
    where: { connectionUuid: connection.uuid, OR: [
      { status: { in: ["running", "queued"] }, updatedAt: { gte: endedAt } },
      { status: "ended", updatedAt: { gt: new Date(endedAt.getTime() + SAME_DISCONNECT_MS) } },
    ] },
    select: { uuid: true },
  });
  return reported === null;
}
