// Records which repositories, branches and pull requests the work of an idea goes to.
import { z } from "zod";
import { ApiError } from "@/lib/api-handler";
import { eventBus } from "@/lib/event-bus";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { createActivityInTx } from "@/services/activity.service";
import { connectedGitHosts } from "@/services/git-hosts/connection.service";
import { PULL_REQUEST_STATUSES, type GitHostProvider } from "@/services/git-hosts/provider";
import { getGitHost, listGitHosts } from "@/services/git-hosts/registry";
import { lockIdeasToFix } from "@/services/idea-feature-branch.service";
import { ProjectNotFoundError, requireEntityAccess } from "@/services/project-access.service";
import { lockResearchProject } from "@/services/research-eligibility.service";
import type { AuthContext } from "@/types/auth";
import { isValidBranchName } from "./branch-name";
import { isFinished, shownStatus } from "./shown-status";
import { branchViews, directIdeasOfTasks, type TaskBranchView } from "./view.service";

const branchName = z.string().refine(isValidBranchName, "This is not a valid git branch name");
const status = z.enum(PULL_REQUEST_STATUSES);

export const recordBranchSchema = z.object({
  repository: z.string().describe("Repository, as Owner/Name or as its link"),
  branch: branchName.describe("Branch name"),
  pullRequestUrl: z.string().optional().describe("Link to the pull request, once it exists. Needs `status`"),
  status: status.optional().describe("Status of the pull request. Without `pullRequestUrl` it updates the newest pull request of this branch"),
});
export type RecordBranchInput = z.infer<typeof recordBranchSchema>;

const updateRecordSchema = z.object({
  branch: branchName.optional(),
  /** null removes the pull request from the record. */
  pullRequestUrl: z.string().nullish(),
  status: status.optional(),
});

const unprocessable = (message: string) => new ApiError("VALIDATION_ERROR", message, 422);
const conflict = (message: string) => new ApiError("CONFLICT", message, 409);
const recordNotFound = () => new ApiError("NOT_FOUND", "Branch record not found", 404);
// Names neither the idea nor its new project: the caller may have no access to it.
const changedMeanwhile = () => conflict("The idea or task changed at the same moment. Read it again, then try again.");

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const [{ path, message }] = result.error.issues;
  throw unprocessable(path.length ? `${path.join(".")}: ${message}` : message);
}

function parseRepository(input: string) {
  for (const host of listGitHosts()) {
    const found = host.parseRepository(input);
    if (found) return { host, ...found, repoKey: found.repo.toLowerCase() };
  }
  throw unprocessable(`Unknown repository. Give it as Owner/Name, or as a link on ${listGitHosts().map((host) => host.displayName).join(" or ")}.`);
}

function parsePullRequest(host: GitHostProvider | undefined, repoKey: string, url: string) {
  const found = host?.parsePullRequestUrl(url);
  if (!found) throw unprocessable(`pullRequestUrl is not a link to a pull request${host ? ` on ${host.displayName}` : ""}`);
  if (found.repo.toLowerCase() !== repoKey) throw unprocessable("This pull request belongs to another repository");
  return { prNumber: found.number, prUrl: found.url };
}

const STATUS_NEEDED = `Give the status of the pull request too: ${PULL_REQUEST_STATUSES.join(", ")}`;

type Idea = { uuid: string; projectUuid: string };
export type RecordTarget = { taskUuid?: string; ideaUuid?: string };

/** The idea to record for. Requires Editor; an idea or task the caller can't see reads like a missing one. */
async function targetIdea(auth: AuthContext, { taskUuid, ideaUuid }: RecordTarget): Promise<Idea> {
  if (!taskUuid === !ideaUuid) throw unprocessable("Give either taskUuid or ideaUuid");
  if (ideaUuid) return editableIdea(auth, ideaUuid);
  const { companyUuid } = auth;
  await requireEntityAccess(auth, "task", taskUuid!, "editor");
  const task = await prisma.task.findFirst({
    where: { uuid: taskUuid, companyUuid }, select: { uuid: true, projectUuid: true, ideaUuid: true, proposalUuid: true },
  });
  if (!task) throw new ProjectNotFoundError("task");
  const uuid = (await directIdeasOfTasks(prisma, companyUuid, [task])).get(task.uuid);
  const idea = uuid && await prisma.idea.findFirst({ where: { uuid, companyUuid, projectUuid: task.projectUuid }, select: { uuid: true, projectUuid: true } });
  // One message for no idea and for an idea in another project, so it doesn't reveal the second.
  if (!idea) throw unprocessable("This task has no idea in its project, so it can't have a branch record");
  return idea;
}

