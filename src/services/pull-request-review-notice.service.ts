// Tells the agent of an idea what its shared pull requests need next, and the idea's person when one can be merged or got too large.
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { recordedBranchNameWarning } from "@/services/idea-branches/branch-name";
import { directIdeasOfTasks } from "@/services/idea-branches/direct-idea";
import { personOf, plain, pullRequestsOfBranches, sendOnce, wantsPullRequests, type NoticeOutcome, type Recipient } from "@/services/idea-notice.service";
import {
  findIdeasWithOpenReviews, isUnmerged, LARGE_PULL_REQUEST_FILES, LARGE_PULL_REQUEST_LINES, loadReviewGroups, lockReviewState, openRecord,
  type LoadedGroup, type ReviewedPullRequest, type ReviewGroup,
} from "@/services/pull-request-review.service";
import type { NotificationDetails } from "@/types/notification-details";
import type { ResearchDb } from "@/services/research-eligibility.service";
import { isReadyTold, markReadyAsTold, startWatches } from "@/services/pull-request-watch-marks.service";
import { refreshPullRequestWatch } from "@/services/pull-request-watch.service";
import { resolveLiveAssignee } from "@/services/task.service";

const log = logger.child({ module: "pull-request-review-notice" });

/** What a person's notification is called. */
export const REVIEW_NOTICE_ACTIONS = { ready: "pull_request_ready", too_large: "pull_request_too_large" } as const;

const MINUTE = 60_000;
/** The agent gets this long to do the next step by itself. */
const TELL_AFTER_MS = 15 * MINUTE;
/** Without the actor of the change nobody knows whether the agent finished the last task itself, so that call may still be on its way. */
const ACTOR_LOST_AFTER_MS = 5 * MINUTE;

export type ReviewActor = { type: string; actorUuid: string };
type ChangedTask = { uuid: string; taskSetUuid: string | null };
/** Who changed which tasks, or recorded the review of which branch. For every other branch of the idea nobody is known to have done anything. */
export type ReviewChange = ReviewActor & ({ tasks: ChangedTask[] } | { branch: string });

type GroupMarks = { finalAskedAt?: Date | null; canLeaveSince?: Date | null; leaveDraftToldAt?: Date | null };
type PullRequestMarks = { unreviewedSince?: Date | null; unreviewedToldAt?: Date | null; readyToldAt?: Date | null; sizeToldAt?: Date | null };
/** `person`: whoever got the message. Left out when it was turned off. */
type Mark = (tx: ResearchDb, person?: Recipient) => Promise<unknown>;

interface Notice {
  /** The same message has the same key each time it is planned. */
  key: string;
  to: "agent" | "person";
  action: string;
  text: string;
  details?: NotificationDetails;
  /** The branch records of the pull requests that a message to the agent is about. */
  branchUuids?: string[];
  /** Saves that it was sent. */
  mark: Mark;
}

interface Plan {
  companyUuid: string;
  idea: { uuid: string; title: string; projectUuid: string };
  projectName: string;
  /** null for `agent`: a person or nobody is assigned, so there is nobody to wake. The idea's page shows what is missing. */
  recipients: Record<Notice["to"], Recipient | null>;
  notices: Notice[];
  /** What changes without a message. */
  silent: Mark[];
}

const markGroup = (ideaUuid: string, branch: string, marks: GroupMarks): Mark => (tx) =>
  tx.ideaReviewGroup.upsert({ where: { ideaUuid_branch: { ideaUuid, branch } }, create: { ideaUuid, branch, ...marks }, update: marks });
const markPullRequest = (branchUuid: string, marks: PullRequestMarks): Mark => (tx) =>
  tx.pullRequestReviewState.upsert({ where: { branchUuid }, create: { branchUuid, ...marks }, update: marks });

const linkOf = ({ url, repository, number }: ReviewedPullRequest) => plain(url ?? `${repository}#${number}`);

/** The agent puts the name in a shell command. */
const withWarning = (branch: string, text: string) => [text, recordedBranchNameWarning(branch)].filter(Boolean).join("\n");

