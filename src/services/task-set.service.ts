// The sets of a proposal's tasks after approval. The only place that decides whether a set has to wait for the sets before it.
import { ApiError } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import type { AuthContext } from "@/types/auth";
import { MAX_ALLOW_REASON } from "@/types/task-set";
import { connectedGitHosts } from "@/services/git-hosts/connection.service";
import { setBranchName } from "@/services/idea-branches/branch-name";
import { changedMeanwhile, noteChange } from "@/services/idea-branches/change";
import { countedStatus, type CountedStatus } from "@/services/idea-branches/counted-status";
import { branchOfIdea } from "@/services/idea-branches/idea-branch";
import { directIdeaUuidOfProposal } from "@/services/lineage.service";
import { ProjectNotFoundError, requireEntityAccess } from "@/services/project-access.service";
import { EXECUTED_TASK_STATUSES, findStartedTasks, hasTaskStarted, lockResearchProject, type ResearchDb } from "@/services/research-eligibility.service";
import { FINISHED_TASK_STATUSES } from "@/services/task-completion";

/** A task of an earlier set that isn't finished. */
export interface AwaitedTask {
  uuid: string;
  title: string;
  status: string;
  projectUuid: string;
  assigneeType: string | null;
  assigneeUuid: string | null;
}

/** A record of an earlier set that isn't merged. */
export interface AwaitedPullRequest {
  /** UUID of the branch record. */
  uuid: string;
  projectUuid: string;
  repository: string;
  branch: string;
  /** null: a branch without a pull request. */
  number: number | null;
  url: string | null;
  /** The status that counts; null without a pull request. */
  status: CountedStatus | null;
}

export interface WaitingFor {
  tasks: AwaitedTask[];
  pullRequests: AwaitedPullRequest[];
}

export interface SetRef {
  uuid: string;
  position: number;
  title: string;
}

export interface SetState {
  set: SetRef & { reason: string | null };
  /** `done`: its tasks are finished and its pull requests are merged. */
  state: "waiting" | "can_start" | "in_progress" | "done";
  /** Also filled for a done set whose earlier set was opened again: a task that is added or reopened there has to wait. */
  waitingFor: WaitingFor;
  /** A person let the set start, so it waits for nothing. */
  allowed: { byUuid: string; reason: string; at: string } | null;
}

interface LoadedSet extends Omit<SetState, "state"> {
  proposalUuid: string;
  tasks: AwaitedTask[];
  recordUuids: string[];
  isDone: boolean;
}

const isAwaited = ({ waitingFor }: Pick<SetState, "waitingFor">) => waitingFor.tasks.length + waitingFor.pullRequests.length > 0;
const isUnfinished = (task: { status: string }) => !FINISHED_TASK_STATUSES.includes(task.status);

interface SetRecord {
  pullRequest: AwaitedPullRequest;
  repositoryUuid: string;
  taskUuids: string[];
}

/**
 * The records of one set that hold back the next one. In each repository: every branch without a pull request, every pull request
 * that is neither merged nor closed, and the newest pull request when it is closed. A newer merged one takes the place of a closed one.
 */
function unsettled(records: SetRecord[]): SetRecord[] {
  const newest = new Map<string, number>();
  for (const { repositoryUuid, pullRequest } of records) {
    newest.set(repositoryUuid, Math.max(newest.get(repositoryUuid) ?? 0, pullRequest.number ?? 0));
  }
  return records.filter(({ repositoryUuid, pullRequest: { number, status } }) =>
    status !== "merged" && (status !== "closed" || number === newest.get(repositoryUuid)));
}

