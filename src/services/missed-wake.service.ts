// Wakes an agent for the messages that found it, or the folder they were meant for, offline. missed-wake-store keeps them.

import { Prisma, type MissedWake, type Notification } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { formatSessionAnchor } from "@/lib/session-anchor";
import { isCliLeased } from "@/services/daemon-cli-lease";
import { STALE_THRESHOLD_MS } from "@/services/daemon-connection.service";
import { deliverTurnPing } from "@/services/daemon-instruction.service";
import { publishTranscriptEvent, resolveDirectIdeaUuid } from "@/services/daemon-session.service";
import { createWakeContext, withMissed, type MissedMessage, type WakeContext } from "@/services/daemon-wake-context";
import type { LineageEntityType } from "@/services/lineage.service";
import {
  endedPullRequests, itemKey, loadItemStates, parseMissedTarget, parseOpenPullRequests, type ItemState, type PullRequestRef,
} from "@/services/missed-wake-store";
import { isAmongNewestUnread, publishLaterWake } from "@/services/notification.service";
import {
  chooseWakeConnection, planWakeRun, triggerForAction, wakeWriter, type WakeNotificationContext, type WakeRunPlan,
} from "@/services/notification-turn";
import { planLimitReadings } from "@/services/pending-stop-decisions";
import { AFTER_RESET_MS, WAIT_LIMIT_MS } from "@/services/pending-wake.service";
import { planLimitResetsAt } from "@/services/plan-limit.service";
import { canActorAccessProject } from "@/services/project-access.service";
import type { TurnTrigger } from "@/services/daemon-session.service";
import { wakeDelivery } from "@/services/task-delivery.service";

const log = logger.child({ module: "missed-wake" });

/** Rows read at once when messages are settled. */
const SETTLE_PAGE = 200;
/** The oldest messages of one agent that one pass plans. The rest wait for the next pass. */
const PLANNED_PER_AGENT = 200;
/** The text of a message in the list that the agent reads. The full text is where the message is about. */
const MESSAGE_LIMIT = 500;
const LINEAGE_TYPES = new Set(["task", "idea", "proposal", "document"]);
const BLOCK_SETTLES = new Set(["task_assigned", "task_reopened"]);

type Row = MissedWake & { notification: Notification };
const pullRequestKey = ({ hostId, repoKey, number }: PullRequestRef) => `${hostId} ${repoKey} ${number}`;

/**
 * Moves rows out of `waiting` and tells how many it moved. One statement with the state as its condition: after a
 * wait for a row that another pass holds, the database checks the condition again. The count of `updateMany` can't
 * tell that, because it reads the rows first (see conditional-update.ts).
 */
async function leaveWaiting(
  db: Pick<Prisma.TransactionClient, "$executeRaw">, state: "sent" | "settled" | "expired", now: Date, which: Prisma.Sql,
): Promise<number> {
  return db.$executeRaw`UPDATE "MissedWake" SET "state" = ${state}, "endedAt" = ${now} WHERE "state" = 'waiting' AND ${which}`;
}
const rowsIn = (uuids: string[]) => Prisma.sql`"uuid" IN (${Prisma.join(uuids)})`;

// ===== Expire =====

/** After 7 days a message stays in the agent's notifications and wakes nobody. */
async function expireOld(now: Date): Promise<void> {
  await leaveWaiting(prisma, "expired", now, Prisma.sql`"sentAt" <= ${new Date(now.getTime() - WAIT_LIMIT_MS)}`);
}

// ===== Settle =====

/**
 * Ends the messages that need no wake any more. It also runs while the agent is offline, so that the number of
 * waiting messages is right.
 */
