// Records which repositories, branches and pull requests the work of an idea goes to.
import { z } from "zod";
import { ApiError } from "@/lib/api-handler";
import logger from "@/lib/logger";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { connectedGitHosts, noteWatchStart } from "@/services/git-hosts/connection.service";
import { PULL_REQUEST_STATUSES, type GitHostProvider } from "@/services/git-hosts/provider";
import { getGitHost } from "@/services/git-hosts/registry";
import { ProjectNotFoundError, requireEntityAccess } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";
import { isValidBranchName } from "./branch-name";
import { commitIdSchema } from "./commit-id";
import { changedMeanwhile, conflict, lockIdea, noteChange, pageUpdate, withTasks, type Idea, type LinkedTasks } from "./change";
import { directIdeasOfTasks } from "./direct-idea";
import { fixFeatureBranchName } from "./feature-branch-name";
import { refreshBranches, startRefresh } from "./refresh";
import { parseRepository, type RepositoryRefusal } from "./repositories";
import { isFinished, shownStatus } from "./shown-status";
import { lockReviewState } from "@/services/pull-request-review.service";
import { startReviewRefresh } from "@/services/pull-request-review-notice.service";
import { assertRecordNotInUse } from "@/services/task-set.service";
import { startIdeaSetRefresh } from "@/services/task-set-notice.service";
import { branchViews, type TaskBranchView } from "./view.service";

const log = logger.child({ module: "branch-record" });

/** What a database integer holds. */
const MAX_COUNT = 2_147_483_647;
const branchName = z.string().refine(isValidBranchName, "This is not a valid git branch name");
const status = z.enum(PULL_REQUEST_STATUSES);

export const recordBranchSchema = z.object({
  repository: z.string().describe("Repository, as Owner/Name or as its link"),
  branch: branchName.describe("Branch name"),
  pullRequestUrl: z.string().optional().describe("Link to the pull request, once it exists. Needs `status`"),
  status: status.optional().describe("Status of the pull request. Without `pullRequestUrl` it updates the newest pull request of this branch"),
  headSha: commitIdSchema.optional().describe("Full ID of the newest commit of the pull request. This and the next three need `status`: each report replaces all four, and one that you leave out counts as not known"),
  canMerge: z.boolean().optional().describe("Whether the Git host would allow the merge now. Leave it out when the host has not worked it out yet"),
  changedLines: z.number().int().min(0).max(MAX_COUNT).optional().describe("Added plus deleted lines of the pull request"),
  changedFiles: z.number().int().min(0).max(MAX_COUNT).optional().describe("Number of changed files of the pull request"),
});
export type RecordBranchInput = z.infer<typeof recordBranchSchema>;

const updateRecordSchema = z.object({
  branch: branchName.optional(),
  /** null removes the pull request from the record. */
  pullRequestUrl: z.string().nullish(),
  status: status.optional(),
});

/** `details.reason` of a refusal that belongs to one field of the form. The pages translate it. */
export type RecordRefusal = Extract<RepositoryRefusal, "unknown_host" | "invalid">
  | "branch_invalid" | "branch_taken" | "not_a_pull_request" | "other_repository" | "pull_request_taken";
type RefusalDetails = { reason: RecordRefusal; found?: string; expected?: string };

const unprocessable = (message: string, details?: RefusalDetails) => new ApiError("VALIDATION_ERROR", message, 422, details);
const recordNotFound = () => new ApiError("NOT_FOUND", "Branch record not found", 404);

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const [{ path, message }] = result.error.issues;
  throw unprocessable(path.length ? `${path.join(".")}: ${message}` : message, path[0] === "branch" ? { reason: "branch_invalid" } : undefined);
}

function parsePullRequest(host: GitHostProvider | undefined, { repo, repoKey }: { repo: string; repoKey: string }, url: string) {
  const found = host?.parsePullRequestUrl(url);
  if (!found) throw unprocessable(`pullRequestUrl is not a link to a pull request${host ? ` on ${host.displayName}` : ""}`, { reason: "not_a_pull_request" });
  if (found.repo.toLowerCase() !== repoKey) {
    throw unprocessable("This pull request belongs to another repository", { reason: "other_repository", found: found.repo, expected: repo });
  }
  return { prNumber: found.number, prUrl: found.url };
}

const STATUS_NEEDED = `Give the status of the pull request too: ${PULL_REQUEST_STATUSES.join(", ")}`;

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

