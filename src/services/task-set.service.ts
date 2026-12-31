// The sets of a proposal's tasks after approval. The only place that decides whether a set has to wait for the sets before it.
import { ApiError } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import type { AuthContext } from "@/types/auth";
import { MAX_ALLOW_REASON } from "@/types/task-set";
import { connectedGitHosts } from "@/services/git-hosts/connection.service";
import { setBranchName } from "@/services/idea-branches/branch-name";
import { changedMeanwhile, noteChange } from "@/services/idea-branches/change";
import { countedStatus, type CountedStatus } from "@/services/idea-branches/counted-status";
import { branchesOfIdeas } from "@/services/idea-branches/idea-branch";
import { directIdeaUuidOfProposal } from "@/services/lineage.service";
import { ProjectNotFoundError, requireEntityAccess } from "@/services/project-access.service";
import { EXECUTED_TASK_STATUSES, findStartedTasks, hasTaskStarted, lockResearchProject, type ResearchDb } from "@/services/research-eligibility.service";
import { FINISHED_TASK_STATUSES } from "@/services/task-completion";
import { startSetRefresh } from "@/services/task-set-notice.service";

/** A task of an earlier set that isn't finished. */
export interface AwaitedTask {
  uuid: string;
  title: string;
  status: string;
  projectUuid: string;
  assigneeType: string | null;
  assigneeUuid: string | null;
  /** The position of its set. */
  setPosition: number;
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
  /** The position of the first set that the record belongs to. */
  setPosition: number;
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

type SetTask = Omit<AwaitedTask, "setPosition">;

interface LoadedSet extends Omit<SetState, "state"> {
  proposalUuid: string;
  /** null: the idea has no branch of its own, so no set of the proposal waits. */
  ideaUuid: string | null;
  branch: string | undefined;
  tasks: SetTask[];
  records: SetRecord[];
  isDone: boolean;
  openNotifiedAt: Date | null;
}

const isAwaited = ({ waitingFor }: { waitingFor: { tasks: readonly unknown[]; pullRequests: readonly unknown[] } }) =>
  waitingFor.tasks.length + waitingFor.pullRequests.length > 0;

/** The rule for one task: it can't start while its set waits, unless work on it has started. `set` can be the set as a screen shows it. */
export const taskWaits = (set: Parameters<typeof isAwaited>[0], hasStarted: boolean): boolean => !hasStarted && isAwaited(set);
const isUnfinished = (task: { status: string }) => !FINISHED_TASK_STATUSES.includes(task.status);
const isMerged = ({ isDone, records }: Pick<LoadedSet, "isDone" | "records">) => isDone && records.some(({ pullRequest }) => pullRequest.status === "merged");

interface SetRecord {
  pullRequest: Omit<AwaitedPullRequest, "setPosition">;
  repositoryUuid: string;
  taskUuids: string[];
  closedNotifiedAt: Date | null;
}

type BranchRecord = { repositoryUuid: string; pullRequest: { number: number | null; status: CountedStatus | null } };

/** The records of one shared branch without the closed pull requests that a newer one in the same repository replaced. */
export function withoutReplaced<T extends BranchRecord>(records: T[]): T[] {
  const newest = new Map<string, number>();
  for (const { repositoryUuid, pullRequest } of records) {
    newest.set(repositoryUuid, Math.max(newest.get(repositoryUuid) ?? 0, pullRequest.number ?? 0));
  }
  return records.filter(({ repositoryUuid, pullRequest: { number, status } }) => status !== "closed" || number === newest.get(repositoryUuid));
}

/**
 * The records of one shared branch that still need a merge; for a set, they hold back the next one. In each repository: every branch without a pull request, every pull request
 * that is neither merged nor closed, and the newest pull request when it is closed. A newer merged one takes the place of a closed one.
 */
export const unsettled = <T extends BranchRecord>(records: T[]): T[] => withoutReplaced(records).filter(({ pullRequest }) => pullRequest.status !== "merged");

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
      closedNotifiedAt: row.closedNotifiedAt,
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
  const ideaUuids = new Map(proposals.flatMap((proposal) => {
    const ideaUuid = directIdeaUuidOfProposal(proposal);
    return ideaUuid ? [[proposal.uuid, ideaUuid] as const] : [];
  }));
  const branches = await branchesOfIdeas(db, companyUuid, [...new Set(ideaUuids.values())]);
  for (const proposal of proposals) {
    const ideaUuid = ideaUuids.get(proposal.uuid);
    const found = ideaUuid && branches.get(ideaUuid);
    // The rule of the delivery service: without a shared branch every task gets a pull request of its own, and no set waits.
    // An idea in another project than the proposal does not count.
    if (ideaUuid && found && found.projectUuid === proposal.projectUuid) ideaOf.set(proposal.uuid, { ideaUuid, branch: found.branch });
  }
  const tasksOfSet = new Map<string, SetTask[]>();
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
      earlier.tasks.push(...unfinished.map((task) => ({ ...task, setPosition: row.position })));
      for (const { pullRequest } of awaited) {
        if (!earlier.records.has(pullRequest.uuid)) earlier.records.set(pullRequest.uuid, { ...pullRequest, setPosition: row.position });
      }
      return {
        proposalUuid: proposal.uuid,
        ideaUuid: idea?.ideaUuid ?? null,
        branch,
        set: { uuid: row.uuid, position: row.position, title: row.title, reason: row.reason },
        waitingFor, allowed, tasks: ownTasks, records: ownRecords,
        isDone: !unfinished.length && !awaited.length,
        openNotifiedAt: row.openNotifiedAt,
      };
    });
  });
}

