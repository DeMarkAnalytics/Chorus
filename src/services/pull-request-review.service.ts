// The review state of the pull requests that several tasks share. The only place that works it out: tools, screens and messages show the result.
import { z } from "zod";
import type { IdeaBranch, Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import { parseVerdict } from "@/lib/review-verdict";
import { batchResolveActorIdentities, isAssignmentOwnedByActor } from "@/lib/uuid-resolver";
import type { AuthContext } from "@/types/auth";
import { connectedGitHosts } from "@/services/git-hosts/connection.service";
import type { PullRequestStatus } from "@/services/git-hosts/provider";
import { recordedBranchNameWarning, setBranchName } from "@/services/idea-branches/branch-name";
import { lockIdea, noteChange, withTasks } from "@/services/idea-branches/change";
import { commitIdSchema } from "@/services/idea-branches/commit-id";
import { countedSource, countedStatus, type CountedStatus } from "@/services/idea-branches/counted-status";
import { directIdeasOfTasks } from "@/services/idea-branches/direct-idea";
import { branchesOfIdeas } from "@/services/idea-branches/idea-branch";
import { startRefresh } from "@/services/idea-branches/refresh";
import { directIdeaUuidOfProposal } from "@/services/lineage.service";
import { requireEntityAccess } from "@/services/project-access.service";
import type { ResearchDb } from "@/services/research-eligibility.service";
import { FINISHED_TASK_STATUSES } from "@/services/task-completion";
import { startReviewRefresh } from "@/services/pull-request-review-notice.service";
import { unsettled } from "@/services/task-set.service";

/** GitHub shows at most 20,000 changed lines and 300 files of a pull request. The warning comes at half of that. */
export const LARGE_PULL_REQUEST_LINES = 10_000;
export const LARGE_PULL_REQUEST_FILES = 150;

export type PrState = "merged" | "closed" | "unknown" | "draft" | "not_finished" | "new_commits" | "ready" | "in_review";
/** Why the pull requests of a group can't leave draft. */
export type Missing = "tasks_open" | "pull_request" | "final_review" | "new_commits";
export interface ActorRef { type: string; uuid: string; name: string | null }

export interface ReviewedPullRequest {
  /** UUID of the branch record. */
  branchUuid: string;
  repository: string;
  branch: string;
  branchNameWarning?: string;
  number: number;
  url: string | null;
  state: PrState;
  /** The newest commit; null when it is not known. */
  headSha: string | null;
  /** The newest commit that a review covers. */
  reviewedSha: string | null;
  /** When a review last covered new commits. */
  reviewedAt: string | null;
  /** Who recorded that review. */
  reviewedBy: ActorRef | null;
  size: { lines: number; files: number; tooLarge: boolean } | null;
  /** Where the status, the newest commit and the size come from. */
  source: "host" | "report";
  /** When they were read or reported (ISO 8601). */
  at: string | null;
  /** Who reported them; null for the host. */
  by: ActorRef | null;
}

/** All work that goes to one shared branch: the idea's branch, or the branch of a later set of its tasks. */
export interface ReviewGroup {
  branch: string;
  taskSet: { position: number; title: string } | null;
  tasks: { finished: number; total: number };
  canLeaveDraft: boolean;
  missing: Missing[];
  /** The repositories behind `pull_request` in `missing`. `closed`: every pull request there was closed without merging. */
  missingPullRequests: { repository: string; closed: boolean }[];
  /** Every pull request of the group is merged, or was closed after another one was merged. */
  merged: boolean;
  pullRequests: ReviewedPullRequest[];
}

// ===== The facts and the state of one pull request =====

type FactRow = Pick<IdeaBranch, "hostStatus" | "hostReadAt" | "hostError" | "reportedStatus" | "reportedAt" | "reportedByType" | "reportedByUuid"
  | "headSha" | "canMerge" | "additions" | "deletions" | "changedFiles" | "reportedHeadSha" | "reportedCanMerge" | "reportedLines" | "reportedFiles">;

export interface ReviewFacts {
  status: CountedStatus;
  headSha: string | null;
  canMerge: boolean | null;
  lines: number | null;
  files: number | null;
  source: "host" | "report";
  at: Date | null;
  by: { type: string; uuid: string } | null;
}

/** What is known about a pull request, all from the one source that counts. */
export function reviewFacts(row: FactRow, options: { connected: boolean }): ReviewFacts {
  const source = countedSource(row, options);
  const status = countedStatus(row, options);
  if (source === "report") {
    return {
      status, source, headSha: row.reportedHeadSha, canMerge: row.reportedCanMerge, lines: row.reportedLines, files: row.reportedFiles, at: row.reportedAt,
      by: row.reportedByType && row.reportedByUuid ? { type: row.reportedByType, uuid: row.reportedByUuid } : null,
    };
  }
  const lines = row.additions === null || row.deletions === null ? null : row.additions + row.deletions;
  return { status, source, headSha: row.headSha, canMerge: row.canMerge, lines, files: row.changedFiles, at: row.hostReadAt, by: null };
}

/** The first match wins, so the order of these lines is the rule. */
function stateOf({ status, headSha, canMerge }: ReviewFacts, reviewedSha: string | null, everyTaskFinished: boolean): PrState {
  if (status === "merged" || status === "closed" || status === "unknown" || status === "draft") return status;
  if (!everyTaskFinished || !reviewedSha) return "not_finished";
  if (headSha !== reviewedSha) return "new_commits";
  return canMerge ? "ready" : "in_review";
}

const NOT_FINISHED: PullRequestStatus[] = ["draft", "open", "approved"];
const sizeOf = ({ status, lines, files }: ReviewFacts): ReviewedPullRequest["size"] => lines === null || files === null ? null : {
  lines, files, tooLarge: (NOT_FINISHED as string[]).includes(status) && (lines >= LARGE_PULL_REQUEST_LINES || files >= LARGE_PULL_REQUEST_FILES),
};

export const isUnmerged = ({ state }: Pick<ReviewedPullRequest, "state">): boolean => state !== "merged" && state !== "closed";

// ===== Review groups =====

interface GroupTask { uuid: string; status: string; taskSetUuid: string | null; completedAt: Date | null }

interface LoadedRecord {
  uuid: string;
  repositoryUuid: string;
  repository: string;
  branch: string;
  url: string | null;
  taskUuids: string[];
  facts: ReviewFacts;
  reviewedSha: string | null;
  reviewedAt: Date | null;
  reviewedBy: { type: string; uuid: string } | null;
  /** As `unsettled` reads it. */
  pullRequest: { number: number | null; status: CountedStatus | null };
}

export interface LoadedGroup {
  group: ReviewGroup;
  records: LoadedRecord[];
  /** When the newest finished task was finished; null when there is none, or when it was not kept. */
  lastFinishedAt: Date | null;
  /** Whether a change to this task changed this group. `taskSetUuid`: the set it was in, for a task that left the group. */
  concerns: (task: { uuid: string; taskSetUuid: string | null }) => boolean;
}

interface IdeaWork {
  /** The tasks whose direct idea it is, in its own project, without design tasks. */
  tasks: GroupTask[];
  /** The active sets of its proposals, by position. */
  sets: { uuid: string; position: number; title: string }[];
}

async function workOfIdeas(db: ResearchDb, companyUuid: string, projectOf: Map<string, string>): Promise<Map<string, IdeaWork>> {
  const ideaUuids = [...projectOf.keys()];
  const found = await db.proposal.findMany({
    where: { companyUuid, projectUuid: { in: [...new Set(projectOf.values())] }, inputType: "idea", OR: ideaUuids.map((uuid) => ({ inputUuids: { array_contains: [uuid] } })) },
    select: {
      uuid: true, projectUuid: true, inputType: true, inputUuids: true,
      taskSets: { where: { status: "active" }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { uuid: true, position: true, title: true } },
    },
  });
  const proposals = found.map((proposal) => ({ ...proposal, ideaUuid: directIdeaUuidOfProposal(proposal) ?? "" }))
    .filter(({ ideaUuid, projectUuid }) => projectOf.get(ideaUuid) === projectUuid);
  const tasks = await db.task.findMany({
    where: { companyUuid, isDesign: false, OR: [{ ideaUuid: { in: ideaUuids } }, { proposalUuid: { in: proposals.map(({ uuid }) => uuid) } }] },
    select: { uuid: true, status: true, taskSetUuid: true, completedAt: true, projectUuid: true, ideaUuid: true, proposalUuid: true },
  });
  const ideaOf = await directIdeasOfTasks(db, companyUuid, tasks);
  return new Map(ideaUuids.map((ideaUuid) => [ideaUuid, {
    tasks: tasks.filter(({ uuid, projectUuid }) => ideaOf.get(uuid) === ideaUuid && projectUuid === projectOf.get(ideaUuid)),
    sets: proposals.filter((proposal) => proposal.ideaUuid === ideaUuid).flatMap(({ taskSets }) => taskSets),
  }]));
}

const recorderKey = (branchUuid: string, reviewedAt?: Date | null) => `${branchUuid} ${reviewedAt?.getTime()}`;

/** Who recorded each passed review. A review and the `reviewedAt` that it set have the same time. */
async function recordersOf(db: ResearchDb, companyUuid: string, ideaUuids: string[]): Promise<Map<string, { type: string; uuid: string }>> {
  if (!ideaUuids.length) return new Map();
  const reviews = await db.ideaFinalReview.findMany({
    where: { companyUuid, ideaUuid: { in: [...new Set(ideaUuids)] }, result: "pass", kind: { not: "main_update" } },
    select: { pullRequests: true, createdAt: true, recordedByType: true, recordedByUuid: true },
  });
  return new Map(reviews.flatMap(({ pullRequests, createdAt, recordedByType, recordedByUuid }) =>
    reviewedCommits(pullRequests).map(({ branchUuid }) => [recorderKey(branchUuid, createdAt), { type: recordedByType, uuid: recordedByUuid }] as const)));
}

async function recordsOfIdeas(db: ResearchDb, companyUuid: string, ideaUuids: string[]): Promise<Map<string, LoadedRecord[]>> {
  const rows = await db.ideaBranch.findMany({
    where: { companyUuid, repository: { ideaUuid: { in: ideaUuids } } },
    orderBy: [{ repository: { createdAt: "asc" } }, { repositoryUuid: "asc" }, { prNumber: { sort: "asc", nulls: "first" } }],
    include: { repository: { select: { ideaUuid: true, hostId: true, repo: true } }, tasks: { select: { taskUuid: true } }, reviewStates: true },
  });
  const result = new Map<string, LoadedRecord[]>();
  if (!rows.length) return result;
  const connected = await connectedGitHosts(companyUuid, db);
  const recorders = await recordersOf(db, companyUuid, rows.flatMap(({ repository, reviewStates }) => (reviewStates[0]?.reviewedAt ? repository.ideaUuid : [])));
  for (const row of rows) {
    const { ideaUuid, hostId, repo } = row.repository;
    const facts = reviewFacts(row, { connected: connected.has(hostId) });
    const review = row.reviewStates[0];
    result.set(ideaUuid, [...(result.get(ideaUuid) ?? []), {
      uuid: row.uuid, repositoryUuid: row.repositoryUuid, repository: repo, branch: row.branch, url: row.prUrl,
      taskUuids: row.tasks.map(({ taskUuid }) => taskUuid), facts,
      reviewedSha: review?.reviewedSha ?? null, reviewedAt: review?.reviewedAt ?? null,
      reviewedBy: recorders.get(recorderKey(row.uuid, review?.reviewedAt)) ?? null,
      pullRequest: { number: row.prNumber, status: row.prNumber === null ? null : facts.status },
    }]);
  }
  return result;
}

/** A recorded name can hold characters that a shell runs. */
function namedBranch(branch: string): { branch: string; branchNameWarning?: string } {
  const branchNameWarning = recordedBranchNameWarning(branch);
  return { branch, ...(branchNameWarning && { branchNameWarning }) };
}

/** The pull requests and tasks of one branch. null: nothing was recorded for it. */
function loadGroup(
  { branch, taskSet, tasks, holdsSet, records, otherBranches }: {
    branch: string; taskSet: ReviewGroup["taskSet"]; tasks: GroupTask[]; holdsSet: (taskSetUuid: string | null) => boolean;
    records: LoadedRecord[]; otherBranches: Set<string>;
  },
  actors: Map<string, { name: string }>,
): LoadedGroup | null {
  const onBranch = records.filter((record) => record.branch === branch);
  const mergedIn = new Set(onBranch.filter(({ pullRequest }) => pullRequest.status === "merged").map(({ repositoryUuid }) => repositoryUuid));
  const candidates = new Set(tasks.map(({ uuid }) => uuid));
  // A pull request from another branch takes the place of the shared one, until the shared one is merged. After that it is a task's own.
  const replacements = records.filter((record) => record.pullRequest.number !== null && record.branch !== branch && !otherBranches.has(record.branch)
    && !mergedIn.has(record.repositoryUuid) && record.taskUuids.some((uuid) => candidates.has(uuid)));
  const own = [...onBranch, ...replacements];
  if (!own.length) return null;

  // A task that only delivered elsewhere doesn't hold back the group. A temporary branch without a pull request is no delivery yet.
  const inGroup = new Set(own.flatMap(({ taskUuids }) => taskUuids));
  const elsewhere = new Set(records.filter((record) => !own.includes(record) && (record.pullRequest.number !== null || mergedIn.has(record.repositoryUuid)))
    .flatMap(({ taskUuids }) => taskUuids));
  const groupTasks = tasks.filter(({ uuid }) => inGroup.has(uuid) || !elsewhere.has(uuid));
  const finished = groupTasks.filter(({ status }) => FINISHED_TASK_STATUSES.includes(status)).length;
  const everyTaskFinished = finished === groupTasks.length;

  const newest = new Map<string, number>();
  for (const { repositoryUuid, pullRequest } of own) newest.set(repositoryUuid, Math.max(newest.get(repositoryUuid) ?? 0, pullRequest.number ?? 0));
  const named = (actor: { type: string; uuid: string } | null) => actor && { ...actor, name: actors.get(`${actor.type}:${actor.uuid}`)?.name ?? null };
  const pullRequests = own
    .filter(({ repositoryUuid, pullRequest: { number, status } }) => number !== null && (status !== "closed" || number === newest.get(repositoryUuid)))
    .map(({ uuid, repository, branch, url, facts, reviewedSha, reviewedAt, reviewedBy, pullRequest }): ReviewedPullRequest => ({
      branchUuid: uuid, repository, ...namedBranch(branch), number: pullRequest.number!, url,
      state: stateOf(facts, reviewedSha, everyTaskFinished),
      headSha: facts.headSha, reviewedSha,
      // After a failed review the old time would read like a review that still counts.
      reviewedAt: reviewedSha ? reviewedAt?.toISOString() ?? null : null,
      reviewedBy: reviewedSha ? named(reviewedBy) : null,
      size: sizeOf(facts), source: facts.source, at: facts.at?.toISOString() ?? null,
      by: named(facts.by),
    }));

  const unmerged = pullRequests.filter(isUnmerged);
  const awaited = unsettled(own);
  // A closed pull request is none: until a new one is there, or the record is removed, the others don't leave draft alone.
  const withOpen = new Set(own.filter(({ uuid }) => unmerged.some(({ branchUuid }) => branchUuid === uuid)).map(({ repositoryUuid }) => repositoryUuid));
  const withoutOpen = new Map(awaited.filter(({ repositoryUuid }) => !withOpen.has(repositoryUuid)).map(({ repositoryUuid, repository }) =>
    [repositoryUuid, { repository, closed: awaited.every((record) => record.repositoryUuid !== repositoryUuid || record.pullRequest.number !== null) }]));
  const missing: Missing[] = [
    ...(everyTaskFinished ? [] : ["tasks_open" as const]),
    // Nothing is missing once everything is merged, although nothing can leave draft then.
    ...(withoutOpen.size ? ["pull_request" as const] : []),
    ...(unmerged.some(({ reviewedSha }) => !reviewedSha) ? ["final_review" as const] : []),
    ...(unmerged.some(({ headSha, reviewedSha }) => reviewedSha && headSha !== reviewedSha) ? ["new_commits" as const] : []),
  ];
  const finishedAt = groupTasks.flatMap(({ completedAt }) => completedAt?.getTime() ?? []);
  return {
    records: own,
    lastFinishedAt: finishedAt.length ? new Date(Math.max(...finishedAt)) : null,
    concerns: ({ uuid, taskSetUuid }) => candidates.has(uuid) ? groupTasks.some((task) => task.uuid === uuid) : holdsSet(taskSetUuid),
    group: {
      branch, taskSet, tasks: { finished, total: groupTasks.length },
      canLeaveDraft: unmerged.length > 0 && !missing.length, missing, missingPullRequests: [...withoutOpen.values()],
      merged: !awaited.length, pullRequests,
    },
  };
}

/** The groups of these ideas, the idea's branch first and then its sets in order. An idea without one is left out. The number of queries is fixed. */
async function loadGroups(db: ResearchDb, companyUuid: string, ideaUuids: string[]): Promise<Map<string, LoadedGroup[]>> {
  const result = new Map<string, LoadedGroup[]>();
  const branches = await branchesOfIdeas(db, companyUuid, ideaUuids);
  if (!branches.size) return result;
  const recordsOf = await recordsOfIdeas(db, companyUuid, [...branches.keys()]);
  if (!recordsOf.size) return result;
  const workOf = await workOfIdeas(db, companyUuid, new Map([...recordsOf.keys()].map((uuid) => [uuid, branches.get(uuid)!.projectUuid])));
  const people = [...recordsOf.values()].flat().flatMap(({ facts, reviewedBy }) => [facts.by, reviewedBy].flatMap((actor) => actor ?? []));
  const actors = people.length ? await batchResolveActorIdentities(companyUuid, people, false, db) : new Map();

  for (const [ideaUuid, records] of recordsOf) {
    const ideaBranch = branches.get(ideaUuid)!.branch;
    const { tasks, sets } = workOf.get(ideaUuid)!;
    const positionOf = new Map(sets.map(({ uuid, position }) => [uuid, position]));
    // Sets of two proposals at the same position share a branch, and so a group.
    const inOrder = [...new Set([1, ...positionOf.values()])].sort((a, b) => a - b).map((position) => {
      const set = sets.find((candidate) => candidate.position === position);
      const holdsSet = (taskSetUuid: string | null) => (positionOf.get(taskSetUuid ?? "") ?? 1) === position;
      return {
        branch: setBranchName(ideaBranch, position), taskSet: set ? { position, title: set.title } : null,
        holdsSet, tasks: tasks.filter(({ taskSetUuid }) => holdsSet(taskSetUuid)),
      };
    });
    const names = inOrder.map(({ branch }) => branch);
    const loaded = inOrder.flatMap((group) =>
      loadGroup({ ...group, records, otherBranches: new Set(names.filter((name) => name !== group.branch)) }, actors) ?? []);
    if (loaded.length) result.set(ideaUuid, loaded);
  }
  return result;
}

export const loadReviewGroups = async (db: ResearchDb, companyUuid: string, ideaUuid: string): Promise<LoadedGroup[]> =>
  (await loadGroups(db, companyUuid, [ideaUuid])).get(ideaUuid) ?? [];

/** Every shared branch of an idea with its review state. Empty when the idea has no branch of its own, or nothing was recorded on it. */
export async function listReviewGroups(db: ResearchDb, { companyUuid, ideaUuid }: { companyUuid: string; ideaUuid: string }): Promise<ReviewGroup[]> {
  return (await loadReviewGroups(db, companyUuid, ideaUuid)).map(({ group }) => group);
}

/** A record whose pull request may be neither merged nor closed, whichever source counts. */
export const openRecord: Prisma.IdeaBranchWhereInput = {
  prNumber: { not: null },
  OR: [{ hostStatus: { in: NOT_FINISHED } }, { reportedStatus: { in: NOT_FINISHED }, OR: [{ hostStatus: null }, { hostStatus: { not: "merged" } }] }, { hostStatus: null, reportedStatus: null }],
};
const IDEAS_PER_LOAD = 100;

/**
 * The ideas of a company with a pull request in a group that is neither merged nor closed. The filter takes a few more than the
 * rule does, because the source that counts is only known after the load.
 */
export async function findIdeasWithOpenReviews(db: ResearchDb, companyUuid: string): Promise<string[]> {
  const candidates = await db.ideaRepository.findMany({
    where: { companyUuid, branches: { some: openRecord } }, select: { ideaUuid: true }, distinct: ["ideaUuid"], orderBy: { ideaUuid: "asc" },
  });
  const found: string[] = [];
  for (let start = 0; start < candidates.length; start += IDEAS_PER_LOAD) {
    const loaded = await loadGroups(db, companyUuid, candidates.slice(start, start + IDEAS_PER_LOAD).map(({ ideaUuid }) => ideaUuid));
    for (const [ideaUuid, groups] of loaded) if (groups.some(({ group }) => group.pullRequests.some(isUnmerged))) found.push(ideaUuid);
  }
  return found;
}

/** Whether everything on the shared branches is merged; null when no group has a pull request. */
export const pullRequestsMerged = (groups: ReviewGroup[]): boolean | null =>
  groups.some(({ pullRequests }) => pullRequests.length) ? groups.every(({ merged }) => merged) : null;

/** Those of these ideas with a pull request on a shared branch that still has to be merged. The number of queries is fixed. */
export async function ideasAwaitingMerge(db: ResearchDb, companyUuid: string, ideaUuids: string[]): Promise<Set<string>> {
  // Most done ideas were merged long ago, so only those with something else are loaded.
  const candidates = await db.ideaRepository.findMany({
    where: { companyUuid, ideaUuid: { in: ideaUuids }, branches: { some: { OR: [{ hostStatus: null }, { hostStatus: { not: "merged" } }] } } },
    select: { ideaUuid: true }, distinct: ["ideaUuid"],
  });
  const loaded = await loadGroups(db, companyUuid, candidates.map(({ ideaUuid }) => ideaUuid));
  return new Set([...loaded].flatMap(([ideaUuid, groups]) => (pullRequestsMerged(groups.map(({ group }) => group)) === false ? ideaUuid : [])));
}

export interface ReviewScope {
  /** The line that every commit of the task carries. */
  commitLine: string;
  branches: { repository: string; branch: string; branchNameWarning?: string; pullRequestUrl: string | null }[];
}

/** Where a reviewer finds the commits of a task that shares a branch. null when nothing on a shared branch is recorded for the task. */
export async function getReviewScope(db: ResearchDb, companyUuid: string, taskUuid: string): Promise<ReviewScope | null> {
  if (!await db.ideaBranchTask.findFirst({ where: { taskUuid, branch: { companyUuid } }, select: { taskUuid: true } })) return null;
  const task = await db.task.findFirst({ where: { uuid: taskUuid, companyUuid }, select: { uuid: true, projectUuid: true, ideaUuid: true, proposalUuid: true } });
  const ideaUuid = task && (await directIdeasOfTasks(db, companyUuid, [task])).get(task.uuid);
  if (!ideaUuid) return null;
  const idea = await db.idea.findFirst({ where: { uuid: ideaUuid, companyUuid, projectUuid: task.projectUuid }, select: { uuid: true } });
  if (!idea) return null;
  const branches = new Map<string, ReviewScope["branches"][number]>();
  for (const { group, records } of await loadReviewGroups(db, companyUuid, ideaUuid)) {
    const isLive = (record: LoadedRecord) => record.pullRequest.number === null || group.pullRequests.some(({ branchUuid }) => branchUuid === record.uuid);
    for (const repositoryUuid of new Set(records.filter(({ taskUuids }) => taskUuids.includes(taskUuid)).map((record) => record.repositoryUuid))) {
      const live = records.filter((record) => record.repositoryUuid === repositoryUuid && isLive(record));
      const linked = live.filter(({ taskUuids }) => taskUuids.includes(taskUuid));
      // The task's own pull request can be closed and replaced by one that it isn't linked to.
      for (const { uuid, repository, branch, url } of linked.length ? linked : live.slice(-1)) branches.set(uuid, { repository, ...namedBranch(branch), pullRequestUrl: url });
    }
  }
  return branches.size ? { commitLine: `Chorus-Task: ${taskUuid}`, branches: [...branches.values()] } : null;
}

// ===== Recording a final review =====

export const FINAL_REVIEW_KINDS = ["full", "new_commits", "main_update"] as const;
export type FinalReviewKind = (typeof FINAL_REVIEW_KINDS)[number];

export const finalReviewSchema = z.object({
  kind: z.enum(FINAL_REVIEW_KINDS)
    .describe("`full`: the whole diff of every open pull request of the branch. `new_commits`: only what came after the last review. `main_update`: only a merge from main without changes of its own"),
  result: z.enum(["pass", "fail"]).describe("As in the verdict comment. PASS WITH NOTES is a pass. `main_update` is always a pass"),
  commentUuid: z.string().optional().describe("The comment on this Idea with the reviewer's VERDICT line. Leave it out for `main_update`"),
  pullRequests: z.array(z.object({
    branchUuid: z.string().describe("`branchUuid` from `reviewGroups[].pullRequests[]` of chorus_get_idea"),
    headSha: commitIdSchema.describe("Full ID of the newest commit that the review covers"),
  })).min(1).max(100).describe("The reviewed pull requests, all of one branch in `reviewGroups[]`"),
});

export interface FinalReview {
  uuid: string;
  ideaUuid: string;
  branch: string;
  kind: FinalReviewKind;
  result: "pass" | "fail";
  commentUuid: string | null;
  pullRequests: { branchUuid: string; headSha: string }[];
  recordedBy: { type: string; uuid: string };
  createdAt: string;
}

type ReviewedCommit = FinalReview["pullRequests"][number];
const reviewedCommits = (value: unknown): ReviewedCommit[] => (value as ReviewedCommit[]).map(({ branchUuid, headSha }) => ({ branchUuid, headSha }));
const contentKey = (pullRequests: ReviewedCommit[]) => pullRequests.map(({ branchUuid, headSha }) => `${branchUuid} ${headSha}`).sort().join("\n");

type FinalReviewRow = NonNullable<Awaited<ReturnType<ResearchDb["ideaFinalReview"]["findUnique"]>>>;
const reviewView = (row: FinalReviewRow): FinalReview => ({
  uuid: row.uuid, ideaUuid: row.ideaUuid, branch: row.branch, kind: row.kind as FinalReviewKind, result: row.result as FinalReview["result"], commentUuid: row.commentUuid,
  pullRequests: reviewedCommits(row.pullRequests), recordedBy: { type: row.recordedByType, uuid: row.recordedByUuid }, createdAt: row.createdAt.toISOString(),
});

const unprocessable = (message: string) => new ApiError("VALIDATION_ERROR", message, 422);

/** Serialises everything that is decided from the review state of one idea. Lock order: project, idea, the sets of its proposal, this lock, task rows. */
export async function lockReviewState(tx: ResearchDb, ideaUuid: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`review-state:${ideaUuid}`}, 0))`;
}

/** The assigned agent, or any agent of the assigned person. */
async function assertMayRecord(tx: ResearchDb, auth: AuthContext, ideaUuid: string) {
  const { companyUuid } = auth;
  const idea = await tx.idea.findFirst({ where: { uuid: ideaUuid, companyUuid }, select: { assigneeType: true, assigneeUuid: true } });
  if (auth.type === "agent" && idea && await isAssignmentOwnedByActor(auth, idea.assigneeType, idea.assigneeUuid, tx)) return;
  throw new ApiError("FORBIDDEN", "Only the agent that the idea is assigned to, or an agent of the assigned person, can record a final review", 403);
}

/** The pull requests must be of one group, and as many as the kind of review asks for. */
function reviewedGroup(groups: LoadedGroup[], kind: FinalReviewKind, named: ReadonlySet<string>): ReviewGroup {
  // A replacement can be linked to tasks of two groups. The smallest group is the one that the review can cover.
  const group = groups.map((loaded) => loaded.group).sort((a, b) => a.pullRequests.length - b.pullRequests.length)
    .find(({ pullRequests }) => [...named].every((uuid) => pullRequests.some(({ branchUuid }) => branchUuid === uuid)));
  if (!group) throw unprocessable("These pull requests are not all in one entry of `reviewGroups[]` of this idea");
  const unmerged = group.pullRequests.filter(isUnmerged);
  if (kind === "full") {
    const left = unmerged.filter(({ branchUuid }) => !named.has(branchUuid));
    if (left.length) throw unprocessable(`A full review covers every open pull request of branch ${group.branch}. Not named: ${left.map(({ url, branchUuid }) => url ?? branchUuid).join(", ")}`);
  } else if (kind === "new_commits" && !unmerged.some(({ reviewedSha }) => reviewedSha)) {
    throw unprocessable("No open pull request of this branch has a passed review yet, so it needs a full review");
  } else if (kind === "main_update") {
    const unreviewed = group.pullRequests.filter(({ branchUuid, reviewedSha }) => named.has(branchUuid) && !reviewedSha);
    if (unreviewed.length) throw unprocessable(`An update from main needs a passed review before it. Not reviewed: ${unreviewed.map(({ url, branchUuid }) => url ?? branchUuid).join(", ")}`);
  }
  return group;
}

async function assertVerdict(tx: ResearchDb, companyUuid: string, ideaUuid: string, commentUuid: string, result: FinalReview["result"], reviews: FinalReviewRow[], named: ReadonlySet<string>) {
  const comment = await tx.comment.findFirst({
    where: { uuid: commentUuid, companyUuid, targetType: "idea", targetUuid: ideaUuid, authorType: "agent" }, select: { content: true, createdAt: true },
  });
  if (!comment) throw unprocessable("commentUuid is not a comment by an agent on this idea");
  const isOld = reviews.some((review) => review.createdAt >= comment.createdAt && reviewedCommits(review.pullRequests).some(({ branchUuid }) => named.has(branchUuid)));
  if (isOld) throw unprocessable("This comment is older than the last recorded review of a named pull request");
  const verdict = parseVerdict(comment.content);
  if (!verdict || (verdict === "fail") !== (result === "fail")) {
    throw new ApiError("REVIEW_VERDICT_MISMATCH", verdict ? `The comment's verdict does not match the result "${result}"` : "The comment has no VERDICT line", 409);
  }
}