const texts = {
  finalReview: (branch: string) => withWarning(branch,
    `Every task on branch \`${plain(branch)}\` is finished. Next: merge main in, run the tests, have the final review done, record it, and take the PRs out of draft.`),
  leaveDraft: (branch: string, drafts: ReviewedPullRequest[]) => withWarning(branch,
    `The final review of branch \`${plain(branch)}\` covers the newest commits. Take these PRs out of draft: ${drafts.map(linkOf).join(", ")}`),
  unreviewed: (pullRequest: ReviewedPullRequest) => pullRequest.headSha
    ? `${linkOf(pullRequest)} has commits that no review covers. If they only bring in main, record that. Otherwise have them reviewed.`
    : `Chorus doesn't know the newest commit of ${linkOf(pullRequest)}, so it can't tell whether a review covers it. Record the PR again with its newest commit.`,
  ready: (pullRequest: ReviewedPullRequest) =>
    `${linkOf(pullRequest)} can be merged: its tasks are finished, a review covers its newest commit, and its Git host allows the merge.`,
  tooLarge: (pullRequest: ReviewedPullRequest, { lines, files }: { lines: number; files: number }) => [
    `${linkOf(pullRequest)} has ${lines.toLocaleString("en-US")} changed lines in ${files.toLocaleString("en-US")} files. From ${LARGE_PULL_REQUEST_LINES.toLocaleString("en-US")} lines or ${LARGE_PULL_REQUEST_FILES} files on, a PR is hard to review.`,
    "Work continues. To split it, ask the idea's agent to move tasks that haven't started to a new set.",
  ].join("\n"),
};

const everyTaskFinished = ({ tasks }: ReviewGroup) => tasks.finished === tasks.total;
const isPast = (since: Date | null, limit: number) => Date.now() - (since?.getTime() ?? 0) >= limit;

type Due = Pick<Plan, "notices" | "silent">;

/** Messages 1 and 3 of a group: ask for the final review, and take the pull requests out of draft. */
function planGroup(
  { group, lastFinishedAt, concerns }: LoadedGroup, row: Partial<GroupMarks> | undefined,
  { ideaUuid, agentUuid, change }: { ideaUuid: string; agentUuid: string | null; change?: ReviewChange },
): Due {
  const { branch } = group;
  const actor = change && ("branch" in change ? change.branch === branch : change.tasks.some(concerns)) ? change : null;
  const due: Due = { notices: [], silent: [] };
  const now = new Date();
  const mark = (marks: GroupMarks) => markGroup(ideaUuid, branch, marks);
  const tell = (key: string, text: string, about: ReviewedPullRequest[], marks: GroupMarks) =>
    due.notices.push({ key: `${key} ${branch}`, to: "agent", action: "mentioned", text, branchUuids: about.map(({ branchUuid }) => branchUuid), mark: mark(marks) });
  const unmerged = group.pullRequests.filter(isUnmerged);

  if (!everyTaskFinished(group) || unmerged.some(({ reviewedSha }) => reviewedSha)) {
    if (row?.finalAskedAt) due.silent.push(mark({ finalAskedAt: null }));
  } else if (agentUuid && group.tasks.total && !row?.finalAskedAt) {
    // Also before the pull request exists: the agent's skill already says what comes next.
    if (actor?.type === "agent" && actor.actorUuid === agentUuid) due.silent.push(mark({ finalAskedAt: now }));
    else if (unmerged.length && (actor || isPast(lastFinishedAt, ACTOR_LOST_AFTER_MS))) tell("final_review", texts.finalReview(branch), unmerged, { finalAskedAt: now });
  }

  const drafts = unmerged.filter(({ state }) => state === "draft");
  if (!group.canLeaveDraft || !drafts.length) {
    if (row?.canLeaveSince || row?.leaveDraftToldAt) due.silent.push(mark({ canLeaveSince: null, leaveDraftToldAt: null }));
  } else if (agentUuid && !row?.leaveDraftToldAt) {
    if (!row?.canLeaveSince) due.silent.push(mark({ canLeaveSince: now }));
    else if (isPast(row.canLeaveSince, TELL_AFTER_MS)) tell("leave_draft", texts.leaveDraft(branch, drafts), drafts, { leaveDraftToldAt: now });
  }
  return due;
}

