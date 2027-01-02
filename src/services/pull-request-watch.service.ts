// Watches every recorded pull request: tells its agent what is new, and the idea's person when it can be merged. It compares the stored
// facts with what was told, never "before" with "after", so after a stop or a failed send the next pass tells the same.
import type { Prisma } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { connectedGitHosts } from "@/services/git-hosts/connection.service";
import type { PullRequestReview } from "@/services/git-hosts/provider";
import { updateRecordPages } from "@/services/idea-branches/change";
import { workOf } from "@/services/idea-branches/finished-work";
import { hostNameInMarkdown } from "@/services/idea-branches/host-name";
import { workInclude } from "@/services/idea-branches/work-include";
import { personOf, plain, sendOnce, wantsPullRequests, type NoticeOutcome, type NoticeTarget, type Recipient, type SystemNotice } from "@/services/idea-notice.service";
import { forgetAssumedReady, isAboutToStart, markReadyAsTold, saveMarks, startWatches, watchedFacts } from "@/services/pull-request-watch-marks.service";
import { loadReviewGroups, lockReviewState, openRecord, type PrState } from "@/services/pull-request-review.service";
import {
  approvalWithComments, assumptionMarks, changeRequests, clearedMarks, isFinishedStatus, marksAfter, missingMerge, newsOf, NOTHING_TOLD, otherReviews, readyMarks, readyState, standingRequests,
  type Marks, type PullRequestNews, type Readiness, type Told, type WatchedFacts,
} from "@/services/pull-request-rules";
import type { ResearchDb } from "@/services/research-eligibility.service";
import { FINISHED_TASK_STATUSES } from "@/services/task-completion";
import { resolveLiveAssignee } from "@/services/task.service";

const log = logger.child({ module: "pull-request-watch" });

/** What a person's notification is called. */
export const WATCH_NOTICE_ACTIONS = { ready: "pull_request_ready", needs_work: "pull_request_needs_work" } as const;

// ===== Loading =====

const watchInclude = { ...workInclude, watches: true } satisfies Prisma.IdeaBranchInclude;
type Row = Prisma.IdeaBranchGetPayload<{ include: typeof watchInclude }>;
type AgentTarget = { recipient: Recipient; name: string | null; target: NoticeTarget };

/** One recorded pull request with everything that the rules and the tools need. */
export interface WatchedPullRequest {
  row: Row;
  facts: WatchedFacts;
  told: Told;
  /** Whether Chorus has a connection to its Git host. */
  connected: boolean;
  isShared: boolean;
  workFinished: boolean;
  readiness: Readiness;
  /** Each agent once: that of each linked task, or the idea's agent for a shared pull request and for one without a task. */
  agents: AgentTarget[];
}

interface WatchedIdea {
  companyUuid: string;
  idea: { uuid: string; title: string; projectUuid: string; assigneeType: string | null; assigneeUuid: string | null; createdByUuid: string };
  projectName: string;
  pullRequests: WatchedPullRequest[];
}

/** What the review state of a shared pull request means for the merge. */
function sharedReadiness(states: PrState[], canMerge: boolean | null): Readiness {
  const missing = [...new Set(states.flatMap((state): Readiness["missing"] => {
    if (state === "ready" || state === "merged" || state === "closed") return [];
    if (state === "unknown") return ["status_unknown"];
    if (state === "not_finished") return ["final_review"];
    return state === "in_review" ? missingMerge(canMerge) : [state];
  }))];
  return { ready: states.length > 0 && states.every((state) => state === "ready"), missing };
}