async function lockTask(tx: ExtendedTransactionClient, companyUuid: string, taskUuid: string, idea: Idea) {
  const [task] = await tx.$queryRaw<{ uuid: string; projectUuid: string; ideaUuid: string | null; proposalUuid: string | null }[]>`
    SELECT "uuid", "projectUuid", "ideaUuid", "proposalUuid" FROM "Task" WHERE "uuid" = ${taskUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
  if (!task) throw new ProjectNotFoundError("task");
  const ideaUuid = (await directIdeasOfTasks(tx, companyUuid, [task])).get(task.uuid);
  if (task.projectUuid !== idea.projectUuid || ideaUuid !== idea.uuid) throw changedMeanwhile();
}

/** What the change means for the sets and the shared pull requests of the idea. */
function startRefreshes(companyUuid: string, ideaUuid: string) {
  startIdeaSetRefresh(companyUuid, ideaUuid);
  startReviewRefresh(ideaUuid);
}

type ReportedFacts = Pick<RecordBranchInput, "headSha" | "canMerge" | "changedLines" | "changedFiles">;

/** Replaces the whole earlier report: an old commit next to a new status could make a pull request look ready. */
const reportOf = (auth: AuthContext, status: string, { headSha, canMerge, changedLines, changedFiles }: ReportedFacts = {}) => ({
  reportedStatus: status, reportedByType: auth.type, reportedByUuid: auth.actorUuid, reportedAt: new Date(),
  reportedHeadSha: headSha ?? null, reportedCanMerge: canMerge ?? null, reportedLines: changedLines ?? null, reportedFiles: changedFiles ?? null,
});

const FIRST_READ_LIMIT_MS = 10_000;

/** Waits for the read, but not longer than the limit. The read goes on after that. */
async function readFirst(companyUuid: string, branchUuid: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<void>((resolve) => { timer = setTimeout(resolve, FIRST_READ_LIMIT_MS); });
  const read = refreshBranches(companyUuid, [branchUuid]).catch((err) => log.error({ err, branchUuid }, "Could not read a new pull request"));
  await Promise.race([read, limit]);
  clearTimeout(timer);
}

/**
 * Records a branch, and its pull request once there is one, for a task or an idea. Recording the same one again updates it.
 * `waitForFirstRead`: a pull request that was never read is read before the answer, for a few seconds at most.
 */
export async function recordBranch(
  auth: AuthContext, target: RecordTarget, input: unknown, { waitForFirstRead = false }: { waitForFirstRead?: boolean } = {},
): Promise<TaskBranchView> {
  const { repository: repositoryInput, branch, pullRequestUrl, status, ...facts } = parse(recordBranchSchema, input);
  const { companyUuid } = auth;
  const { taskUuid } = target;
  const idea = await targetIdea(auth, target);
  const { host, repo, repoKey, url } = parseRepository(repositoryInput);
  const pullRequest = pullRequestUrl === undefined ? null : parsePullRequest(host, { repo, repoKey }, pullRequestUrl);
  const hasFacts = Object.values(facts).some((fact) => fact !== undefined);
  if ((pullRequest || hasFacts) && !status) throw unprocessable(STATUS_NEEDED);
  // Before the record exists: one that is older than the start of the watch would start without a message.
  if ((await connectedGitHosts(companyUuid)).has(host.id)) await noteWatchStart(companyUuid, host.id);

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
    const report = status && reportOf(auth, status, facts);

    let existing: (typeof rows)[number] | undefined;
    let change: Prisma.IdeaBranchUncheckedUpdateInput | undefined;
    if (pullRequest) {
      existing = rows.find((row) => row.prNumber === pullRequest.prNumber) ?? sameBranch.find((row) => row.prNumber === null);
      // The host's own branch name wins over a reported one.
      change = { ...pullRequest, ...report, ...(!existing?.hostReadAt && { branch }), ...(existing?.prNumber === null && { prRecordedAt: new Date() }) };
      if (existing && !existing.hostReadAt && existing.branch !== branch) await assertRecordNotInUse(tx, auth, idea.uuid, existing.uuid);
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
    const isNameFixed = await fixFeatureBranchName(tx, idea.uuid, row.branch);
    if (links) await tx.ideaBranchTask.create({ data: { branchUuid: row.uuid, taskUuid: taskUuid! } });
    if (existing && !change && !links) return { row, publish: isNameFixed ? pageUpdate(companyUuid, idea, existing.tasks) : null };
    const publish = await noteChange(tx, auth, idea, "branch_recorded", {
      repo: row.repository.repo, branch: row.branch, pullRequest: row.prNumber, status: status ?? null, taskUuid: taskUuid ?? null,
    }, existing?.tasks, taskUuid);
    return { row, publish };
  });

  publish?.();
  if (publish) startRefreshes(companyUuid, idea.uuid);
  if (row.prNumber !== null && waitForFirstRead && !row.hostReadAt) {
    await readFirst(companyUuid, row.uuid);
    // Someone can have removed the record during the read.
    const read = await prisma.ideaBranch.findUnique({ where: { uuid: row.uuid }, include: { repository: true } });
    return (await branchViews(companyUuid, [read ?? row]))[0];
  }
  if (row.prNumber !== null) startRefresh(companyUuid, [row.uuid]);
  return (await branchViews(companyUuid, [row]))[0];
}

// Everything known about a pull request. Correcting the pull request of a record forgets it.
const NO_FACTS = {
  reportedStatus: null, reportedByType: null, reportedByUuid: null, reportedAt: null,
  reportedHeadSha: null, reportedCanMerge: null, reportedLines: null, reportedFiles: null,
  hostStatus: null, hostReadAt: null, hostCheckedAt: null, hostError: null,
  headSha: null, additions: null, deletions: null, changedFiles: null, mergedAt: null, canMerge: null,
  hasConflict: null, changesRequested: null, approvedSha: null, approvalUnread: false, reviews: Prisma.DbNull,
  checksSha: null, checksState: null, checksFailed: Prisma.DbNull, checksReadAt: null, checksError: null,
  closedNotifiedAt: null,
};

/** Corrects the branch, pull request or status of a record. */
export async function updateBranchRecord(auth: AuthContext, ideaUuid: string, branchUuid: string, input: unknown): Promise<TaskBranchView> {
  const { branch, pullRequestUrl, status } = parse(updateRecordSchema, input);
  if (branch === undefined && pullRequestUrl === undefined && status === undefined) throw unprocessable("Give branch, pullRequestUrl or status");
  const { companyUuid } = auth;
  const idea = await editableIdea(auth, ideaUuid);
  // As in recordBranch: before the record gets another pull request.
  if (pullRequestUrl) for (const hostId of await connectedGitHosts(companyUuid)) await noteWatchStart(companyUuid, hostId);

  const { row, publish } = await prisma.$transaction(async (tx) => {
    await lockIdea(tx, companyUuid, idea);
    const stored = await tx.ideaBranch.findFirst({
      where: { uuid: branchUuid, companyUuid, repository: { ideaUuid } }, include: { repository: true, ...withTasks },
    });
    if (!stored) throw recordNotFound();
    const { repository } = stored;
    const pullRequest = pullRequestUrl === undefined ? { prNumber: stored.prNumber, prUrl: stored.prUrl }
      : pullRequestUrl === null ? { prNumber: null, prUrl: null }
        : parsePullRequest(getGitHost(repository.hostId), repository, pullRequestUrl);
    const { prNumber } = pullRequest;
    const isOther = prNumber !== stored.prNumber;
    if (isOther && prNumber !== null && !status) throw unprocessable(STATUS_NEEDED);
    if (status && prNumber === null) throw unprocessable("A status needs a pull request. Give its link in pullRequestUrl.");

    const name = branch ?? stored.branch;
    // Adding the first pull request to a branch takes nothing away.
    if (name !== stored.branch || (isOther && stored.prNumber !== null)) await assertRecordNotInUse(tx, auth, idea.uuid, branchUuid);
    const taken = await tx.ideaBranch.findFirst({
      where: { repositoryUuid: repository.uuid, uuid: { not: branchUuid }, prNumber, ...(prNumber === null && { branch: name }) }, select: { uuid: true },
    });
    if (taken && prNumber === null) throw conflict("This branch already has a record", { reason: "branch_taken" });
    if (taken) throw conflict("This pull request already has a record", { reason: "pull_request_taken" });

    // A message about the earlier pull request may be on its way, and would mark this one as told. Before the row, like `startWatches`.
    if (isOther) await lockReviewState(tx, idea.uuid);
    const row = await tx.ideaBranch.update({
      where: { uuid: branchUuid },
      data: { branch: name, ...pullRequest, ...(isOther && { ...NO_FACTS, prRecordedAt: prNumber === null ? null : new Date() }), ...(status && reportOf(auth, status)) },
      include: { repository: true },
    });
    if (isOther) {
      await tx.pullRequestReviewState.deleteMany({ where: { branchUuid } });
      await tx.pullRequestWatch.deleteMany({ where: { branchUuid } });
    }
    await fixFeatureBranchName(tx, idea.uuid, row.branch);
    const publish = await noteChange(tx, auth, idea, "branch_record_changed", {
      repo: repository.repo, branch: row.branch, pullRequest: row.prNumber, status: status ?? null,
    }, stored.tasks);
    return { row, publish };
  });

  publish();
  startRefreshes(companyUuid, idea.uuid);
  if (row.prNumber !== null) startRefresh(companyUuid, [row.uuid]);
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
    await assertRecordNotInUse(tx, auth, idea.uuid, branchUuid);
    await lockReviewState(tx, idea.uuid);
    await tx.ideaBranch.delete({ where: { uuid: branchUuid } });
    return noteChange(tx, auth, idea, "branch_record_removed", {
      repo: stored.repository.repo, branch: stored.branch, pullRequest: stored.prNumber,
    }, stored.tasks);
  });
  publish();
  startRefreshes(companyUuid, idea.uuid);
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