/** Message 2 and the two notifications to the person, for one pull request. `groups`: a replacement can be in two. */
function planPullRequest(
  groups: { group: ReviewGroup; pullRequest: ReviewedPullRequest }[], row: Partial<PullRequestMarks> | undefined,
  { companyUuid, agentUuid }: { companyUuid: string; agentUuid: string | null },
): Due {
  const [{ pullRequest }] = groups;
  const { branchUuid, repository, number, url, headSha, reviewedSha, reviewedAt: reviewedAtText, size } = pullRequest;
  const due: Due = { notices: [], silent: [] };
  const now = new Date();
  const mark = (marks: PullRequestMarks) => markPullRequest(branchUuid, marks);
  const details: NotificationDetails = { pullRequest: { repository, number, url } };
  const tell = (to: Notice["to"], action: string, text: string, marks: PullRequestMarks) =>
    due.notices.push({ key: `${action} ${branchUuid}`, to, action, text, ...(to === "person" ? { details } : { branchUuids: [branchUuid] }), mark: mark(marks) });

  // Without any review in the group, message 1 asks for the final review instead.
  const isUncovered = isUnmerged(pullRequest) && (!reviewedSha || headSha !== reviewedSha)
    && groups.some(({ group }) => everyTaskFinished(group) && group.pullRequests.some((other) => isUnmerged(other) && other.reviewedSha));
  if (!isUncovered) {
    if (row?.unreviewedSince || row?.unreviewedToldAt) due.silent.push(mark({ unreviewedSince: null, unreviewedToldAt: null }));
  } else if (agentUuid && !row?.unreviewedToldAt) {
    if (!row?.unreviewedSince) due.silent.push(mark({ unreviewedSince: now }));
    else if (isPast(row.unreviewedSince, TELL_AFTER_MS)) tell("agent", "mentioned", texts.unreviewed(pullRequest), { unreviewedToldAt: now });
  }

  const reviewedAt = reviewedAtText ? new Date(reviewedAtText) : null;
  const wasTold = isReadyTold(row?.readyToldAt, reviewedAt);
  if (!wasTold && groups.every((view) => view.pullRequest.state === "ready")) {
    // Never before the review it belongs to: the database's clock can be ahead of this one.
    const toldAt = reviewedAt && reviewedAt > now ? reviewedAt : now;
    due.notices.push({
      key: `${REVIEW_NOTICE_ACTIONS.ready} ${branchUuid}`, to: "person", action: REVIEW_NOTICE_ACTIONS.ready, text: texts.ready(pullRequest),
      details,
      // `ready` means that the newest commit was reviewed, so it is known.
      mark: (tx, person) => markReadyAsTold(tx, { companyUuid, branchUuid, sha: headSha! }, person ?? null, toldAt),
    });
  }
  if (size?.tooLarge && !row?.sizeToldAt) tell("person", REVIEW_NOTICE_ACTIONS.too_large, texts.tooLarge(pullRequest, size), { sizeToldAt: now });
  return due;
}

/** Everything that is due for the shared branches of an idea. The same call inside the lock decides whether a message is still due. */
async function plan(db: ResearchDb, ideaUuid: string, change?: ReviewChange): Promise<Plan | null> {
  const idea = await db.idea.findUnique({
    where: { uuid: ideaUuid },
    select: {
      uuid: true, companyUuid: true, title: true, projectUuid: true, assigneeType: true, assigneeUuid: true, createdByUuid: true, project: { select: { name: true } },
    },
  });
  if (!idea) return null;
  const { companyUuid, assigneeType, assigneeUuid } = idea;
  const loaded = await loadReviewGroups(db, companyUuid, ideaUuid);
  if (!loaded.length) return null;

  const assignee = assigneeType && assigneeUuid ? await resolveLiveAssignee(companyUuid, { type: assigneeType, uuid: assigneeUuid }, db) : null;
  const agent = assignee?.type === "agent" ? { type: assignee.type, uuid: assignee.uuid } : null;
  const agentUuid = agent?.uuid ?? null;
  const groupRows = await db.ideaReviewGroup.findMany({ where: { ideaUuid } });
  const inGroups = new Map<string, Parameters<typeof planPullRequest>[0]>();
  for (const { group } of loaded) {
    for (const pullRequest of group.pullRequests) inGroups.set(pullRequest.branchUuid, [...(inGroups.get(pullRequest.branchUuid) ?? []), { group, pullRequest }]);
  }
  const stateRows = await db.pullRequestReviewState.findMany({ where: { branchUuid: { in: [...inGroups.keys()] } } });

  const due = [
    ...loaded.map((found) => planGroup(found, groupRows.find(({ branch }) => branch === found.group.branch), { ideaUuid, agentUuid, change })),
    ...[...inGroups].map(([branchUuid, groups]) => planPullRequest(groups, stateRows.find((row) => row.branchUuid === branchUuid), { companyUuid, agentUuid })),
  ];
  const notices = due.flatMap((found) => found.notices);
  const silent = due.flatMap((found) => found.silent);
  const person = notices.some(({ to }) => to === "person") ? await personOf(db, companyUuid, idea) : null;
  // Turned off: it counts as told, so turning it on later doesn't bring back what happened before.
  const isMuted = person !== null && !await wantsPullRequests(db, person);
  return {
    companyUuid, idea, projectName: idea.project.name, recipients: { agent, person },
    notices: notices.filter(({ to }) => !(isMuted && to === "person")),
    silent: [...silent, ...(isMuted ? notices.filter(({ to }) => to === "person").map(({ mark }) => mark) : [])],
  };
}

const saveSilent = (ideaUuid: string, change?: ReviewChange): Promise<void> => prisma.$transaction(async (tx) => {
  await lockReviewState(tx, ideaUuid);
  for (const mark of (await plan(tx, ideaUuid, change))?.silent ?? []) await mark(tx);
});