export async function loadWatchedIdea(db: ResearchDb, ideaUuid: string): Promise<WatchedIdea | null> {
  const found = await db.idea.findUnique({
    where: { uuid: ideaUuid },
    select: {
      uuid: true, companyUuid: true, title: true, projectUuid: true, assigneeType: true, assigneeUuid: true, createdByUuid: true, project: { select: { name: true } },
    },
  });
  if (!found) return null;
  const { companyUuid, project, ...idea } = found;
  const rows = await db.ideaBranch.findMany({
    where: { companyUuid, prNumber: { not: null }, repository: { ideaUuid } }, orderBy: [{ createdAt: "asc" }, { uuid: "asc" }], include: watchInclude,
  });
  if (!rows.length) return { companyUuid, idea, projectName: project.name, pullRequests: [] };

  const connected = await connectedGitHosts(companyUuid, db);
  const work = await workOf(db, companyUuid, rows);
  const groups = await loadReviewGroups(db, companyUuid, ideaUuid);
  const live = new Map<string, Awaited<ReturnType<typeof resolveLiveAssignee>>>();
  const agentOf = async (type: string | null, uuid: string | null, target: NoticeTarget): Promise<AgentTarget[]> => {
    if (!type || !uuid) return [];
    const key = `${type}:${uuid}`;
    if (!live.has(key)) live.set(key, await resolveLiveAssignee(companyUuid, { type, uuid }, db));
    const assignee = live.get(key);
    return assignee?.type === "agent" ? [{ recipient: { type: "agent", uuid: assignee.uuid }, name: assignee.name, target }] : [];
  };

  const pullRequests: WatchedPullRequest[] = [];
  for (const row of rows) {
    const isConnected = connected.has(row.repository.hostId);
    const facts = watchedFacts(row, { connected: isConnected });
    const { tasks, finished } = work.get(row.uuid)!;
    const isShared = groups.some(({ records }) => records.some(({ uuid }) => uuid === row.uuid));
    const states = groups.flatMap(({ group }) => group.pullRequests.filter(({ branchUuid }) => branchUuid === row.uuid).map(({ state }) => state));
    const agents: AgentTarget[] = [];
    if (isShared || !tasks.length) {
      agents.push(...await agentOf(idea.assigneeType, idea.assigneeUuid, { type: "idea", uuid: idea.uuid, title: idea.title }));
    } else {
      // An agent with several of the tasks hears about it on one that isn't finished.
      const inOrder = [...tasks].sort((a, b) => Number(isDone(a.status)) - Number(isDone(b.status)));
      for (const { uuid, title, assigneeType, assigneeUuid } of inOrder) {
        for (const found of await agentOf(assigneeType, assigneeUuid, { type: "task", uuid, title })) {
          if (!agents.some(({ recipient }) => recipient.uuid === found.recipient.uuid)) agents.push(found);
        }
      }
    }
    pullRequests.push({
      row, facts, told: row.watches[0] ?? NOTHING_TOLD, connected: isConnected, isShared, workFinished: finished, agents,
      readiness: isShared ? sharedReadiness(states, facts.canMerge) : readyState(facts),
    });
  }
  return { companyUuid, idea, projectName: project.name, pullRequests };
}

const isDone = (status: string) => FINISHED_TASK_STATUSES.includes(status);

// ===== What the tools say =====

export interface WatchStatus {
  /** Whether Chorus wakes the agents when something about the pull request changes. */
  active: boolean;
  /** Why not. Left out when nothing can change any more: it is merged, or closed with its work finished. */
  reason?: "not_connected" | "no_access" | "token_refused" | "no_pull_request" | "not_read_yet";
  /** The names of the agents. Empty when no agent is assigned: then the idea's person gets a notification. */
  wakes: string[];
}

export interface PullRequestWatchView { readiness: Readiness; watch: WatchStatus }

function watchStatus({ row, facts, connected, workFinished, agents }: WatchedPullRequest): WatchStatus {
  const wakes = agents.flatMap(({ name }) => name ?? []);
  if (facts.status === "merged" || (facts.status === "closed" && workFinished)) return { active: false, wakes };
  const reason = !connected ? "not_connected"
    : row.hostError === "no_access" ? "no_access"
      : row.hostError === "auth" || row.hostError === "token_unreadable" ? "token_refused"
        : row.hostReadAt === null ? "not_read_yet" : undefined;
  return { active: !reason, ...(reason && { reason }), wakes };
}