async function recordsOfIdeas(db: ResearchDb, companyUuid: string, projectOfIdea: Map<string, string>): Promise<Map<string, SetRecord[]>> {
  const result = new Map<string, SetRecord[]>();
  if (!projectOfIdea.size) return result;
  const rows = await db.ideaBranch.findMany({
    where: { companyUuid, repository: { ideaUuid: { in: [...projectOfIdea.keys()] } } },
    orderBy: [{ createdAt: "asc" }, { uuid: "asc" }],
    include: { repository: { select: { ideaUuid: true, hostId: true, repo: true } }, tasks: { select: { taskUuid: true } } },
  });
  if (!rows.length) return result;
  const connected = await connectedGitHosts(companyUuid, db);
  for (const row of rows) {
    const { ideaUuid, hostId, repo } = row.repository;
    result.set(ideaUuid, [...(result.get(ideaUuid) ?? []), {
      repositoryUuid: row.repositoryUuid,
      taskUuids: row.tasks.map(({ taskUuid }) => taskUuid),
      pullRequest: {
        uuid: row.uuid, projectUuid: projectOfIdea.get(ideaUuid)!, repository: repo, branch: row.branch, number: row.prNumber, url: row.prUrl,
        status: row.prNumber === null ? null : countedStatus(row, { connected: connected.has(hostId) }),
      },
    }]);
  }
  return result;
}

