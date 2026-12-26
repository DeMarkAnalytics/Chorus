// What the tools, routes and pages show of an idea's repositories, branches and pull requests.
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import type { IdeaBranch, IdeaRepository } from "@/generated/prisma/client";
import { connectedGitHosts } from "@/services/git-hosts/connection.service";
import { getGitHost } from "@/services/git-hosts/registry";
import { getIdeaFeatureBranch } from "@/services/idea-feature-branch.service";
import { directIdeaUuidOfProposal } from "@/services/lineage.service";
import { featureBranchNameFields, featureBranchNameOf } from "./feature-branch-name";
import { isFinished, shownStatus, type ShownStatus } from "./shown-status";

export interface BranchView {
  uuid: string;
  branch: string;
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
  } | null;
  status: Omit<ShownStatus, "by"> & { by: { type: string; uuid: string; name: string | null } | null };
  /** Merged or closed. New work on the branch gets a new record. */
  finished: boolean;
  createdAt: string;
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

type TaskLink = { uuid: string; ideaUuid: string | null; proposalUuid: string | null };

/** The direct idea of each task, by the rule of `resolveDirectIdeaUuid`. The idea may be gone or in another project: callers check that. */
export async function directIdeasOfTasks(
  db: Pick<ExtendedTransactionClient, "proposal">,
  companyUuid: string,
  tasks: TaskLink[],
): Promise<Map<string, string | null>> {
  const proposalUuids = [...new Set(tasks.flatMap((task) => (!task.ideaUuid && task.proposalUuid) || []))];
  const proposals = proposalUuids.length
    ? await db.proposal.findMany({ where: { companyUuid, uuid: { in: proposalUuids } }, select: { uuid: true, inputType: true, inputUuids: true } })
    : [];
  const ideaOf = new Map(proposals.map((proposal) => [proposal.uuid, directIdeaUuidOfProposal(proposal)]));
  return new Map(tasks.map((task) => [task.uuid, task.ideaUuid ?? ideaOf.get(task.proposalUuid ?? "") ?? null]));
}

export async function branchViews(companyUuid: string, rows: (IdeaBranch & { repository: IdeaRepository })[]): Promise<TaskBranchView[]> {
  if (!rows.length) return [];
  const connected = await connectedGitHosts(companyUuid);
  const shown = rows.map((row) => shownStatus(row, { connected: connected.has(row.repository.hostId) }));
  const actors = await batchResolveActorIdentities(companyUuid, shown.flatMap(({ by }) => by ?? []));
  return rows.map((row, index) => {
    const { by, ...status } = shown[index];
    return {
      uuid: row.uuid,
      branch: row.branch,
      branchUrl: getGitHost(row.repository.hostId)?.branchUrl(row.repository.repo, row.branch) ?? null,
      pullRequest: row.prNumber === null ? null : {
        number: row.prNumber, url: row.prUrl, headSha: row.headSha, additions: row.additions, deletions: row.deletions,
        changedFiles: row.changedFiles, mergedAt: row.mergedAt?.toISOString() ?? null, canMerge: row.canMerge,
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

/** The idea's branch, where its next work goes. Null without one, in another project, and once every pull request is merged. */
async function branchOfNextWork(companyUuid: string, projectUuid: string, ideaUuid: string): Promise<string | null> {
  const idea = await prisma.idea.findFirst({
    where: { uuid: ideaUuid, companyUuid, projectUuid }, select: { uuid: true, title: true, ...featureBranchNameFields },
  });
  const branch = idea && featureBranchNameOf(idea, await getIdeaFeatureBranch(companyUuid, ideaUuid));
  if (!branch) return null;
  const pullRequests = await branchViews(companyUuid, await prisma.ideaBranch.findMany({
    where: { companyUuid, prNumber: { not: null }, repository: { ideaUuid } }, include: { repository: true },
  }));
  return pullRequests.length && pullRequests.every(({ status }) => status.status === "merged") ? null : branch.name;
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
    return { ideaUuid: null, ideaBranch: hasBranch ? await branchOfNextWork(companyUuid, task.projectUuid, ideaUuid) : null, repositories: [] };
  }
  const repositories = new Map<string, TaskRepositories["repositories"][number]>();
  for (const { repository, ...branch } of branches) {
    const entry = repositories.get(repository.uuid) ?? { ...repository, branches: [] };
    entry.branches.push(branch);
    repositories.set(repository.uuid, entry);
  }
  return { ideaUuid, ideaBranch: null, repositories: [...repositories.values()] };
}
