// Tells the owner of an idea when a later set of its tasks can start, and when a pull request that a set waits for was closed without merging.
import logger from "@/lib/logger";
import { neutralizeMentions } from "@/lib/mention-format";
import { prisma } from "@/lib/prisma";
import { SYSTEM_ACTOR } from "@/lib/system-actor";
import { createSystemCommentInTx } from "./comment.service";
import { createNotificationInCommit, type CommitNotification, type NotificationCreateParams } from "./notification.service";
import type { ResearchDb } from "./research-eligibility.service";
import { loadNotifiedSets, lockSets, type NotifiedSet } from "./task-set.service";
import { resolveLiveAssignee } from "./task.service";

const log = logger.child({ module: "task-set-notice" });

/** What a person's notification is called. An agent gets `mentioned`, which every installed daemon wakes on and shows the text of. */
export const SET_NOTICE_ACTIONS = { can_start: "task_set_can_start", pr_closed: "task_set_pr_closed" } as const;

type Recipient = { type: "user" | "agent"; uuid: string };

interface Notice {
  kind: keyof typeof SET_NOTICE_ACTIONS;
  /** The row whose field says that this was sent: the set for `can_start`, the branch record for `pr_closed`. */
  uuid: string;
  text: string;
}

interface Plan {
  companyUuid: string;
  idea: { uuid: string; title: string; projectUuid: string };
  projectName: string;
  /** The idea's assignee, or its creator when it has none. null when neither exists any more. */
  recipient: Recipient | null;
  notices: Notice[];
  /** Sets that wait again without having started: what was said about them no longer holds. */
  waitingAgain: string[];
  /** Records that were closed and aren't any more. */
  reopened: string[];
}

// Titles and reasons come from people and agents. Each stays on its line, and a mention in it stays text: the comment must wake nobody.
const plain = (text: string) => neutralizeMentions(text.replace(/[\r\n\u2028\u2029]+/g, " ")).trim();
const nameOf = ({ set }: NotifiedSet, capital = false) => `${capital ? "Set" : "set"} ${set.position} "${plain(set.title)}"`;

async function recipientOf(db: ResearchDb, companyUuid: string, idea: { assigneeType: string | null; assigneeUuid: string | null; createdByUuid: string }): Promise<Recipient | null> {
  const assignee = idea.assigneeType && idea.assigneeUuid
    ? await resolveLiveAssignee(companyUuid, { type: idea.assigneeType, uuid: idea.assigneeUuid }, db)
    : null;
  // The creator has no type of its own: a person or an agent created the idea.
  const owner = assignee
    ?? await resolveLiveAssignee(companyUuid, { type: "user", uuid: idea.createdByUuid }, db)
    ?? await resolveLiveAssignee(companyUuid, { type: "agent", uuid: idea.createdByUuid }, db);
  return owner && { type: owner.type, uuid: owner.uuid };
}