/** Adds to each recorded pull request what it still needs for the merge and whether Chorus watches it. */
export async function withWatch<P extends object, T extends { uuid: string; pullRequest: P | null }>(
  branches: T[],
): Promise<(Omit<T, "pullRequest"> & { pullRequest: (P & Partial<PullRequestWatchView>) | null })[]> {
  const uuids = branches.filter(({ pullRequest }) => pullRequest).map(({ uuid }) => uuid);
  const ideas = uuids.length ? await prisma.ideaRepository.findMany({
    where: { branches: { some: { uuid: { in: uuids } } } }, select: { ideaUuid: true }, distinct: ["ideaUuid"],
  }) : [];
  const loaded = await Promise.all(ideas.map(({ ideaUuid }) => loadWatchedIdea(prisma, ideaUuid)));
  const views = new Map<string, PullRequestWatchView>(loaded.flatMap((idea) => idea?.pullRequests ?? [])
    .map((pullRequest) => [pullRequest.row.uuid, { readiness: pullRequest.readiness, watch: watchStatus(pullRequest) }]));
  return branches.map((branch) => ({ ...branch, pullRequest: branch.pullRequest && { ...branch.pullRequest, ...views.get(branch.uuid) } }));
}

/** `withWatch` for the branches of several repositories. Reads each idea once. */
export async function repositoriesWithWatch<P extends object, T extends { uuid: string; pullRequest: P | null }, R extends { branches: T[] }>(repositories: R[]) {
  const watched = new Map((await withWatch<P, T>(repositories.flatMap(({ branches }) => branches))).map((branch) => [branch.uuid, branch]));
  return repositories.map((repository) => ({ ...repository, branches: repository.branches.map(({ uuid }) => watched.get(uuid)!) }));
}

const CHECK_YOURSELF = "Check the pull request yourself.";
const NOT_WATCHED: Record<NonNullable<WatchStatus["reason"]>, string> = {
  no_pull_request: "Chorus watches a pull request once it is recorded. Record it with its link when you open it.",
  not_connected: `Chorus doesn't watch this pull request: the workspace has no connection to its Git host. ${CHECK_YOURSELF}`,
  no_access: `Chorus doesn't watch this pull request: its token can't read this repository. ${CHECK_YOURSELF}`,
  token_refused: `Chorus doesn't watch this pull request: the Git host refuses the token, or the token can't be read. ${CHECK_YOURSELF}`,
  not_read_yet: "Chorus hasn't read this pull request yet. Call this tool once more. If the answer is the same, check the pull request yourself.",
};

/** What the agent that recorded the pull request does next. */
export function watchNote({ active, reason, wakes }: WatchStatus): string {
  if (reason) return NOT_WATCHED[reason];
  if (!active) return "Nothing more can change on this pull request, so Chorus doesn't watch it.";
  const told = wakes.length ? `wakes ${wakes.map(plain).join(", ")}` : "tells the idea's person, because no agent is assigned,";
  return `Chorus watches this pull request and ${told} when it needs work. End your turn instead of waiting for it.`;
}

// ===== What is due =====

type Mark = (tx: ResearchDb) => Promise<unknown>;

interface Notice extends Pick<SystemNotice, "to" | "action" | "text" | "asComment" | "details" | "pullRequests"> {
  /** The same message has the same key each time it is planned. */
  key: string;
  /** Saves that it was sent. */
  mark: Mark;
}

interface Plan extends Omit<WatchedIdea, "pullRequests"> {
  notices: Notice[];
  /** What changes without a message. */
  silent: { row: Row; mark: Mark; changesReady: boolean }[];
}

const LISTED_CHECKS = 10;
const shortSha = (sha: string | null) => (sha ?? "").slice(0, 7);
const nameOf = ({ prNumber, repository }: Row) => `${plain(repository.repo)}#${prNumber}`;
const linkOf = (row: Row) => row.prUrl ? `[${nameOf(row)}](${plain(row.prUrl)})` : nameOf(row);

const REVIEW_TEXT: Record<PullRequestReview["state"], string> = { approved: "Approved with comments", changes_requested: "Changes requested", commented: "Review with comments" };
const reviewLine = ({ state, author, url }: PullRequestReview) => `${REVIEW_TEXT[state]}${author ? ` by ${hostNameInMarkdown(author)}` : ""}: ${plain(url)}`;

