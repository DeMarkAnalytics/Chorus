// What the tools, routes and pages show of an idea's repositories, branches and pull requests.
import { prisma } from "@/lib/prisma";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import type { IdeaBranch, IdeaRepository } from "@/generated/prisma/client";
import { connectedGitHosts } from "@/services/git-hosts/connection.service";
import { getGitHost } from "@/services/git-hosts/registry";
import { getTaskDelivery } from "@/services/task-delivery.service";
import { recordedBranchNameWarning } from "./branch-name";
import { directIdeasOfTasks } from "./direct-idea";
import { hostName } from "./host-name";
import { openRequest } from "./shown-pull-request";
import { isFinished, shownStatus, type ShownStatus } from "./shown-status";

export interface BranchView {
  uuid: string;
  branch: string;
  branchNameWarning?: string;
  branchUrl: string | null;
  pullRequest: {
    number: number;
    url: string | null;
    headSha: string | null;
    additions: number | null;
    deletions: number | null;
    changedFiles: number | null;
    mergedAt: string | null;
    /** Would the Git host allow the merge now; null = not known. */
    canMerge: boolean | null;
    hasConflict: boolean | null;
    changesRequested: boolean | null;
    /** The newest commit that a reviewer approved. */
    approvedSha: string | null;
    /** The newest ones first, without their text. An older request for changes that still counts is the last one. */
    reviews: { author: string | null; state: string; url: string; submittedAt: string; hasComments: boolean }[];
    /** Of the newest commit; null = not read yet. */
    checks: { state: string; failed: { name: string; url: string | null }[] } | null;
    /** Why the checks can't be read now, for example "no_permission". */
    checksError: string | null;
    /** The commit that Chorus found ready to merge. It stays while the Git host doesn't say whether it allows the merge. */
    readySha: string | null;
  } | null;
  status: Omit<ShownStatus, "by"> & { by: { type: string; uuid: string; name: string | null } | null };
  /** Merged or closed. New work on the branch gets a new record. */
  finished: boolean;
  createdAt: string;
}

type PullRequestFactsView = NonNullable<BranchView["pullRequest"]>;
const SHOWN_REVIEWS = 5;

function shownReviews(stored: IdeaBranch["reviews"]): PullRequestFactsView["reviews"] {
  const reviews = (stored ?? []) as PullRequestFactsView["reviews"];
  const request = openRequest(reviews);
  return reviews.filter((review, index) => index < SHOWN_REVIEWS || review === request)
    .map(({ author, state, url, submittedAt, hasComments }) => ({ author: author && hostName(author), state, url, submittedAt, hasComments }));
}

export interface RepositoryRef {
  uuid: string;
  hostId: string;
  repo: string;
  url: string;
}

export interface TaskBranchView extends BranchView {
  repository: RepositoryRef;
}

export interface IdeaRepositoryView extends RepositoryRef {
  /** Oldest first. */
  branches: (BranchView & { tasks: { uuid: string; title: string; status: string }[] })[];
}

const repositoryRef = ({ uuid, hostId, repo, url }: IdeaRepository): RepositoryRef => ({ uuid, hostId, repo, url });

export async function branchViews(companyUuid: string, rows: (IdeaBranch & { repository: IdeaRepository })[]): Promise<TaskBranchView[]> {
  if (!rows.length) return [];
  const [connected, ready] = await Promise.all([
    connectedGitHosts(companyUuid),
    prisma.pullRequestWatch.findMany({ where: { branchUuid: { in: rows.map(({ uuid }) => uuid) }, readySha: { not: null } }, select: { branchUuid: true, readySha: true } }),
  ]);
  const shown = rows.map((row) => shownStatus(row, { connected: connected.has(row.repository.hostId) }));
  const actors = await batchResolveActorIdentities(companyUuid, shown.flatMap(({ by }) => by ?? []));
  return rows.map((row, index) => {
    const { by, ...status } = shown[index];
    const branchNameWarning = recordedBranchNameWarning(row.branch);
    return {
      uuid: row.uuid,
      branch: row.branch,
      ...(branchNameWarning && { branchNameWarning }),
      branchUrl: getGitHost(row.repository.hostId)?.branchUrl(row.repository.repo, row.branch) ?? null,
      pullRequest: row.prNumber === null ? null : {
        number: row.prNumber, url: row.prUrl, headSha: row.headSha, additions: row.additions, deletions: row.deletions,
        changedFiles: row.changedFiles, mergedAt: row.mergedAt?.toISOString() ?? null, canMerge: row.canMerge,
        hasConflict: row.hasConflict, changesRequested: row.changesRequested, approvedSha: row.approvedSha,
        reviews: shownReviews(row.reviews),
        checks: row.checksState !== null && row.checksSha === row.headSha
          ? { state: row.checksState, failed: ((row.checksFailed ?? []) as { name: string; url: string | null }[]).map(({ name, url }) => ({ name: hostName(name), url })) } : null,
        checksError: row.checksError, readySha: ready.find(({ branchUuid }) => branchUuid === row.uuid)?.readySha ?? null,
      },
      status: { ...status, by: by && { ...by, name: actors.get(`${by.type}:${by.uuid}`)?.name ?? null } },
      finished: isFinished(status),
      createdAt: row.createdAt.toISOString(),
      repository: repositoryRef(row.repository),
    };
  });
}