/** The tasks to ask the history about for "has a task of this set started". A task that is running answers it without the history. */
const forStartCheck = ({ tasks }: Pick<LoadedSet, "tasks">): SetTask[] => {
  const running = tasks.filter(({ status }) => EXECUTED_TASK_STATUSES.includes(status));
  return running.length ? running : tasks;
};

async function loadStates(db: ResearchDb, proposalUuid: string): Promise<{ loaded: LoadedSet; state: SetState }[]> {
  const proposal = await db.proposal.findUnique({ where: { uuid: proposalUuid }, select: { companyUuid: true, projectUuid: true } });
  if (!proposal) return [];
  const sets = await loadSets(db, proposal.companyUuid, [proposalUuid]);
  const started = await findStartedTasks(db, proposal, sets.flatMap((set) => (set.isDone || isAwaited(set) ? [] : forStartCheck(set))));
  return sets.map((loaded) => ({ loaded, state: stateOf(loaded, started) }));
}

/** The state of every active set of a proposal, in order. Computed every time, so a task that is reopened makes later sets wait again. */
export async function evaluateSets(db: ResearchDb, proposalUuid: string): Promise<SetState[]> {
  return (await loadStates(db, proposalUuid)).map(({ state }) => state);
}

/** A set with what the screens say about it besides its state. */
export interface ShownSet extends SetState {
  /** `finished`: done or closed, as the rule counts them. */
  taskCount: { finished: number; total: number };
  /** Its tasks are finished and its pull requests are merged, so it takes no task from another set. */
  isMerged: boolean;
  /** false: the idea has no branch of its own, so no set of this proposal waits, whatever the sets before it are doing. */
  canWait: boolean;
}

/** `evaluateSets` for the screens. They show this and never work out a state themselves. */
export async function evaluateSetsForView(db: ResearchDb, proposalUuid: string): Promise<ShownSet[]> {
  return (await loadStates(db, proposalUuid)).map(({ loaded, state }) => ({
    ...state,
    taskCount: { finished: loaded.tasks.length - loaded.tasks.filter(isUnfinished).length, total: loaded.tasks.length },
    isMerged: isMerged(loaded),
    canWait: loaded.ideaUuid !== null,
  }));
}

function stateOf({ set, waitingFor, allowed, isDone, tasks }: LoadedSet, started: Set<string>): SetState {
  return {
    set, waitingFor, allowed,
    state: isDone ? "done" : isAwaited({ waitingFor }) ? "waiting" : tasks.some(({ uuid }) => started.has(uuid)) ? "in_progress" : "can_start",
  };
}

// ===== What a change of the sets is checked against =====

export interface SetForChange extends SetRef {
  taskUuids: string[];
  /** Its tasks are finished and its pull requests are merged, so its branch takes no more work. */
  isMerged: boolean;
}

/** The active sets of a proposal, in order, with their tasks. Empty for a proposal without sets. */
export async function loadSetsForChange(db: ResearchDb, companyUuid: string, proposalUuid: string): Promise<SetForChange[]> {
  return (await loadSets(db, companyUuid, [proposalUuid])).map(({ set: { uuid, position, title }, tasks, records, isDone }) => ({
    uuid, position, title,
    taskUuids: tasks.map((task) => task.uuid),
    isMerged: isMerged({ isDone, records }),
  }));
}