function nextStep(news: PullRequestNews[]): string {
  const [first] = news;
  if (first === "merged") return "Next: finish what is left of the work.";
  if (first === "closed") return "Next: if it is still needed, open a new PR and record it. Otherwise say on this page why not.";
  const wakes = "Then end your turn. Chorus wakes you when the PR changes again.";
  if (news.some((kind) => kind === "changes_requested" || kind === "conflict" || kind === "checks_failed")) return `Next: fix this on the PR's branch and push. ${wakes}`;
  if (news.includes("review")) return `Next: read the comments. If they ask for a change, make it on the PR's branch and push. ${wakes}`;
  return "Next: end your turn. Chorus wakes you when the PR changes again.";
}

/** Names and links only. Never the text of a review: it comes from outside and would reach the agent's prompt. */
function newsText({ row, facts, told }: WatchedPullRequest, news: PullRequestNews[]): string {
  const { headSha, checksFailed: failed, status } = facts;
  const lines: Record<PullRequestNews, () => string[]> = {
    changes_requested: () => {
      const requests = changeRequests(facts, told);
      return requests.length ? requests.map(reviewLine) : [`Changes requested: ${plain(row.prUrl ?? nameOf(row))}`];
    },
    review: () => {
      const standing = standingRequests(facts.reviews);
      // Its reviewer approved later, so only the comments are left to read.
      const isWithdrawn = (review: PullRequestReview) => review.state === "changes_requested" && !standing.includes(review);
      return otherReviews(facts, told, news).map((review) => reviewLine(isWithdrawn(review) ? { ...review, state: "commented" } : review));
    },
    conflict: () => ["Conflict with the base branch"],
    checks_failed: () => {
      const more = failed.length - LISTED_CHECKS;
      const names = [...failed.slice(0, LISTED_CHECKS).map(({ name }) => hostNameInMarkdown(name)), ...(more > 0 ? [`and ${more} more`] : [])].join(", ");
      return [`${failed.length === 1 ? "1 check" : `${failed.length} checks`} failed on ${shortSha(headSha)}${names && `: ${names}`}`];
    },
    approved: () => {
      const approval = approvalWithComments(facts, told);
      const then = status === "draft" ? "The PR is still a draft, so it can't be merged yet." : "Chorus tells the person who merges.";
      return [`Approved at ${shortSha(headSha)}. ${then}`, ...(approval ? [reviewLine(approval)] : [])];
    },
    merged: () => ["Merged"],
    closed: () => ["Closed without a merge"],
  };
  // Without the empty line, Markdown adds the next step to the last list item.
  return [`PR ${linkOf(row)} changed:`, ...news.flatMap((kind) => lines[kind]()).map((line) => `- ${line}`), "", nextStep(news)].join("\n");
}

const readyText = ({ row }: WatchedPullRequest) =>
  `${plain(row.prUrl ?? nameOf(row))} can be merged: its newest commit is approved, and its Git host allows the merge.`;

const isSame = (told: Told, marks: Marks) => Object.entries(marks).every(([key, value]) => {
  const before = told[key as keyof Told];
  return before instanceof Date && value instanceof Date ? +before === +value : before === value;
});

