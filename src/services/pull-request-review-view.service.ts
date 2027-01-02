// How the pages show the review state of shared pull requests: where each record goes, and what is said under it.
import { prisma } from "@/lib/prisma";
import type { IdeaRepositoryView } from "@/services/idea-branches/view.service";
import {
  isUnmerged, LARGE_PULL_REQUEST_FILES, LARGE_PULL_REQUEST_LINES, loadReviewGroups, type LoadedGroup, type ReviewedPullRequest, type ReviewGroup,
} from "@/services/pull-request-review.service";

/** The state of one pull request, and where it comes from. */
export type PullRequestStateView = Pick<ReviewedPullRequest, "branchUuid" | "state" | "source" | "at" | "by">;

export interface PullRequestReviewView extends PullRequestStateView, Pick<ReviewedPullRequest, "reviewedSha" | "reviewedAt" | "reviewedBy" | "size"> {
  /** What is true for every pull request of its branch. */
  group: Pick<ReviewGroup, "tasks" | "canLeaveDraft" | "missing" | "missingPullRequests">;
}

/** A block of "Branches and PRs". */
export interface ReviewSection {
  /** The heading; null for the work of an idea without sets, and for `other`. */
  taskSet: { position: number; title: string } | null;
  /** Records on no shared branch, of tasks without a set. */
  other: boolean;
  repositories: { uuid: string; branchUuids: string[] }[];
}

export interface IdeaReviewView {
  sections: ReviewSection[];
  pullRequests: PullRequestReviewView[];
  /** A review is missing, and without an assignee nobody can record it. */
  needsAssignee: boolean;
  sizeLimits: { lines: number; files: number };
}

/** A replacement can be linked to tasks of two groups. It is shown in the one that still misses something. */
const groupOf = (groups: LoadedGroup[], branchUuid: string): LoadedGroup | undefined => {
  const found = groups.filter(({ records }) => records.some(({ uuid }) => uuid === branchUuid));
  return found.find(({ group }) => group.missing.length) ?? found[0];
};

const reviewOf = (groups: LoadedGroup[], branchUuid: string) => {
  const group = groupOf(groups, branchUuid)?.group;
  const pullRequest = group?.pullRequests.find((candidate) => candidate.branchUuid === branchUuid);
  return group && pullRequest ? { group, pullRequest } : null;
};

const stateView = ({ branchUuid, state, source, at, by }: ReviewedPullRequest): PullRequestStateView => ({ branchUuid, state, source, at, by });

/** The review state for an idea's page. null: the idea has no shared branch with a record, so its page needs nothing of this. The caller has checked access. */
export async function viewIdeaReview(companyUuid: string, ideaUuid: string, repositories: IdeaRepositoryView[]): Promise<IdeaReviewView | null> {
  const groups = await loadReviewGroups(prisma, companyUuid, ideaUuid);
  if (!groups.length) return null;
  const idea = await prisma.idea.findFirst({ where: { uuid: ideaUuid, companyUuid }, select: { projectUuid: true, assigneeUuid: true } });
  const records = repositories.flatMap(({ branches }) => branches);
  const outside = records.filter(({ uuid }) => !groupOf(groups, uuid));
  const tasks = outside.length ? await prisma.task.findMany({
    where: { companyUuid, uuid: { in: outside.flatMap((record) => record.tasks.map(({ uuid }) => uuid)) }, taskSetUuid: { not: null } },
    select: { uuid: true, taskSetUuid: true },
  }) : [];
  const sets = tasks.length ? await prisma.taskSet.findMany({
    where: { companyUuid, status: "active", uuid: { in: tasks.map(({ taskSetUuid }) => taskSetUuid!) }, proposal: { projectUuid: idea?.projectUuid } },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { uuid: true, position: true, title: true },
  }) : [];
  const setOf = (record: (typeof records)[number]) =>
    sets.find(({ uuid }) => tasks.some((task) => task.taskSetUuid === uuid && record.tasks.some((own) => own.uuid === task.uuid)));

  // Position 0: no heading. It also takes the repositories without a record, which belong to no set.
  const sections = new Map<number, ReviewSection["taskSet"]>();
  for (const { group } of groups) sections.set(group.taskSet?.position ?? 0, group.taskSet);
  for (const { position, title } of outside.flatMap((record) => setOf(record) ?? [])) if (!sections.has(position)) sections.set(position, { position, title });
  if (repositories.some(({ branches }) => !branches.length)) sections.set(0, null);
  const OTHER = Infinity;
  const positionOf = (record: (typeof records)[number]) => {
    const group = groupOf(groups, record.uuid)?.group;
    return group ? group.taskSet?.position ?? 0 : setOf(record)?.position ?? OTHER;
  };
  const repositoriesAt = (position: number) => repositories.flatMap(({ uuid, branches }) => {
    const branchUuids = branches.filter((record) => positionOf(record) === position).map((record) => record.uuid);
    return branchUuids.length || (position === 0 && !branches.length) ? [{ uuid, branchUuids }] : [];
  });
  return {
    sections: [
      ...[...sections].sort(([a], [b]) => a - b).map(([position, taskSet]) => ({ taskSet, other: false, repositories: repositoriesAt(position) })),
      { taskSet: null, other: true, repositories: repositoriesAt(OTHER) },
    ].filter((section) => section.repositories.length),
    pullRequests: records.flatMap(({ uuid }) => {
      const found = reviewOf(groups, uuid);
      if (!found) return [];
      const { reviewedSha, reviewedAt, reviewedBy, size } = found.pullRequest;
      const { tasks: counted, canLeaveDraft, missing, missingPullRequests } = found.group;
      return [{ ...stateView(found.pullRequest), reviewedSha, reviewedAt, reviewedBy, size, group: { tasks: counted, canLeaveDraft, missing, missingPullRequests } }];
    }),
    needsAssignee: !idea?.assigneeUuid && groups.some(({ group: { pullRequests, missing } }) =>
      pullRequests.some(isUnmerged) && (missing.includes("final_review") || missing.includes("new_commits"))),
    sizeLimits: { lines: LARGE_PULL_REQUEST_LINES, files: LARGE_PULL_REQUEST_FILES },
  };
}

/** The states of a task's own pull requests on shared branches. null: the idea has no shared branch with a record. The caller has checked access. */
export async function viewTaskReview(companyUuid: string, ideaUuid: string, branchUuids: string[]): Promise<{ pullRequests: PullRequestStateView[] } | null> {
  const groups = await loadReviewGroups(prisma, companyUuid, ideaUuid);
  if (!groups.length) return null;
  return {
    pullRequests: branchUuids.flatMap((uuid) => {
      const found = reviewOf(groups, uuid)?.pullRequest;
      return found ? [stateView(found)] : [];
    }),
  };
}