// ===== What the messages to the idea's owner are decided from =====

export interface NotifiedSet extends SetState {
  /** One of its tasks has started. A set that waits again keeps what was said about it then. */
  hasStarted: boolean;
  /** When the idea's owner was told that the set can start. */
  openNotifiedAt: Date | null;
  /** The repositories in which the set has a pull request on record. */
  repositoryUuids: string[];
}

export interface NotifiedSets {
  companyUuid: string;
  projectUuid: string;
  ideaUuid: string;
  sets: NotifiedSet[];
  /** The records about which the idea's owner was told that they were closed, and whether each still counts as closed. */
  toldClosed: { uuid: string; isClosed: boolean }[];
  /** The closed records of the sets about which nobody was told yet. */
  untoldClosed: Set<string>;
}

/** The sets of a proposal as `evaluateSets` gives them, with what was said about them. null when its idea has no branch of its own: no set waits then. */
export async function loadNotifiedSets(db: ResearchDb, proposalUuid: string): Promise<NotifiedSets | null> {
  const proposal = await db.proposal.findUnique({ where: { uuid: proposalUuid }, select: { companyUuid: true, projectUuid: true } });
  if (!proposal) return null;
  const sets = await loadSets(db, proposal.companyUuid, [proposalUuid]);
  const ideaUuid = sets[0]?.ideaUuid;
  if (!ideaUuid) return null;
  const started = await findStartedTasks(db, proposal, sets.flatMap((set) => (set.isDone ? [] : forStartCheck(set))));
  const records = new Map(sets.flatMap((set) => set.records).map((record) => [record.pullRequest.uuid, record]));
  const isClosed = ({ pullRequest }: SetRecord) => pullRequest.status === "closed";
  return {
    ...proposal, ideaUuid,
    sets: sets.map((set) => ({
      ...stateOf(set, started),
      hasStarted: set.tasks.some(({ uuid }) => started.has(uuid)),
      openNotifiedAt: set.openNotifiedAt,
      repositoryUuids: [...new Set(set.records.filter(({ pullRequest }) => pullRequest.number !== null).map((record) => record.repositoryUuid))],
    })),
    toldClosed: [...records.values()].filter((record) => record.closedNotifiedAt).map((record) => ({ uuid: record.pullRequest.uuid, isClosed: isClosed(record) })),
    untoldClosed: new Set([...records.values()].filter((record) => !record.closedNotifiedAt && isClosed(record)).map(({ pullRequest }) => pullRequest.uuid)),
  };
}