/** Every repository and record of an idea. The caller has checked access to the idea. */
export async function listIdeaBranches(companyUuid: string, ideaUuid: string): Promise<IdeaRepositoryView[]> {
  const repositories = await prisma.ideaRepository.findMany({
    where: { companyUuid, ideaUuid },
    orderBy: [{ createdAt: "asc" }, { uuid: "asc" }],
    include: {
      idea: { select: { projectUuid: true } },
      branches: {
        orderBy: [{ createdAt: "asc" }, { uuid: "asc" }],
        include: { tasks: { include: { task: { select: {
          uuid: true, title: true, status: true, projectUuid: true, ideaUuid: true, proposalUuid: true, createdAt: true,
        } } } } },
      },
    },
  });
  const rows = repositories.flatMap(({ branches, ...repository }) => branches.map((branch) => ({ ...branch, repository })));
  const tasks = rows.flatMap((row) => row.tasks.map(({ task }) => task));
  const [views, ideaOf] = await Promise.all([branchViews(companyUuid, rows), directIdeasOfTasks(prisma, companyUuid, tasks)]);

  const branches = rows.map((row, index) => {
    const { repository, ...view } = views[index];
    return {
      repositoryUuid: repository.uuid,
      view: {
        ...view,
        // A task that now belongs to another idea or project stays hidden here.
        tasks: row.tasks.map(({ task }) => task)
          .filter((task) => task.projectUuid === row.repository.idea.projectUuid && ideaOf.get(task.uuid) === ideaUuid)
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .map(({ uuid, title, status }) => ({ uuid, title, status })),
      },
    };
  });
  return repositories.map((repository) => ({
    ...repositoryRef(repository),
    branches: branches.filter(({ repositoryUuid }) => repositoryUuid === repository.uuid).map(({ view }) => view),
  }));
}

/** The records of a task, oldest first: only those of its current idea, in its own project. The caller has checked access to the task. */
export async function listTaskBranches(companyUuid: string, taskUuid: string): Promise<TaskBranchView[]> {
  return (await taskRecords(companyUuid, taskUuid)).branches;
}

type TaskRecords = { task: { projectUuid: string; isDesign: boolean; status: string } | null; ideaUuid: string | null; branches: TaskBranchView[] };

async function taskRecords(companyUuid: string, taskUuid: string): Promise<TaskRecords> {
  const task = await prisma.task.findFirst({
    where: { uuid: taskUuid, companyUuid }, select: { uuid: true, projectUuid: true, ideaUuid: true, proposalUuid: true, isDesign: true, status: true },
  });
  const ideaUuid = task && (await directIdeasOfTasks(prisma, companyUuid, [task])).get(task.uuid);
  if (!ideaUuid) return { task, ideaUuid: null, branches: [] };
  const branches = await branchViews(companyUuid, await prisma.ideaBranch.findMany({
    where: { companyUuid, tasks: { some: { taskUuid } }, repository: { ideaUuid, idea: { projectUuid: task.projectUuid } } },
    orderBy: [{ createdAt: "asc" }, { uuid: "asc" }],
    include: { repository: true },
  }));
  return { task, ideaUuid, branches };
}

/**
 * The idea's branch, while the task's work goes there. The delivery service decides it, so this page and `delivery` in chorus_get_task agree.
 * Null when the work gets a pull request of its own: the idea has no feature branch or is in another project, or the idea's pull request
 * is merged in every one of its repositories. One merged repository is not enough: the work in the others still goes to the branch.
 */
async function branchOfNextWork(companyUuid: string, taskUuid: string): Promise<string | null> {
  const delivery = await getTaskDelivery(companyUuid, taskUuid);
  if (delivery.mode !== "idea_branch") return null;
  const everyRepositoryMerged = delivery.repositories.length > 0 && delivery.repositories.every(({ target }) => target === "own_pr");
  return everyRepositoryMerged ? null : delivery.branch;
}

export interface TaskRepositories {
  /** The idea the records belong to; null without a record, because the idea can be in a project the caller can't see. */
  ideaUuid: string | null;
  /** Without a record: the branch of the idea that the work will go to. */
  ideaBranch: string | null;
  repositories: (RepositoryRef & { branches: BranchView[] })[];
}

/** The records of a task by repository, for its page. The caller has checked access to the task. */
export async function listTaskRepositories(companyUuid: string, taskUuid: string): Promise<TaskRepositories> {
  const { task, ideaUuid, branches } = await taskRecords(companyUuid, taskUuid);
  if (!branches.length) {
    // A design task is planning work, so it has no branch. A finished task has no more work to put on one.
    const hasBranch = task && ideaUuid && !task.isDesign && task.status !== "done" && task.status !== "closed";
    return { ideaUuid: null, ideaBranch: hasBranch ? await branchOfNextWork(companyUuid, taskUuid) : null, repositories: [] };
  }
  const repositories = new Map<string, TaskRepositories["repositories"][number]>();
  for (const { repository, ...branch } of branches) {
    const entry = repositories.get(repository.uuid) ?? { ...repository, branches: [] };
    entry.branches.push(branch);
    repositories.set(repository.uuid, entry);
  }
  return { ideaUuid, ideaBranch: null, repositories: [...repositories.values()] };
}