async function editableIdea(auth: AuthContext, ideaUuid: string): Promise<Idea> {
  const { projectUuid } = await requireEntityAccess(auth, "idea", ideaUuid, "editor");
  return { uuid: ideaUuid, projectUuid };
}

/** Lock order on every path: project, idea, task. Deleting a project locks only the project, so that lock is always taken. */
async function lockIdea(tx: ExtendedTransactionClient, companyUuid: string, idea: Idea) {
  await lockResearchProject(tx, companyUuid, idea.projectUuid);
  const locked = await lockIdeasToFix(tx, { companyUuid, projectUuid: idea.projectUuid }, [idea.uuid], idea.uuid);
  if (locked.length) return;
  throw await tx.idea.findFirst({ where: { uuid: idea.uuid, companyUuid }, select: { uuid: true } }) ? changedMeanwhile() : new ProjectNotFoundError("idea");
}

async function lockTask(tx: ExtendedTransactionClient, companyUuid: string, taskUuid: string, idea: Idea) {
  const [task] = await tx.$queryRaw<{ uuid: string; projectUuid: string; ideaUuid: string | null; proposalUuid: string | null }[]>`
    SELECT "uuid", "projectUuid", "ideaUuid", "proposalUuid" FROM "Task" WHERE "uuid" = ${taskUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
  if (!task) throw new ProjectNotFoundError("task");
  const ideaUuid = (await directIdeasOfTasks(tx, companyUuid, [task])).get(task.uuid);
  if (task.projectUuid !== idea.projectUuid || ideaUuid !== idea.uuid) throw changedMeanwhile();
}

const withTasks = { tasks: { select: { taskUuid: true, task: { select: { projectUuid: true } } } } } as const;
type LinkedTasks = { tasks: { taskUuid: string; task: { projectUuid: string } }[] };

const reportOf = (auth: AuthContext, status: string) => ({
  reportedStatus: status, reportedByType: auth.type, reportedByUuid: auth.actorUuid, reportedAt: new Date(),
});

type RecordAction = "branch_recorded" | "branch_record_changed" | "branch_record_removed" | "repository_removed";

/** Writes the activity with the change. Call the result after the commit: it updates the open pages of the idea and its tasks. */
async function noteChange(
  tx: ExtendedTransactionClient,
  auth: AuthContext,
  idea: Idea,
  action: RecordAction,
  value: Record<string, unknown>,
  tasks: LinkedTasks["tasks"] = [],
  taskUuid?: string,
): Promise<() => void> {
  const scope = { companyUuid: auth.companyUuid, projectUuid: idea.projectUuid };
  const { publish } = await createActivityInTx(tx, {
    ...scope, targetType: "idea", targetUuid: idea.uuid, actorType: auth.type, actorUuid: auth.actorUuid, action, value,
  });
  const taskUuids = new Set(tasks.filter(({ task }) => task.projectUuid === idea.projectUuid).map((link) => link.taskUuid));
  if (taskUuid) taskUuids.add(taskUuid);
  return () => {
    publish();
    eventBus.emitChange({ ...scope, entityType: "idea", entityUuid: idea.uuid, action: "updated" });
    for (const entityUuid of taskUuids) eventBus.emitChange({ ...scope, entityType: "task", entityUuid, action: "updated" });
  };
}

/** Records a branch, and its pull request once there is one, for a task or an idea. Recording the same one again updates it. */
export async function recordBranch(auth: AuthContext, target: RecordTarget, input: unknown): Promise<TaskBranchView> {
  const { repository: repositoryInput, branch, pullRequestUrl, status } = parse(recordBranchSchema, input);
  const { companyUuid } = auth;
  const { taskUuid } = target;
  const idea = await targetIdea(auth, target);
  const { host, repo, repoKey, url } = parseRepository(repositoryInput);
  const pullRequest = pullRequestUrl === undefined ? null : parsePullRequest(host, repoKey, pullRequestUrl);
  if (pullRequest && !status) throw unprocessable(STATUS_NEEDED);

  const { row, publish } = await prisma.$transaction(async (tx) => {
    await lockIdea(tx, companyUuid, idea);
    if (taskUuid) await lockTask(tx, companyUuid, taskUuid, idea);

    const key = { ideaUuid: idea.uuid, hostId: host.id, repoKey };
    const repository = await tx.ideaRepository.findUnique({ where: { ideaUuid_hostId_repoKey: key } })
      ?? await tx.ideaRepository.create({ data: { companyUuid, ...key, repo, url, addedByType: auth.type, addedByUuid: auth.actorUuid } });
    const rows = await tx.ideaBranch.findMany({
      where: { repositoryUuid: repository.uuid }, orderBy: [{ createdAt: "desc" }, { uuid: "desc" }], include: withTasks,
    });
    const sameBranch = rows.filter((row) => row.branch === branch);
    const isLinked = (row: LinkedTasks) => row.tasks.some((link) => link.taskUuid === taskUuid);
    const report = status && reportOf(auth, status);

    let existing: (typeof rows)[number] | undefined;
    let change: Prisma.IdeaBranchUncheckedUpdateInput | undefined;
    if (pullRequest) {
      existing = rows.find((row) => row.prNumber === pullRequest.prNumber) ?? sameBranch.find((row) => row.prNumber === null);
      // The host's own branch name wins over a reported one.
      change = { ...pullRequest, ...report, ...(!existing?.hostReadAt && { branch }) };
    } else if (report) {
      existing = sameBranch[0];
      if (!existing || existing.prNumber === null) {
        throw unprocessable("The newest record of this branch has no pull request yet. Give its link in pullRequestUrl together with the status.");
      }
      change = report;
    } else {
      const connected = (await connectedGitHosts(companyUuid, tx)).has(host.id);
      const current = sameBranch.filter((row) => !isFinished(shownStatus(row, { connected })));
      existing = current.find(isLinked) ?? sameBranch.find(isLinked) ?? current[0];
    }

    const links = Boolean(taskUuid && !(existing && isLinked(existing)));
    // Later than every other record, also when the clocks of two servers differ: "newest" decides where a status goes.
    const createdAt = new Date(Math.max(Date.now(), ...rows.map((row) => row.createdAt.getTime() + 1)));
    const row = !existing
      ? await tx.ideaBranch.create({ data: { companyUuid, repositoryUuid: repository.uuid, branch, createdAt, ...pullRequest, ...report }, include: { repository: true } })
      : await tx.ideaBranch.update({ where: { uuid: existing.uuid }, data: change ?? {}, include: { repository: true } });
    if (links) await tx.ideaBranchTask.create({ data: { branchUuid: row.uuid, taskUuid: taskUuid! } });
    const publish = existing && !change && !links ? null : await noteChange(tx, auth, idea, "branch_recorded", {
      repo: row.repository.repo, branch: row.branch, pullRequest: row.prNumber, status: status ?? null, taskUuid: taskUuid ?? null,
    }, existing?.tasks, taskUuid);
    return { row, publish };
  });

  publish?.();
  return (await branchViews(companyUuid, [row]))[0];
}

// Everything known about a pull request. Correcting the pull request of a record forgets it.
const NO_FACTS = {
  reportedStatus: null, reportedByType: null, reportedByUuid: null, reportedAt: null,
  hostStatus: null, hostReadAt: null, hostCheckedAt: null, hostError: null,
  headSha: null, additions: null, deletions: null, changedFiles: null, mergedAt: null, canMerge: null,
};

/** Corrects the branch, pull request or status of a record. */
export async function updateBranchRecord(auth: AuthContext, ideaUuid: string, branchUuid: string, input: unknown): Promise<TaskBranchView> {
  const { branch, pullRequestUrl, status } = parse(updateRecordSchema, input);
  if (branch === undefined && pullRequestUrl === undefined && status === undefined) throw unprocessable("Give branch, pullRequestUrl or status");
  const { companyUuid } = auth;
  const idea = await editableIdea(auth, ideaUuid);

  const { row, publish } = await prisma.$transaction(async (tx) => {
    await lockIdea(tx, companyUuid, idea);
    const stored = await tx.ideaBranch.findFirst({
      where: { uuid: branchUuid, companyUuid, repository: { ideaUuid } }, include: { repository: true, ...withTasks },
    });
    if (!stored) throw recordNotFound();
    const { repository } = stored;
    const pullRequest = pullRequestUrl === undefined ? { prNumber: stored.prNumber, prUrl: stored.prUrl }
      : pullRequestUrl === null ? { prNumber: null, prUrl: null }
        : parsePullRequest(getGitHost(repository.hostId), repository.repoKey, pullRequestUrl);
    const { prNumber } = pullRequest;
    const isOther = prNumber !== stored.prNumber;
    if (isOther && prNumber !== null && !status) throw unprocessable(STATUS_NEEDED);
    if (status && prNumber === null) throw unprocessable("A status needs a pull request. Give its link in pullRequestUrl.");

    const name = branch ?? stored.branch;
    const taken = await tx.ideaBranch.findFirst({
      where: { repositoryUuid: repository.uuid, uuid: { not: branchUuid }, prNumber, ...(prNumber === null && { branch: name }) }, select: { uuid: true },
    });
    if (taken) throw conflict(`This ${prNumber === null ? "branch" : "pull request"} already has a record`);

    const row = await tx.ideaBranch.update({
      where: { uuid: branchUuid },
      data: { branch: name, ...pullRequest, ...(isOther && NO_FACTS), ...(status && reportOf(auth, status)) },
      include: { repository: true },
    });
    const publish = await noteChange(tx, auth, idea, "branch_record_changed", {
      repo: repository.repo, branch: row.branch, pullRequest: row.prNumber, status: status ?? null,
    }, stored.tasks);
    return { row, publish };
  });

  publish();
  return (await branchViews(companyUuid, [row]))[0];
}

/** Removes a wrong record. Its repository stays. */
export async function removeBranchRecord(auth: AuthContext, ideaUuid: string, branchUuid: string): Promise<void> {
  const { companyUuid } = auth;
  const idea = await editableIdea(auth, ideaUuid);
  const publish = await prisma.$transaction(async (tx) => {
    await lockIdea(tx, companyUuid, idea);
    const stored = await tx.ideaBranch.findFirst({
      where: { uuid: branchUuid, companyUuid, repository: { ideaUuid } }, include: { repository: true, ...withTasks },
    });
    if (!stored) throw recordNotFound();
    await tx.ideaBranch.delete({ where: { uuid: branchUuid } });
    return noteChange(tx, auth, idea, "branch_record_removed", {
      repo: stored.repository.repo, branch: stored.branch, pullRequest: stored.prNumber,
    }, stored.tasks);
  });
  publish();
}

/** Removes a repository that has no records. */
export async function removeIdeaRepository(auth: AuthContext, ideaUuid: string, repositoryUuid: string): Promise<void> {
  const { companyUuid } = auth;
  const idea = await editableIdea(auth, ideaUuid);
  const publish = await prisma.$transaction(async (tx) => {
    await lockIdea(tx, companyUuid, idea);
    const stored = await tx.ideaRepository.findFirst({
      where: { uuid: repositoryUuid, companyUuid, ideaUuid }, include: { _count: { select: { branches: true } } },
    });
    if (!stored) throw new ApiError("NOT_FOUND", "Repository not found", 404);
    if (stored._count.branches > 0) throw conflict("This repository still has branch records. Remove those first.");
    await tx.ideaRepository.delete({ where: { uuid: repositoryUuid } });
    return noteChange(tx, auth, idea, "repository_removed", { repo: stored.repo });
  });
  publish();
}