/** Everything that is due for the sets of one proposal. The same call inside the lock decides whether a message is still due. */
async function plan(db: ResearchDb, proposalUuid: string): Promise<Plan | null> {
  const loaded = await loadNotifiedSets(db, proposalUuid);
  if (!loaded) return null;
  const { companyUuid, ideaUuid, sets } = loaded;
  const idea = await db.idea.findFirst({
    where: { uuid: ideaUuid, companyUuid },
    select: { uuid: true, title: true, projectUuid: true, assigneeType: true, assigneeUuid: true, createdByUuid: true, project: { select: { name: true } } },
  });
  if (!idea) return null;

  const later = sets.filter(({ set }) => set.position > 1);
  const canStart = later.filter(({ state, openNotifiedAt }) => (state === "can_start" || state === "in_progress") && !openNotifiedAt);
  const allowedByUuids = canStart.flatMap(({ allowed }) => (allowed ? [allowed.byUuid] : []));
  const allowedBy = allowedByUuids.length
    ? await db.user.findMany({ where: { companyUuid, uuid: { in: allowedByUuids } }, select: { uuid: true, name: true, email: true } })
    : [];
  // The repositories that the idea lists. A set that the rule let start names those without a pull request for the earlier sets.
  const repositories = canStart.some(({ allowed }) => !allowed)
    ? await db.ideaRepository.findMany({ where: { companyUuid, ideaUuid }, orderBy: [{ createdAt: "asc" }, { uuid: "asc" }], select: { uuid: true, repo: true } })
    : [];

  const notices: Notice[] = canStart.map((state): Notice => {
    const { set, allowed } = state;
    if (allowed) {
      const person = allowedBy.find(({ uuid }) => uuid === allowed.byUuid);
      return { kind: "can_start", uuid: set.uuid, text: `${nameOf(state, true)} can start: ${plain(person?.name || person?.email || "A person")} let it start. Reason: ${plain(allowed.reason)}` };
    }
    const recorded = new Set(sets.filter((earlier) => earlier.set.position < set.position).flatMap(({ repositoryUuids }) => repositoryUuids));
    const missing = repositories.filter(({ uuid }) => !recorded.has(uuid)).map(({ repo }) => repo);
    return { kind: "can_start", uuid: set.uuid, text: [
      `${nameOf(state, true)} can start: every task in the earlier sets is finished and the recorded PRs are merged.`,
      "Its branch starts from the updated main branch. Find its tasks with chorus_get_unblocked_tasks.",
      ...(missing.length ? [`No PR was recorded for: ${missing.join(", ")}. If an earlier set changed one of them, record that PR before you start.`] : []),
    ].join("\n") };
  });

  // One message for each closed pull request. It names the first set that the pull request holds back.
  const told = new Set<string>();
  for (const state of later) {
    if (state.state !== "waiting") continue;
    for (const { uuid, status, url, repository, number } of state.waitingFor.pullRequests) {
      if (status !== "closed" || told.has(uuid) || !loaded.untoldClosed.has(uuid)) continue;
      told.add(uuid);
      notices.push({ kind: "pr_closed", uuid, text: [
        `${url ?? `${repository}#${number}`} was closed without merging, so ${nameOf(state)} keeps waiting.`,
        "Record the PR that replaces it, or change the plan.",
      ].join("\n") });
    }
  }

  return {
    companyUuid, idea, projectName: idea.project.name, notices,
    recipient: notices.length ? await recipientOf(db, companyUuid, idea) : null,
    waitingAgain: later.filter(({ state, openNotifiedAt, hasStarted }) => state === "waiting" && openNotifiedAt && !hasStarted).map(({ set }) => set.uuid),
    reopened: loaded.toldClosed.filter(({ isClosed }) => !isClosed).map(({ uuid }) => uuid),
  };
}

/** Forgets what no longer holds, so that the next change of the same kind is told again. */
async function forget(proposalUuid: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockSets(tx, proposalUuid);
    const now = await plan(tx, proposalUuid);
    if (now?.waitingAgain.length) await tx.taskSet.updateMany({ where: { uuid: { in: now.waitingAgain } }, data: { openNotifiedAt: null } });
    if (now?.reopened.length) await tx.ideaBranch.updateMany({ where: { uuid: { in: now.reopened } }, data: { closedNotifiedAt: null } });
  });
}

type Outcome = "sent" | "stopped" | "changed";

/**
 * Sends one message. The notification, the agent's wake, the field that says it was sent and the comment are saved in one
 * transaction, so a second run and a restart find either all of them or none.
 */