async function settleWaiting(now: Date): Promise<void> {
  let after: { sentAt: Date; uuid: string } | undefined;
  for (;;) {
    const page: Row[] = await prisma.missedWake.findMany({
      where: { state: "waiting", ...(after && { OR: [{ sentAt: { gt: after.sentAt } }, { sentAt: after.sentAt, uuid: { gt: after.uuid } }] }) },
      orderBy: [{ sentAt: "asc" }, { uuid: "asc" }],
      take: SETTLE_PAGE,
      include: { notification: true },
    });
    for (const companyUuid of new Set(page.map((row) => row.companyUuid))) {
      const rows = page.filter((row) => row.companyUuid === companyUuid);
      try {
        const settled = await settledOf(companyUuid, rows);
        if (settled.length) await leaveWaiting(prisma, "settled", now, rowsIn(settled));
      } catch (err) {
        log.error({ err, companyUuid }, "Could not settle waiting messages");
      }
    }
    const last = page.at(-1);
    if (page.length < SETTLE_PAGE || !last) return;
    after = { sentAt: last.sentAt, uuid: last.uuid };
  }
}

/** The rows of one company that are settled now. */
async function settledOf(companyUuid: string, rows: Row[]): Promise<string[]> {
  const states = await loadItemStates(prisma, companyUuid, rows.map((row) => ({ type: row.itemType, uuid: row.itemUuid })));
  const open = new Map(rows.map((row) => [row.uuid, parseOpenPullRequests(row.openPullRequests)]));
  const named = [...new Map([...open.values()].flat().map((ref) => [pullRequestKey(ref), ref])).values()];
  const ended = await endedPullRequests(prisma, companyUuid, named);
  const isEnded = new Map(named.map((ref, index) => [pullRequestKey(ref), ended[index]]));
  const acted = await actedOn(companyUuid, rows);
  return rows.flatMap((row) => {
    const state = states.get(itemKey({ type: row.itemType, uuid: row.itemUuid }));
    const pullRequests = open.get(row.uuid) ?? [];
    const settled = isSettledByItem(row, state)
      || (pullRequests.length > 0 && pullRequests.every((ref) => isEnded.get(pullRequestKey(ref))))
      || acted.has(row.uuid);
    return settled ? [row.uuid] : [];
  });
}

/** What happened to the item after the message was sent. */
function isSettledByItem(row: Row, state: ItemState | undefined): boolean {
  if (!state) return false;
  // Finished or closed. A message on an item that was already closed still wakes.
  if (state.finished && !row.closedWhenSent) return true;
  // Given to someone else or released.
  if (row.assignedWhenSent && state.assignedAgentUuid !== row.agentUuid) return true;
  const { action } = row.notification;
  // Assigned again: the new assignment sent its own message, also to another folder of the same agent.
  if (action === "task_assigned" && state.assignedSince && state.assignedSince > row.sentAt) return true;
  // Blocked: the end of the block sends a message of its own.
  return BLOCK_SETTLES.has(action) && state.blocked;
}

/**
 * The rows whose agent acted on what the message is about, in a run that started after the message. A run that was
 * already going when the message came never got it, so what that run writes doesn't count. Without a turn that
 * shows the later start, the agent is woken, which is the harmless mistake.
 */