/** Records which commit a final review covered. The only place that changes `reviewedSha`. The same call again returns the stored review. */
export async function recordFinalReview(auth: AuthContext, ideaUuid: string, input: unknown): Promise<FinalReview> {
  const parsed = finalReviewSchema.safeParse(input);
  if (!parsed.success) throw unprocessable(parsed.error.issues.map(({ path, message }) => path.length ? `${path.join(".")}: ${message}` : message).join("; "));
  const { kind, result, commentUuid, pullRequests } = parsed.data;
  const { companyUuid } = auth;
  const named = new Set(pullRequests.map(({ branchUuid }) => branchUuid));
  if (named.size !== pullRequests.length) throw unprocessable("Name each pull request once");
  if (kind === "main_update" && (result !== "pass" || commentUuid)) throw unprocessable("An update from main is always a pass and has no comment");
  if (kind !== "main_update" && !commentUuid) throw unprocessable("Give the comment with the reviewer's verdict in commentUuid");
  const { projectUuid } = await requireEntityAccess(auth, "idea", ideaUuid, "editor");
  const idea = { uuid: ideaUuid, projectUuid };

  const { review, publish } = await prisma.$transaction(async (tx) => {
    await lockIdea(tx, companyUuid, idea);
    await assertMayRecord(tx, auth, ideaUuid);
    await lockReviewState(tx, ideaUuid);

    const isSame = (row: FinalReviewRow) => row.kind === kind && row.result === result && contentKey(reviewedCommits(row.pullRequests)) === contentKey(pullRequests);
    const reviews = await tx.ideaFinalReview.findMany({ where: { companyUuid, ideaUuid }, orderBy: [{ createdAt: "desc" }, { uuid: "desc" }] });
    const stored = reviews.find((row) => commentUuid ? row.commentUuid === commentUuid : isSame(row));
    if (stored && isSame(stored)) return { review: stored, publish: null };
    if (stored) throw new ApiError("REVIEW_COMMENT_USED", "This comment already belongs to another recorded review", 409);

    const { branch, pullRequests: inGroup } = reviewedGroup(await loadReviewGroups(tx, companyUuid, ideaUuid), kind, named);
    if (commentUuid) await assertVerdict(tx, companyUuid, ideaUuid, commentUuid, result, reviews, named);

    const review = await tx.ideaFinalReview.create({ data: {
      companyUuid, ideaUuid, branch, kind, result, commentUuid, pullRequests, recordedByType: auth.type, recordedByUuid: auth.actorUuid,
    } });
    const byUuid = new Map(inGroup.map((pullRequest) => [pullRequest.branchUuid, pullRequest]));
    for (const { branchUuid, headSha } of pullRequests) {
      if (result === "fail") {
        if (kind === "full") await tx.pullRequestReviewState.updateMany({ where: { branchUuid }, data: { reviewedSha: null } });
      } else if (byUuid.get(branchUuid)!.reviewedSha !== headSha) {
        const reviewed = { reviewedSha: headSha, ...(kind !== "main_update" && { reviewedAt: review.createdAt }) };
        await tx.pullRequestReviewState.upsert({ where: { branchUuid }, create: { branchUuid, ...reviewed }, update: reviewed });
      }
    }
    const tasks = await tx.ideaBranchTask.findMany({ where: { branchUuid: { in: [...named] } }, select: withTasks.tasks.select });
    const publish = await noteChange(tx, auth, idea, "final_review_recorded", {
      branch, kind, result, commentUuid: commentUuid ?? null,
      pullRequests: pullRequests.map(({ branchUuid, headSha }) => ({ repo: byUuid.get(branchUuid)!.repository, pullRequest: byUuid.get(branchUuid)!.number, headSha })),
    }, tasks);
    return { review, publish };
  });

  if (publish) {
    publish();
    // The agent that recorded it knows what comes next.
    startReviewRefresh(ideaUuid, { type: auth.type, actorUuid: auth.actorUuid, branch: review.branch });
    // Chorus can be a few minutes behind the host. This read decides whether the reviewed commit is still the newest one.
    startRefresh(companyUuid, [...named]);
  }
  return reviewView(review);
}