/** Everything that is due for the pull requests of an idea. The same call inside the lock decides whether a message is still due. */
async function plan(db: ResearchDb, ideaUuid: string): Promise<Plan | null> {
  const loaded = await loadWatchedIdea(db, ideaUuid);
  if (!loaded?.pullRequests.length) return null;
  const { companyUuid, idea, projectName } = loaded;
  const now = new Date();
  const notices: Notice[] = [];
  const silent: Plan["silent"] = [];
  let person: Recipient | null | undefined;
  let isMuted = false;
  const findPerson = async () => {
    if (person === undefined) {
      person = await personOf(db, companyUuid, idea);
      isMuted = person !== null && !await wantsPullRequests(db, person);
    }
    return person;
  };
  const ideaTarget: NoticeTarget = { type: "idea", uuid: idea.uuid, title: idea.title };

  for (const pullRequest of loaded.pullRequests) {
    const { row, facts, isShared, workFinished, readiness, agents } = pullRequest;
    const { uuid: branchUuid, prNumber, prUrl, repository } = row;
    const details = { pullRequest: { repository: repository.repo, number: prNumber!, url: prUrl } };
    const quietly: Marks = { ...clearedMarks(facts, pullRequest.told), ...readyMarks(readiness, facts.headSha, pullRequest.told, now), ...assumptionMarks(facts, readiness, pullRequest.told) };
    const told: Told = { ...pullRequest.told, ...quietly };
    const current = { ...pullRequest, told };

    let isDue = false;
    if (told.startedAt) {
      const forAgent = newsOf(facts, told, workFinished);
      const news = agents.length ? forAgent : newsOf(facts, told, workFinished, "person");
      const recipient = agents.length || !news.length ? null : await findPerson();
      const marks = marksAfter(facts, told, news);
      if (news.length && (agents.length || !isMuted)) {
        // Without anybody to tell, the marks stay as they are, and a later pass tries again.
        isDue = true;
        const to = agents.length ? agents.map(({ recipient, target }) => ({ recipient, target })) : recipient ? [{ recipient, target: ideaTarget }] : [];
        if (to.length) {
          notices.push({
            key: `news ${branchUuid}`, to, action: WATCH_NOTICE_ACTIONS.needs_work, text: newsText(current, news),
            // The comment is for an agent. A person has the notification.
            asComment: agents.length > 0,
            details: { ...details, news, ...(news.includes("checks_failed") && { failedChecks: facts.checksFailed.length }) },
            // `repoKey` is the repository in lower case.
            pullRequests: [{ hostId: repository.hostId, repoKey: repository.repo.toLowerCase(), number: prNumber! }],
            mark: (tx) => saveMarks(tx, branchUuid, marks),
          });
        }
      } else if (news.length) {
        // Turned off: it counts as told, so turning it on later doesn't bring back what happened before.
        Object.assign(quietly, marks);
      } else if (forAgent.length) {
        Object.assign(quietly, marksAfter(facts, told, forAgent));
      }
      // For a shared one, the review state decides when it is told.
      if (!isShared && readiness.ready && told.readyToldSha !== facts.headSha && await findPerson()) {
        const ready = { companyUuid, branchUuid, sha: facts.headSha! };
        if (isMuted) silent.push({ row, mark: (tx) => markReadyAsTold(tx, ready, null, now), changesReady: false });
        else {
          notices.push({
            key: `ready ${branchUuid}`, to: [{ recipient: person!, target: ideaTarget }], action: WATCH_NOTICE_ACTIONS.ready, text: readyText(current),
            asComment: false, details, mark: (tx) => markReadyAsTold(tx, ready, person!, now),
          });
        }
      }
    }
    // Nothing to say about the end, so the timer doesn't have to come back to it.
    if (!isDue && isFinishedStatus(facts.status) && told.finishedTold !== facts.status && (told.startedAt || !await isAboutToStart(db, row, repository.hostId))) quietly.finishedTold = facts.status;
    if (!isSame(pullRequest.told, quietly) || !row.watches.length) {
      const mark: Mark = async (tx) => {
        await saveMarks(tx, branchUuid, quietly);
        if (quietly.readyToldSha === null) await forgetAssumedReady(tx, branchUuid);
      };
      silent.push({ row, mark, changesReady: "readySha" in quietly });
    }
  }
  return { companyUuid, idea, projectName, notices, silent };
}

/** A message about a later set told `recipient` that this pull request was closed. The watch doesn't tell the same agent or person again. */
export async function countCloseAsTold(tx: ResearchDb, ideaUuid: string, branchUuid: string, recipient: Recipient): Promise<void> {
  await lockReviewState(tx, ideaUuid);
  const loaded = await loadWatchedIdea(tx, ideaUuid);
  const found = loaded?.pullRequests.find(({ row }) => row.uuid === branchUuid);
  if (!loaded || found?.facts.status !== "closed") return;
  const others = found.agents.length ? found.agents.map((agent) => agent.recipient) : [await personOf(tx, loaded.companyUuid, loaded.idea)];
  if (others.every((other) => other?.type === recipient.type && other.uuid === recipient.uuid)) await saveMarks(tx, branchUuid, { finishedTold: "closed" });
}