async function actedOn(companyUuid: string, rows: Row[]): Promise<Set<string>> {
  const agentUuids = [...new Set(rows.map((row) => row.agentUuid))];
  const entityUuids = [...new Set(rows.map((row) => row.notification.entityUuid))];
  const oldest = new Date(Math.min(...rows.map((row) => row.sentAt.getTime())));
  const [comments, activities] = await Promise.all([
    prisma.comment.findMany({
      where: { companyUuid, authorType: "agent", authorUuid: { in: agentUuids }, targetUuid: { in: entityUuids }, createdAt: { gt: oldest } },
      select: { authorUuid: true, targetType: true, targetUuid: true, createdAt: true },
    }),
    prisma.activity.findMany({
      where: { companyUuid, actorType: "agent", actorUuid: { in: agentUuids }, targetUuid: { in: entityUuids }, createdAt: { gt: oldest } },
      select: { actorUuid: true, targetType: true, targetUuid: true, createdAt: true },
    }),
  ]);
  const actions = [
    ...comments.map(({ authorUuid, ...rest }) => ({ agentUuid: authorUuid, ...rest })),
    ...activities.map(({ actorUuid, ...rest }) => ({ agentUuid: actorUuid, ...rest })),
  ];
  /** The newest action of the row's agent on what its message is about, after the message. */
  const lastAction = new Map<string, Date>();
  for (const row of rows) {
    const { entityType, entityUuid } = row.notification;
    const times = actions.flatMap((action) => action.agentUuid === row.agentUuid && action.targetType === entityType
      && action.targetUuid === entityUuid && action.createdAt > row.sentAt ? [action.createdAt.getTime()] : []);
    if (times.length) lastAction.set(row.uuid, new Date(Math.max(...times)));
  }
  const candidates = rows.filter((row) => lastAction.has(row.uuid));
  if (!candidates.length) return new Set();

  // The conversation of the task and of its idea. Something without an idea has a conversation of its own.
  const ideaOf = new Map<string, string | null>();
  for (const { notification: { entityType, entityUuid } } of candidates) {
    if (!LINEAGE_TYPES.has(entityType) || ideaOf.has(entityUuid)) continue;
    ideaOf.set(entityUuid, await resolveDirectIdeaUuid(companyUuid, entityType as LineageEntityType, entityUuid));
  }
  const conversationsOf = ({ notification: { entityType, entityUuid } }: Row) => [
    entityUuid, ...(entityType === "task" ? [formatSessionAnchor("task", "task", entityUuid)] : []), ...(ideaOf.get(entityUuid) ? [ideaOf.get(entityUuid)!] : []),
  ];
  const turns = await prisma.daemonSessionTurn.findMany({
    where: {
      startedAt: { gt: oldest },
      session: { companyUuid, agentUuid: { in: [...new Set(candidates.map((row) => row.agentUuid))] }, sessionId: { in: [...new Set(candidates.flatMap(conversationsOf))] } },
    },
    select: { startedAt: true, session: { select: { agentUuid: true, sessionId: true } } },
  });
  return new Set(candidates.flatMap((row) => {
    const conversations = conversationsOf(row);
    const before = lastAction.get(row.uuid)!;
    const started = turns.some(({ startedAt, session }) => session.agentUuid === row.agentUuid && conversations.includes(session.sessionId)
      && !!startedAt && startedAt > row.sentAt && startedAt < before);
    return started ? [row.uuid] : [];
  }));
}

// ===== Choose =====

interface Planned { row: Row; ctx: WakeNotificationContext; trigger: TurnTrigger; plan: WakeRunPlan }

const contextOf = ({ notification }: Row, target: NonNullable<ReturnType<typeof parseMissedTarget>>): WakeNotificationContext => ({
  ...target,
  companyUuid: notification.companyUuid, recipientType: notification.recipientType, recipientUuid: notification.recipientUuid,
  entityType: notification.entityType, entityUuid: notification.entityUuid, action: notification.action,
  instructionText: notification.instructionText, projectUuid: notification.projectUuid,
  actorType: notification.actorType, actorUuid: notification.actorUuid,
});

const canReceive = ({ companyUuid, recipientUuid, projectUuid }: WakeNotificationContext) =>
  !projectUuid ? Promise.resolve(true) : canActorAccessProject(companyUuid, { type: "agent", uuid: recipientUuid }, projectUuid, "viewer");

/**
 * The connection and the folder for one message by itself, with its stored target and today's assignment and access.
 * null: nobody can be woken for it now, and it holds back no other message.
 */
async function planOne(row: Row): Promise<Planned | null> {
  const target = parseMissedTarget(row.target);
  const trigger = triggerForAction(row.notification.action);
  if (!target || !trigger || row.notification.recipientType !== "agent") return null;
  const ctx = contextOf(row, target);
  if (!await canReceive(ctx)) return null;
  const choice = await chooseWakeConnection(ctx, trigger);
  const { selection } = choice;
  if (selection.kind !== "directed" && selection.kind !== "online_first") return null;
  return { row, ctx, trigger, plan: await planWakeRun(ctx, choice, selection) };
}

// ===== Send =====

/** One wake: the messages of one agent on one task or idea that go to the same connection and folder. */
interface Group { members: Planned[]; lead: Planned }

/**
 * The message that the wake is made from. An assignment or an approved plan brings its own instructions and
 * conversation. An answer to an approval request is shown in full. Of several of a kind, the newest.
 */