async function send({ companyUuid, idea, projectName }: Plan, recipient: Recipient, { key, to, action, text, details, branchUuids }: Notice, change?: ReviewChange): Promise<NoticeOutcome> {
  // From the plan inside the lock: a review can have been recorded since the first look, and the mark must be newer than it.
  let mark: Mark = async () => {};
  const pullRequests = await pullRequestsOfBranches(prisma, branchUuids ?? []);
  return sendOnce(
    // The comment is for the agent. A person has the notification and the idea's page.
    {
      companyUuid, projectUuid: idea.projectUuid, projectName, to: [{ recipient, target: { type: "idea", uuid: idea.uuid, title: idea.title } }],
      action, text, asComment: to === "agent", details, pullRequests,
    },
    async (tx) => {
      await lockReviewState(tx, idea.uuid);
      const now = await plan(tx, idea.uuid, change);
      const due = now?.notices.find((found) => found.key === key);
      if (!now || !due) return "stopped";
      ({ mark } = due);
      return due.text === text && now.recipients[to]?.uuid === recipient.uuid && now.idea.projectUuid === idea.projectUuid ? "due" : "changed";
    },
    (tx) => mark(tx, to === "person" ? recipient : undefined),
  );
}

const ATTEMPTS = 3;

/**
 * Tells what is new about the shared pull requests of an idea, each thing once. Call it after the commit of a change to a task, a
 * branch record or a final review, with who changed what when that can have finished the last task. The timer of the pull request check
 * calls it too, so nothing is lost when the server stops in between.
 */
export async function refreshReviewState(ideaUuid: string, change?: ReviewChange): Promise<void> {
  await startWatches(ideaUuid);
  // Another round only when a text or a recipient changed between the first look and the lock.
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const planned = await plan(prisma, ideaUuid, change);
    if (!planned) return;
    if (planned.silent.length) await saveSilent(ideaUuid, change);
    let changed = false;
    for (const notice of planned.notices) {
      const recipient = planned.recipients[notice.to];
      if (recipient) changed = await send(planned, recipient, notice, change) === "changed" || changed;
    }
    if (!changed) return;
  }
}

const logFailure = (ideaUuid: string) => (err: unknown) => log.error({ err, ideaUuid }, "Could not tell what the pull requests of an idea need");

/** The shared pull requests first, then what is new about each one: whether the work is finished and who is told can be different now. */
async function refreshPullRequests(ideaUuid: string, change?: ReviewChange): Promise<void> {
  await refreshReviewState(ideaUuid, change).catch(logFailure(ideaUuid));
  await refreshPullRequestWatch(ideaUuid).catch(logFailure(ideaUuid));
}

/** Does not wait: no page or tool waits for a message. */
export function startReviewRefresh(ideaUuid: string, change?: ReviewChange): void {
  void refreshPullRequests(ideaUuid, change);
}

type LinkedTask = ChangedTask & { companyUuid: string; ideaUuid?: string | null; proposalUuid: string | null; isDesign: boolean };

/** The same for the ideas of these tasks. A design task is planning work and in no group. */
export async function refreshReviewsOfTasks(tasks: LinkedTask[], actor?: ReviewActor): Promise<void> {
  const linked = tasks.filter(({ isDesign, ideaUuid, proposalUuid }) => !isDesign && (ideaUuid || proposalUuid));
  if (!linked.length) return;
  const [{ companyUuid }] = linked;
  // A task that moved to another idea is listed twice, with both links.
  const ideaOf = await directIdeasOfTasks(prisma, companyUuid, linked.map(({ ideaUuid, proposalUuid }, index) => ({ uuid: `${index}`, ideaUuid: ideaUuid ?? null, proposalUuid })));
  for (const ideaUuid of new Set(ideaOf.values())) if (ideaUuid) await refreshPullRequests(ideaUuid, actor && { ...actor, tasks: linked });
}

/** Does not wait: no page or tool waits for a message. */
export function startReviewRefreshOfTasks(tasks: LinkedTask[], actor?: ReviewActor): void {
  refreshReviewsOfTasks(tasks, actor).catch((err) => log.error({ err }, "Could not find the ideas of changed tasks"));
}

/** For the timer: every idea with an open shared pull request, also in companies without a connection to a Git host. */
export async function refreshOpenReviews(signal: AbortSignal): Promise<void> {
  const companies = await prisma.ideaBranch.findMany({ where: openRecord, select: { companyUuid: true }, distinct: ["companyUuid"] });
  for (const { companyUuid } of companies) {
    try {
      for (const ideaUuid of await findIdeasWithOpenReviews(prisma, companyUuid)) {
        if (signal.aborted) return;
        await refreshReviewState(ideaUuid).catch(logFailure(ideaUuid));
      }
    } catch (err) {
      log.error({ err, companyUuid }, "Could not refresh the reviews of a company");
    }
  }
}