// ===== One pass =====

async function saveSilent(ideaUuid: string): Promise<void> {
  const silent = await prisma.$transaction(async (tx) => {
    await lockReviewState(tx, ideaUuid);
    const now = (await plan(tx, ideaUuid))?.silent ?? [];
    for (const { mark } of now) await mark(tx);
    return now;
  });
  // The Pending list reads itself again after a change of the idea.
  for (const { row, changesReady } of silent) if (changesReady) await updateRecordPages(row);
}

const isSameTo = (a: Notice["to"], b: Notice["to"]) => a.length === b.length && a.every(({ recipient, target }, index) =>
  recipient.type === b[index].recipient.type && recipient.uuid === b[index].recipient.uuid && target.uuid === b[index].target.uuid);

function send({ companyUuid, idea, projectName }: Plan, { key, to, action, text, asComment, details, pullRequests }: Notice): Promise<NoticeOutcome> {
  // From the plan inside the lock, so it covers exactly what the text says.
  let mark: Mark = async () => {};
  return sendOnce(
    { companyUuid, projectUuid: idea.projectUuid, projectName, to, action, text, asComment, details, pullRequests },
    async (tx) => {
      await lockReviewState(tx, idea.uuid);
      const now = await plan(tx, idea.uuid);
      const due = now?.notices.find((found) => found.key === key);
      if (!now || !due) return "stopped";
      ({ mark } = due);
      return due.text === text && isSameTo(due.to, to) && now.idea.projectUuid === idea.projectUuid ? "due" : "changed";
    },
    (tx) => mark(tx),
  );
}

const ATTEMPTS = 3;

/**
 * Tells what is new about the pull requests of an idea, each thing once, and saves which of them are ready. Call it after a read that
 * changed a record. The timer calls it too, so nothing is lost when the server stops in between.
 */
export async function refreshPullRequestWatch(ideaUuid: string): Promise<void> {
  await startWatches(ideaUuid);
  // Another round only when a text or a recipient changed between the first look and the lock.
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const planned = await plan(prisma, ideaUuid);
    if (!planned) return;
    if (planned.silent.length) await saveSilent(ideaUuid);
    let changed = false;
    for (const notice of planned.notices) changed = await send(planned, notice) === "changed" || changed;
    if (!changed) return;
  }
}

/** Every pull request that can have news or is still listed as ready although it is finished. */
const toWatch = (): Prisma.IdeaBranchWhereInput => ({
  prNumber: { not: null },
  OR: [
    // `openRecord` also has one that the host closed and that was reported as open before.
    { AND: [openRecord, { OR: [
      { hostStatus: null }, { hostStatus: { not: "closed" } }, { hostError: { not: null } }, { watches: { none: { finishedTold: "closed" } } },
    ] }] },
    { watches: { none: {} } },
    { watches: { some: { OR: [{ finishedTold: null }, { readySha: { not: null } }] } } },
    { hostStatus: "merged", watches: { some: { finishedTold: "closed" } } },
  ],
});

/** For the timer: every idea with something to watch, also in companies without a connection to a Git host. */
export async function refreshWatchedPullRequests(signal: AbortSignal): Promise<void> {
  const ideas = await prisma.ideaRepository.findMany({
    where: { branches: { some: toWatch() } }, select: { ideaUuid: true }, distinct: ["ideaUuid"], orderBy: { ideaUuid: "asc" },
  });
  for (const { ideaUuid } of ideas) {
    if (signal.aborted) return;
    await refreshPullRequestWatch(ideaUuid).catch((err) => log.error({ err, ideaUuid }, "Could not tell what is new about the pull requests of an idea"));
  }
}