/** The active sets of these proposals, in order, with what each one waits for. */
async function loadSets(db: ResearchDb, companyUuid: string, proposalUuids: string[]): Promise<LoadedSet[]> {
  const proposals = await db.proposal.findMany({
    where: { companyUuid, uuid: { in: proposalUuids }, taskSets: { some: { status: "active" } } },
    select: {
      uuid: true, projectUuid: true, inputType: true, inputUuids: true,
      taskSets: { where: { status: "active" }, orderBy: { position: "asc" } },
    },
  });
  if (!proposals.length) return [];

  const ideaOf = new Map<string, { ideaUuid: string; branch: string }>();
  for (const proposal of proposals) {
    const ideaUuid = directIdeaUuidOfProposal(proposal);
    // The rule of the delivery service: without a shared branch every task gets a pull request of its own, and no set waits.
    const branch = ideaUuid && await branchOfIdea(db, companyUuid, ideaUuid, proposal.projectUuid);
    if (ideaUuid && branch) ideaOf.set(proposal.uuid, { ideaUuid, branch });
  }
  const tasksOfSet = new Map<string, AwaitedTask[]>();
  const tasks = await db.task.findMany({
    where: { companyUuid, taskSetUuid: { in: proposals.flatMap(({ taskSets }) => taskSets.map(({ uuid }) => uuid)) } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { uuid: true, title: true, status: true, projectUuid: true, assigneeType: true, assigneeUuid: true, taskSetUuid: true },
  });
  for (const { taskSetUuid, ...task } of tasks) tasksOfSet.set(taskSetUuid!, [...(tasksOfSet.get(taskSetUuid!) ?? []), task]);
  const records = await recordsOfIdeas(db, companyUuid, new Map(proposals.flatMap(({ uuid, projectUuid }) => {
    const idea = ideaOf.get(uuid);
    return idea ? [[idea.ideaUuid, projectUuid] as const] : [];
  })));

  return proposals.flatMap((proposal) => {
    const idea = ideaOf.get(proposal.uuid);
    const earlier = { tasks: [] as AwaitedTask[], records: new Map<string, AwaitedPullRequest>() };
    return proposal.taskSets.map((row): LoadedSet => {
      const ownTasks = tasksOfSet.get(row.uuid) ?? [];
      const taskUuids = new Set(ownTasks.map(({ uuid }) => uuid));
      const branch = idea && setBranchName(idea.branch, row.position);
      // By task too: a pull request that replaces another one can come from any branch.
      const ownRecords = idea ? (records.get(idea.ideaUuid) ?? [])
        .filter((record) => record.pullRequest.branch === branch || record.taskUuids.some((uuid) => taskUuids.has(uuid))) : [];
      const allowed = row.allowedAt && { byUuid: row.allowedByUuid ?? "", reason: row.allowedReason ?? "", at: row.allowedAt.toISOString() };
      const waits = idea && !allowed;
      const waitingFor = { tasks: waits ? [...earlier.tasks] : [], pullRequests: waits ? [...earlier.records.values()] : [] };

      const unfinished = ownTasks.filter(isUnfinished);
      const awaited = unsettled(ownRecords);
      earlier.tasks.push(...unfinished);
      for (const { pullRequest } of awaited) earlier.records.set(pullRequest.uuid, pullRequest);
      return {
        proposalUuid: proposal.uuid,
        set: { uuid: row.uuid, position: row.position, title: row.title, reason: row.reason },
        waitingFor, allowed, tasks: ownTasks, recordUuids: ownRecords.map(({ pullRequest }) => pullRequest.uuid),
        isDone: !unfinished.length && !awaited.length,
      };
    });
  });
}

/** The state of every active set of a proposal, in order. Computed every time, so a task that is reopened makes later sets wait again. */
export async function evaluateSets(db: ResearchDb, proposalUuid: string): Promise<SetState[]> {
  const proposal = await db.proposal.findUnique({ where: { uuid: proposalUuid }, select: { companyUuid: true, projectUuid: true } });
  if (!proposal) return [];
  const sets = await loadSets(db, proposal.companyUuid, [proposalUuid]);
  const started = await findStartedTasks(db, proposal, sets.flatMap((set) => (set.isDone || isAwaited(set) ? [] : set.tasks)));
  return sets.map(({ set, waitingFor, allowed, isDone, tasks }) => ({
    set, waitingFor, allowed,
    state: isDone ? "done" : isAwaited({ waitingFor }) ? "waiting" : tasks.some(({ uuid }) => started.has(uuid)) ? "in_progress" : "can_start",
  }));
}

type TaskOfSet = { uuid: string; status: string; projectUuid: string; taskSetUuid: string | null };

/** The tasks among these that can't start because their set waits. A task that has started is never one of them. Asks nothing when no task has a set. */
export async function findWaitingTasks(db: ResearchDb, companyUuid: string, tasks: TaskOfSet[]): Promise<Set<string>> {
  const candidates = tasks.filter((task) => task.taskSetUuid && !EXECUTED_TASK_STATUSES.includes(task.status));
  if (!candidates.length) return new Set();
  const rows = await db.taskSet.findMany({
    where: { companyUuid, uuid: { in: [...new Set(candidates.map((task) => task.taskSetUuid!))] }, status: "active", position: { gt: 1 }, allowedAt: null },
    select: { proposalUuid: true },
  });
  if (!rows.length) return new Set();
  const sets = await loadSets(db, companyUuid, [...new Set(rows.map(({ proposalUuid }) => proposalUuid))]);
  const waitingSets = new Set(sets.filter(isAwaited).map(({ set }) => set.uuid));
  const waiting = candidates.filter((task) => waitingSets.has(task.taskSetUuid!));
  const started = new Set<string>();
  for (const projectUuid of new Set(waiting.map((task) => task.projectUuid))) {
    const inProject = waiting.filter((task) => task.projectUuid === projectUuid);
    for (const uuid of await findStartedTasks(db, { companyUuid, projectUuid }, inProject)) started.add(uuid);
  }
  return new Set(waiting.map(({ uuid }) => uuid).filter((uuid) => !started.has(uuid)));
}

export interface WaitingSet extends WaitingFor {
  set: SetRef;
}

/** Why this task can't start, or null. Call it in the transaction that starts the task, after its row is locked: `task` is the locked row. */
export async function findWaitingSet(db: ResearchDb, task: TaskOfSet & { companyUuid: string }): Promise<WaitingSet | null> {
  if (!task.taskSetUuid || await hasTaskStarted(db, task)) return null;
  const row = await db.taskSet.findFirst({ where: { uuid: task.taskSetUuid, companyUuid: task.companyUuid }, select: { proposalUuid: true } });
  const found = row && (await loadSets(db, task.companyUuid, [row.proposalUuid])).find(({ set }) => set.uuid === task.taskSetUuid);
  if (!found || !isAwaited(found)) return null;
  const { uuid, position, title } = found.set;
  return { set: { uuid, position, title }, ...found.waitingFor };
}

// ===== Letting a set start =====

/** Lets a waiting set start before the earlier sets are finished. Only a person with editor access can, and has to say why. */
export async function allowSetToStart(auth: AuthContext, setUuid: string, reasonInput: unknown): Promise<SetState> {
  if (auth.type !== "user") throw new ApiError("FORBIDDEN", "Only a person can let a set start", 403);
  const { companyUuid } = auth;
  const notFound = () => new ApiError("NOT_FOUND", "Set not found", 404);
  const row = await prisma.taskSet.findFirst({ where: { uuid: setUuid, companyUuid }, select: { proposalUuid: true } });
  if (!row) throw notFound();
  const { projectUuid } = await requireEntityAccess(auth, "proposal", row.proposalUuid, "editor")
    .catch((error) => { throw error instanceof ProjectNotFoundError ? notFound() : error; });
  const reason = typeof reasonInput === "string" ? reasonInput.trim() : "";
  if (!reason || reason.length > MAX_ALLOW_REASON) {
    throw new ApiError("VALIDATION_ERROR", `reason must have 1 to ${MAX_ALLOW_REASON} characters`, 422);
  }

  const { state, publish } = await prisma.$transaction(async (tx) => {
    // A task start and a change of a branch record take the same lock.
    await lockResearchProject(tx, companyUuid, projectUuid);
    const proposal = await tx.proposal.findFirst({
      where: { uuid: row.proposalUuid, companyUuid, projectUuid }, select: { inputType: true, inputUuids: true },
    });
    if (!proposal) throw changedMeanwhile();
    const stateNow = async () => (await evaluateSets(tx, row.proposalUuid)).find(({ set }) => set.uuid === setUuid);
    const before = await stateNow();
    if (!before || !isAwaited(before)) throw new ApiError("CONFLICT", "This set isn't waiting for anything", 409);
    await tx.taskSet.update({ where: { uuid: setUuid }, data: { allowedByUuid: auth.actorUuid, allowedReason: reason, allowedAt: new Date() } });
    const tasks = await tx.task.findMany({ where: { companyUuid, taskSetUuid: setUuid }, select: { uuid: true, projectUuid: true } });
    const { position, title } = before.set;
    const publish = await noteChange(
      tx, auth, { uuid: directIdeaUuidOfProposal(proposal)!, projectUuid }, "task_set_allowed", { setUuid, position, title, reason },
      tasks.map((task) => ({ taskUuid: task.uuid, task })),
    );
    return { state: (await stateNow())!, publish };
  });
  publish();
  return state;
}

// ===== The records of earlier sets =====

/**
 * An agent can't take a record away from a set while a later set isn't finished: the later set would start without that work.
 * Call it inside the transaction that removes the record or points it to another branch or pull request.
 */
export async function assertRecordNotInUse(tx: ResearchDb, auth: AuthContext, ideaUuid: string, recordUuid: string): Promise<void> {
  if (auth.type === "user") return;
  const { companyUuid } = auth;
  const proposals = await tx.proposal.findMany({
    where: { companyUuid, inputType: "idea", inputUuids: { array_contains: [ideaUuid] }, taskSets: { some: { status: "active" } } },
    select: { uuid: true },
  });
  if (!proposals.length) return;
  const sets = await loadSets(tx, companyUuid, proposals.map(({ uuid }) => uuid));
  const isUsed = sets.some((owner) => owner.recordUuids.includes(recordUuid)
    && sets.some((later) => later.proposalUuid === owner.proposalUuid && later.set.position > owner.set.position && !later.isDone));
  if (!isUsed) return;
  throw new ApiError(
    "TASK_SET_RECORD_IN_USE",
    "A later set waits for this record, so an agent can't remove it or change its branch or pull request. Record the pull request that replaces it, or ask a person.",
    409,
  );
}