function leadOf(members: Planned[]): Planned {
  const newest = (found: Planned[]) => found.at(-1);
  return newest(members.filter(({ row }) => row.notification.action !== "mentioned"))
    ?? newest(members.filter(({ row }) => row.notification.approvalRequestUuid))
    ?? newest(members)!;
}

/** Groups in the order of their oldest message. `planned` is oldest first. The folder is the one the run really starts in. */
function groupsOf(planned: Planned[]): Group[] {
  const groups = new Map<string, Planned[]>();
  for (const one of planned) {
    const { row, plan } = one;
    const key = JSON.stringify([row.itemType, row.itemUuid, plan.origin.uuid, plan.directedRuntimeCwd]);
    groups.set(key, [...(groups.get(key) ?? []), one]);
  }
  return [...groups.values()].map((members) => ({ members, lead: leadOf(members) }));
}

const shortened = (text: string) => (text.length > MESSAGE_LIMIT ? `${text.slice(0, MESSAGE_LIMIT - 1)}…` : text);

const missedMessage = ({ row: { sentAt, notification } }: Planned): MissedMessage => ({
  action: notification.action,
  actorType: notification.actorType, actorUuid: notification.actorUuid, actorName: notification.actorName,
  message: shortened(notification.message),
  sentAt: sentAt.toISOString(),
  entityType: notification.entityType, entityUuid: notification.entityUuid, entityTitle: notification.entityTitle,
  ...(notification.approvalRequestUuid ? { approvalRequestUuid: notification.approvalRequestUuid } : {}),
});

/**
 * The OpenClaw plugin starts a run for the ping and another one for the event. So it gets one of the two: the event
 * while it can find the message, which it looks up among its 50 newest unread ones, and the ping otherwise. A message
 * that is marked as read between the two steps waits for the plugin's next reconnect, which fetches the stored turn.
 */
const RUNS_EACH_SIGNAL = "openclaw";
const OPENCLAW_LOOKUP_LIMIT = 50;

/** Thrown inside the transaction when a message of the group isn't waiting any more. Nothing is written. */
class NotWaiting extends Error {}

/**
 * Sends one wake for a group, or leaves it waiting. The turn and the change from `waiting` to `sent` are one
 * transaction with the state as a condition, so a second pass, here or on another server, writes nothing.
 */
async function sendGroup({ members, lead }: Group, samples: Awaited<ReturnType<typeof planLimitReadings>>, now: Date): Promise<void> {
  const { ctx, trigger, plan } = lead;
  const { origin, sessionId } = plan;
  const { companyUuid, recipientUuid: agentUuid } = ctx;

  // At its plan limit: after the reset, plus the time that agents of one account report it apart.
  if (planLimitResetsAt(samples, agentUuid, origin.clientType, new Date(now.getTime() - AFTER_RESET_MS))) return;
  // A conversation that is open in a terminal is left alone until it is closed.
  const session = await prisma.daemonSession.findFirst({
    where: { companyUuid, agentUuid, sessionId }, select: { cliLeaseHolder: true, cliLeaseExpiresAt: true },
  });
  if (session && isCliLeased(session, now)) return;

  const context = createWakeContext(lead.row.notification);
  if (!context) throw new Error("Missing context for the wake of a missed message");
  const wakeContext: WakeContext = withMissed(context, members.map(missedMessage));
  const delivery = await wakeDelivery(companyUuid, agentUuid, {
    action: ctx.action, entityType: ctx.entityType, entityUuid: ctx.entityUuid, projectUuid: ctx.projectUuid ?? null, sessionId,
  });
  if (!await canReceive(ctx)) return;
  // The connection and the folder on every turn, not only with a pin: two groups of one conversation can go to two
  // connections, and the second moves the conversation there.
  const writeWake = wakeWriter(ctx, trigger, plan, delivery, true);
  const uuids = members.map(({ row }) => row.uuid);

  let stored: Awaited<ReturnType<typeof writeWake>>;
  try {
    stored = await prisma.$transaction(async (tx) => {
      if (await leaveWaiting(tx, "sent", now, rowsIn(uuids)) !== uuids.length) throw new NotWaiting();
      const wake = await writeWake(tx, wakeContext);
      await tx.missedWake.updateMany({ where: { uuid: { in: uuids } }, data: { turnUuid: wake.turn.uuid } });
      return wake;
    });
  } catch (err) {
    // Another pass sent or settled one of them. The next pass plans the rest again.
    if (err instanceof NotWaiting) return;
    throw err;
  }

  // After the commit: what a new message publishes. A server that stops here has a stored turn, which the daemon fetches.
  const { turn, effectiveRuntimeCwd } = stored;
  const ping = () => deliverTurnPing({
    companyUuid, originConnectionUuid: origin.uuid, turnUuid: turn.uuid, ...(effectiveRuntimeCwd ? { runtimeCwd: effectiveRuntimeCwd } : {}),
  });
  const event = () => publishLaterWake(lead.row.notification, {
    turn, sessionId, wakeContext: stored.wakeContext, targetConnectionUuid: origin.uuid, runtimeCwd: effectiveRuntimeCwd, suppressWake: false,
  });
  publishTranscriptEvent({ companyUuid, sessionUuid: turn.sessionUuid, trigger: "turn_created", turn, messages: [] });
  if (origin.clientType !== RUNS_EACH_SIGNAL) {
    ping();
    await event();
  } else if (await isAmongNewestUnread(lead.row.notification, OPENCLAW_LOOKUP_LIMIT)) await event();
  else ping();
}