async function send(proposalUuid: string, { companyUuid, idea, projectName }: Plan, recipient: Recipient, notice: Notice): Promise<Outcome> {
  // In an object: the callback below changes it, which the compiler doesn't follow for a plain variable.
  const result: { outcome: Outcome; publish?: () => void } = { outcome: "stopped" };
  const save: CommitNotification = (write) => prisma.$transaction(async (tx) => {
    // Every query in here must use `tx`: PGlite has one connection and would hang.
    await lockSets(tx, proposalUuid);
    const now = await plan(tx, proposalUuid);
    const due = now?.notices.find(({ kind, uuid }) => kind === notice.kind && uuid === notice.uuid);
    if (!now || !due) return null;
    if (due.text !== notice.text || now.recipient?.type !== recipient.type || now.recipient.uuid !== recipient.uuid || now.idea.projectUuid !== idea.projectUuid) {
      result.outcome = "changed";
      return null;
    }
    // null: the recipient can't see the project. Nothing is saved, and the next pass tries again.
    const stored = await write(tx);
    if (!stored) return null;
    const sentAt = new Date();
    if (notice.kind === "can_start") await tx.taskSet.update({ where: { uuid: notice.uuid }, data: { openNotifiedAt: sentAt } });
    else await tx.ideaBranch.update({ where: { uuid: notice.uuid }, data: { closedNotifiedAt: sentAt } });
    // A busy agent gets its waiting events together, and an installed daemon then shows only the newest mention on the idea.
    const comment = await createSystemCommentInTx(tx, { companyUuid, targetType: "idea", targetUuid: idea.uuid, content: notice.text }, idea.projectUuid);
    result.publish = comment.publish;
    return stored;
  });
  // Sent only once the transaction is committed: a commit can still fail after the last write.
  const commit: CommitNotification = async (write) => {
    const stored = await save(write);
    if (stored) result.outcome = "sent";
    return stored;
  };

  const params: NotificationCreateParams = {
    companyUuid, projectUuid: idea.projectUuid, projectName,
    recipientType: recipient.type, recipientUuid: recipient.uuid,
    entityType: "idea", entityUuid: idea.uuid, entityTitle: plain(idea.title),
    // The sender is Chorus, also when the recipient caused the change: a message from an agent to itself is dropped.
    actorType: SYSTEM_ACTOR.type, actorUuid: SYSTEM_ACTOR.uuid, actorName: SYSTEM_ACTOR.name,
    message: notice.text,
    ...(recipient.type === "agent" ? { action: "mentioned", resumeOwnSession: true } : { action: SET_NOTICE_ACTIONS[notice.kind] }),
  };
  try {
    await createNotificationInCommit(params, commit);
  } catch (err) {
    // Delivery can also fail after the commit; the message is saved by then, and the comment has its text.
    if (result.outcome !== "sent") throw err;
    log.error({ err, proposalUuid, kind: notice.kind }, "Set message saved, but its live delivery failed");
  }
  if (result.outcome === "sent") result.publish?.();
  return result.outcome;
}

const ATTEMPTS = 3;

/**
 * Tells the idea's owner what is new about the sets of a proposal: a later set that can start, and a pull request that a set
 * waits for and that was closed without merging. Each is told once. Call it after the commit of a change to a task, a branch
 * record or a set; the timer of the pull request check calls it too, so nothing is lost when the server stops in between.
 */
export async function refreshSets(proposalUuid: string): Promise<void> {
  // Another round only when a text changed between the first look and the lock.
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const planned = await plan(prisma, proposalUuid);
    if (!planned) return;
    if (planned.waitingAgain.length || planned.reopened.length) await forget(proposalUuid);
    const { recipient } = planned;
    if (!recipient) return;
    let changed = false;
    for (const notice of planned.notices) changed = await send(proposalUuid, planned, recipient, notice) === "changed" || changed;
    if (!changed) return;
  }
}

/** Does not wait: no page or tool waits for a message. */
export function startSetRefresh(proposalUuid: string): void {
  refreshSets(proposalUuid).catch((err) => log.error({ err, proposalUuid }, "Could not tell the idea's owner about its sets"));
}

/** The same for every proposal of an idea that has sets, after one of the idea's branch records changed. */
export async function refreshSetsOfIdea(companyUuid: string, ideaUuid: string): Promise<void> {
  const proposals = await prisma.proposal.findMany({
    where: { companyUuid, inputType: "idea", inputUuids: { array_contains: [ideaUuid] }, taskSets: { some: { status: "active", position: { gt: 1 } } } },
    select: { uuid: true },
  });
  for (const { uuid } of proposals) await refreshSets(uuid);
}

export function startIdeaSetRefresh(companyUuid: string, ideaUuid: string): void {
  refreshSetsOfIdea(companyUuid, ideaUuid).catch((err) => log.error({ err, ideaUuid }, "Could not tell the idea's owner about its sets"));
}