/** Serialises what is said about the sets of one proposal. Lock order: project, idea, this lock, task rows. */
export async function lockSets(tx: ResearchDb, proposalUuid: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`task-sets:${proposalUuid}`}, 0))`;
}

/**
 * The proposals of a company with an unfinished task in a later set, each with the pull requests that hold back one of its sets.
 * When every task of the later sets is finished, no set can still start, also while a pull request is open: such a proposal is
 * not loaded, so the cost follows the open work and not the history.
 */
export async function findUnfinishedSets(db: ResearchDb, companyUuid: string): Promise<{ proposalUuid: string; heldBackBy: string[] }[]> {
  const withOpenTask = await db.task.findMany({
    where: { companyUuid, taskSetUuid: { not: null }, status: { notIn: [...FINISHED_TASK_STATUSES] } }, select: { taskSetUuid: true }, distinct: ["taskSetUuid"],
  });
  if (!withOpenTask.length) return [];
  const later = await db.taskSet.findMany({
    where: { companyUuid, uuid: { in: withOpenTask.map(({ taskSetUuid }) => taskSetUuid!) }, status: "active", position: { gt: 1 } },
    select: { proposalUuid: true }, distinct: ["proposalUuid"],
  });
  if (!later.length) return [];
  const sets = await loadSets(db, companyUuid, later.map(({ proposalUuid }) => proposalUuid));
  const unfinished = new Map<string, Set<string>>();
  for (const { proposalUuid, ideaUuid, set, isDone, waitingFor } of sets) {
    if (!ideaUuid || set.position === 1 || isDone) continue;
    const heldBackBy = unfinished.get(proposalUuid) ?? new Set();
    for (const { uuid, number } of waitingFor.pullRequests) if (number !== null) heldBackBy.add(uuid);
    unfinished.set(proposalUuid, heldBackBy);
  }
  return [...unfinished].map(([proposalUuid, heldBackBy]) => ({ proposalUuid, heldBackBy: [...heldBackBy] }));
}

type TaskOfSet = { uuid: string; status: string; projectUuid: string; taskSetUuid: string | null };

/** The tasks among these that have started. The history is read per project. */
export async function findStartedInProjects(db: ResearchDb, companyUuid: string, tasks: { uuid: string; status: string; projectUuid: string }[]): Promise<Set<string>> {
  const started = new Set<string>();
  for (const projectUuid of new Set(tasks.map((task) => task.projectUuid))) {
    const inProject = tasks.filter((task) => task.projectUuid === projectUuid);
    for (const uuid of await findStartedTasks(db, { companyUuid, projectUuid }, inProject)) started.add(uuid);
  }
  return started;
}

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
  const started = await findStartedInProjects(db, companyUuid, waiting);
  return new Set(waiting.map(({ uuid }) => uuid).filter((uuid) => !started.has(uuid)));
}

export interface WaitingSet extends WaitingFor {
  set: SetRef;
}

/** Why this task can't start, or null. Call it in the transaction that starts the task, after its row is locked: `task` is the locked row. */
export async function findWaitingSet(db: ResearchDb, task: TaskOfSet & { companyUuid: string }): Promise<WaitingSet | null> {
  if (!task.taskSetUuid || await hasTaskStarted(db, task)) return null;
  // The filter of `findWaitingTasks`: the first set and a set that a person let start never wait, so their proposal's sets are not loaded.
  const row = await db.taskSet.findFirst({
    where: { uuid: task.taskSetUuid, companyUuid: task.companyUuid, status: "active", position: { gt: 1 }, allowedAt: null },
    select: { proposalUuid: true },
  });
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
  startSetRefresh(row.proposalUuid);
  return state;
}

// ===== The records of earlier sets =====

/** Refuse a task removal or move that would drop a branch or PR from a later unfinished set's wait. The caller holds the write locks. */
export async function assertTaskPullRequestsRemain(
  tx: ResearchDb,
  auth: AuthContext,
  task: { uuid: string; proposalUuid: string; taskSetUuid: string },
  destinationUuid?: string,
): Promise<void> {
  if (auth.type !== "agent") return;
  const sets = await loadSets(tx, auth.companyUuid, [task.proposalUuid]);
  const source = sets.find(({ set }) => set.uuid === task.taskSetUuid);
  if (!source) return;

  const remainingTasks = new Set(source.tasks.filter(({ uuid }) => uuid !== task.uuid).map(({ uuid }) => uuid));
  const linked = source.records.filter(({ taskUuids }) => taskUuids.includes(task.uuid));
  const removed = linked.filter(({ pullRequest, taskUuids }) =>
    pullRequest.branch !== source.branch && !taskUuids.some((uuid) => remainingTasks.has(uuid)));
  const removedUuids = new Set(removed.map(({ pullRequest }) => pullRequest.uuid));
  const lostRecords = new Set(unsettled(source.records)
    .filter(({ pullRequest }) => removedUuids.has(pullRequest.uuid))
    .map(({ pullRequest }) => pullRequest.uuid));
  if (!lostRecords.size) return;

  // A record can still count through another earlier set, including the move's destination.
  const stillAwaited = new Set<string>();
  for (const { set, records, waitingFor, isDone } of sets) {
    if (!isDone && waitingFor.pullRequests.some(({ uuid }) => lostRecords.has(uuid) && !stillAwaited.has(uuid))) {
      throw new ApiError(
        "TASK_SET_RECORD_IN_USE",
        "A later set waits for a branch or pull request linked to this task. Ask a person to delete or move the task.",
        409,
      );
    }
    const after = set.uuid === source.set.uuid
      ? records.filter(({ pullRequest }) => !removedUuids.has(pullRequest.uuid))
      : set.uuid === destinationUuid
        ? [...records, ...linked.filter((record) => !records.includes(record))]
        : records;
    for (const { pullRequest } of unsettled(after)) stillAwaited.add(pullRequest.uuid);
  }
}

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
  const isUsed = sets.some((owner) => owner.records.some(({ pullRequest }) => pullRequest.uuid === recordUuid)
    && sets.some((later) => later.proposalUuid === owner.proposalUuid && later.set.position > owner.set.position && !later.isDone));
  if (!isUsed) return;
  throw new ApiError(
    "TASK_SET_RECORD_IN_USE",
    "A later set waits for this record, so an agent can't remove it or change its branch or pull request. Record the pull request that replaces it, or ask a person.",
    409,
  );
}