/** Plans and sends for every agent that is online somewhere. One message or group that fails doesn't hold up the others. */
async function sendWaiting(now: Date): Promise<void> {
  const waiting = await prisma.missedWake.groupBy({ by: ["companyUuid", "agentUuid"], where: { state: "waiting" } });
  if (!waiting.length) return;
  const online = new Set((await prisma.daemonConnection.findMany({
    where: {
      agentUuid: { in: waiting.map(({ agentUuid }) => agentUuid) }, status: "online",
      lastSeenAt: { gte: new Date(now.getTime() - STALE_THRESHOLD_MS) },
    },
    select: { agentUuid: true },
  })).map(({ agentUuid }) => agentUuid));

  for (const companyUuid of new Set(waiting.map((one) => one.companyUuid))) {
    const agentUuids = waiting.flatMap((one) => (one.companyUuid === companyUuid && online.has(one.agentUuid) ? [one.agentUuid] : []));
    if (!agentUuids.length) continue;
    const samples = await planLimitReadings(companyUuid, agentUuids, now);
    for (const agentUuid of agentUuids) {
      const rows: Row[] = await prisma.missedWake.findMany({
        where: { companyUuid, agentUuid, state: "waiting" },
        orderBy: [{ sentAt: "asc" }, { uuid: "asc" }],
        take: PLANNED_PER_AGENT,
        include: { notification: true },
      });
      const planned: Planned[] = [];
      for (const row of rows) {
        const one = await planOne(row).catch((err) => {
          log.error({ err, missedWakeUuid: row.uuid }, "Could not choose a connection for a missed message");
          return null;
        });
        if (one) planned.push(one);
      }
      for (const group of groupsOf(planned)) {
        await sendGroup(group, samples, now).catch((err) => log.error(
          { err, agentUuid, notificationUuid: group.lead.row.notificationUuid }, "Could not send the wake for missed messages",
        ));
      }
    }
  }
}

// ===== Scheduler =====

/** One pass: expire, settle, then choose and send. Several passes can run at the same time; each message is sent once. */
export async function runMissedWakePass(at?: Date): Promise<void> {
  const now = at ?? new Date();
  await expireOld(now);
  await settleWaiting(now);
  await sendWaiting(now);
}

let polling = false;

/** Called from the scheduler's loop. A pass that is still running isn't started again. */
export async function pollMissedWakes(at?: Date): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    await runMissedWakePass(at);
  } catch (err) {
    log.error({ err }, "Missed wake poll failed");
  } finally {
    polling = false;
  }
}
