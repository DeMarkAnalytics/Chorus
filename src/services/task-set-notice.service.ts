// Tells the owner of an idea when a later set of its tasks can start, and when a pull request that a set waits for was closed without merging.
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { ideaOwner, plain, pullRequestsOfBranches, sendOnce, type NoticeOutcome, type Recipient } from "./idea-notice.service";
import { lockReviewState } from "./pull-request-review.service";
import { countCloseAsTold } from "./pull-request-watch.service";
import type { ResearchDb } from "./research-eligibility.service";
import { loadNotifiedSets, lockSets, type NotifiedSet } from "./task-set.service";

const log = logger.child({ module: "task-set-notice" });

/** What a person's notification is called. */
export const SET_NOTICE_ACTIONS = { can_start: "task_set_can_start", pr_closed: "task_set_pr_closed" } as const;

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

const nameOf = ({ set }: NotifiedSet, capital = false) => `${capital ? "Set" : "set"} ${set.position} "${plain(set.title)}"`;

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
    recipient: notices.length ? await ideaOwner(db, companyUuid, idea) : null,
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

/** Sends one message. Under the lock it is worked out again, so two runs at the same moment send it once. */
const send = async (proposalUuid: string, { companyUuid, idea, projectName }: Plan, recipient: Recipient, { kind, uuid, text }: Notice): Promise<NoticeOutcome> => sendOnce(
  {
    companyUuid, projectUuid: idea.projectUuid, projectName, to: [{ recipient, target: { type: "idea", uuid: idea.uuid, title: idea.title } }],
    action: SET_NOTICE_ACTIONS[kind], text, asComment: true,
    // `can_start` is about pull requests that are merged, so it names none.
    pullRequests: kind === "pr_closed" ? await pullRequestsOfBranches(prisma, [uuid]) : undefined,
  },
  async (tx) => {
    await lockSets(tx, proposalUuid);
    // Before the record and the agent's session, like the other messages about a pull request.
    if (kind !== "can_start") await lockReviewState(tx, idea.uuid);
    const now = await plan(tx, proposalUuid);
    const due = now?.notices.find((notice) => notice.kind === kind && notice.uuid === uuid);
    if (!now || !due) return "stopped";
    const isSame = due.text === text && now.recipient?.type === recipient.type && now.recipient.uuid === recipient.uuid && now.idea.projectUuid === idea.projectUuid;
    return isSame ? "due" : "changed";
  },
  async (tx, sentAt) => {
    if (kind === "can_start") return tx.taskSet.update({ where: { uuid }, data: { openNotifiedAt: sentAt } });
    await tx.ideaBranch.update({ where: { uuid }, data: { closedNotifiedAt: sentAt } });
    return countCloseAsTold(tx, idea.uuid, uuid, recipient);
  },
);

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
