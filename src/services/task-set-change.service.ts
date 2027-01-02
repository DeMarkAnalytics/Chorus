// Changes to the sets of an approved proposal: moving a task, the set of a new task and of a new dependency, and a new set that a person approves.
import { ApiError } from "@/lib/api-handler";
import { eventBus } from "@/lib/event-bus";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { SYSTEM_ACTOR } from "@/lib/system-actor";
import { PRODUCT_NAME } from "@/lib/brand";
import { resolveAssigneeAgentUuid } from "@/lib/uuid-resolver";
import { Prisma, type ApprovalRequest, type TaskSet } from "@/generated/prisma/client";
import type { ApprovalRequestView } from "@/types/approval-request";
import type { AuthContext } from "@/types/auth";
import { MAX_SET_REASON, MAX_SET_TITLE, MAX_TASK_SETS } from "@/types/task-set";
import { createActivityInTx } from "@/services/activity.service";
import { createRequest } from "@/services/approval-request.service";
import { changedMeanwhile } from "@/services/idea-branches/change";
import { branchOfIdea } from "@/services/idea-branches/idea-branch";
import { directIdeaUuidOfProposal } from "@/services/lineage.service";
import { requireEntityAccess } from "@/services/project-access.service";
import { findStartedTasks, lockResearchProject, type ResearchDb } from "@/services/research-eligibility.service";
import { keepBranchForSets } from "@/services/task-set-branch-choice";
import { otherProposalHasSets } from "@/services/task-set-drafts";
import { startReviewRefresh } from "@/services/pull-request-review-notice.service";
import { startSetRefresh } from "@/services/task-set-notice.service";
import { assertTaskPullRequestsRemain, findStartedInProjects, loadSetsForChange, lockSets, type SetRef } from "@/services/task-set.service";

const log = logger.child({ module: "task-set-change" });

/** The answers of the approval request for a new set. */
export const TASK_SET_ANSWERS = { approve: "approve", decline: "decline" } as const;
/** The tasks that one request can move. */
export const MAX_REQUESTED_TASKS = 200;
/** What the answer's message tells the agent to do. An approval request's reference is never interpreted. */
export const TASK_SET_REFERENCE = "Read the result with chorus_get_proposal";

const invalid = (message: string) => new ApiError("VALIDATION_ERROR", message, 422);
const forbidden = () => new ApiError("FORBIDDEN", "Only the agent that the idea is assigned to, or a person who can edit the project, can change the sets of its tasks", 403);
const started = (taskUuids: string[]) => new ApiError("TASK_STARTED", "Work on this task has started, so it stays in its set", 409, { taskUuids });
const emptied = (set: Pick<SetRef, "position">) =>
  new ApiError("TASK_SET_EMPTY", `Set ${set.position} would have no tasks left. A set needs at least one task`, 409, { position: set.position });
const merged = (set: Pick<SetRef, "position">) =>
  new ApiError("TASK_SET_MERGED", `Set ${set.position} is finished and its pull requests are merged, so it takes no more tasks`, 409, { position: set.position });

type Db = ResearchDb;
type SetsProposal = { uuid: string; companyUuid: string; projectUuid: string; title: string; status: string; inputType: string; inputUuids: unknown };
const proposalFields = { uuid: true, companyUuid: true, projectUuid: true, title: true, status: true, inputType: true, inputUuids: true } as const;

/** The sets that one transaction has loaded while it holds their lock, by proposal. */
export type KnownSets = Map<string, Awaited<ReturnType<typeof loadSetsForChange>>>;

/** A set as the checks see it. `uuid` is null for the first set of a proposal that has no sets yet. */
interface CheckedSet { uuid: string | null; position: number; title: string; taskUuids: string[]; isMerged: boolean }

/**
 * One approval at a time for an idea. An answer holds only a shared lock on the idea, so two answers for two proposals of one
 * idea would each see the other proposal still without sets, and both would get sets. Taken after the idea and before the
 * proposal's set lock; nothing else takes it.
 */
async function lockSetsOfIdea(tx: Db, ideaUuid: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`task-sets-idea:${ideaUuid}`}, 0))`;
}

const refOf = ({ uuid, position, title }: { uuid: string; position: number; title: string }): SetRef => ({ uuid, position, title });

// ===== Who can change the sets =====

/** Whether this agent is the one that the proposal's idea is assigned to. An agent that works for the assigned person is another agent. */
async function ownsIdea(db: Pick<Db, "idea" | "agentInstance">, auth: AuthContext, proposal: SetsProposal): Promise<boolean> {
  const ideaUuid = directIdeaUuidOfProposal(proposal);
  if (auth.type !== "agent" || !ideaUuid) return false;
  const idea = await db.idea.findFirst({ where: { uuid: ideaUuid, companyUuid: auth.companyUuid }, select: { assigneeType: true, assigneeUuid: true } });
  return Boolean(idea) && await resolveAssigneeAgentUuid(auth.companyUuid, idea!.assigneeType, idea!.assigneeUuid, db) === auth.actorUuid;
}

// ===== The order rule =====

/** The dependencies that would point to a later set once `moving` are in the set at `position`. */
async function orderBreaks(tx: Db, sets: CheckedSet[], moving: string[], position: number) {
  const positionOf = new Map(sets.flatMap((set) => set.taskUuids.map((uuid) => [uuid, set.position] as const)));
  for (const uuid of moving) positionOf.set(uuid, position);
  const links = await tx.taskDependency.findMany({
    where: { OR: [{ taskUuid: { in: moving } }, { dependsOnUuid: { in: moving } }] }, select: { taskUuid: true, dependsOnUuid: true },
  });
  // A task without a set, such as a design task, is in no order.
  return links.filter(({ taskUuid, dependsOnUuid }) => (positionOf.get(dependsOnUuid) ?? 0) > (positionOf.get(taskUuid) ?? Infinity));
}

function orderError(breaks: { taskUuid: string; dependsOnUuid: string }[]): ApiError {
  return new ApiError("TASK_SET_ORDER", "A task can't depend on a task in a later set. Move the tasks together, or remove the dependency first", 409, { dependencies: breaks });
}

// ===== Moving a task =====

export interface TaskSetMove {
  taskUuid: string;
  from: SetRef;
  to: SetRef;
  /** false: the task was already in that set. */
  moved: boolean;
}

/**
 * Moves a task that hasn't started to another active set of its proposal. For the agent that the idea is assigned to and for a
 * person with editor access; no other agent can, whatever its permissions. A move to an earlier set that is still open is a
 * change of plan and not a way around the wait: the task then ships in that set's pull request.
 */
export async function moveTaskToSet(auth: AuthContext, taskUuid: string, setUuid: string): Promise<TaskSetMove> {
  const { companyUuid } = auth;
  const task = await prisma.task.findFirst({ where: { uuid: taskUuid, companyUuid }, select: { projectUuid: true, proposalUuid: true, taskSetUuid: true } });
  if (!task) throw new ApiError("NOT_FOUND", "Task not found", 404);
  const proposal = task.proposalUuid && task.taskSetUuid
    ? await prisma.proposal.findFirst({ where: { uuid: task.proposalUuid, companyUuid }, select: proposalFields })
    : null;
  if (!proposal) throw invalid("This task is in no set, so it can't be moved to one");
  // Editor access for an agent too: the REST route asks only for viewer access, and the MCP tool asks for editor access itself.
  await requireEntityAccess(auth, "task", taskUuid, "editor");
  if (auth.type !== "user" && !await ownsIdea(prisma, auth, proposal)) throw forbidden();

  const { move, publish } = await prisma.$transaction(async (tx) => {
    // A task start takes the same lock, so a set can't be merged or a task started between the checks and the save.
    await lockResearchProject(tx, companyUuid, task.projectUuid);
    await lockSets(tx, proposal.uuid);
    const [current] = await tx.$queryRaw<{ status: string; projectUuid: string; proposalUuid: string | null; taskSetUuid: string | null }[]>`
      SELECT "status", "projectUuid", "proposalUuid", "taskSetUuid" FROM "Task" WHERE "uuid" = ${taskUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
    if (!current || current.projectUuid !== task.projectUuid || current.proposalUuid !== proposal.uuid) throw changedMeanwhile();
    const sets = await loadSetsForChange(tx, companyUuid, proposal.uuid);
    const from = sets.find(({ uuid }) => uuid === current.taskSetUuid);
    const to = sets.find(({ uuid }) => uuid === setUuid);
    if (!from) throw changedMeanwhile();
    if (!to) throw invalid("taskSetUuid is not a set of this task's proposal. chorus_get_proposal lists its sets");
    const result = { taskUuid, from: refOf(from), to: refOf(to) };
    if (from.uuid === to.uuid) return { move: { ...result, moved: false }, publish: null };

    if ((await findStartedTasks(tx, { companyUuid, projectUuid: current.projectUuid }, [{ uuid: taskUuid, status: current.status }])).size) throw started([taskUuid]);
    const breaks = await orderBreaks(tx, sets, [taskUuid], to.position);
    if (breaks.length) throw orderError(breaks);
    if (from.taskUuids.every((uuid) => uuid === taskUuid)) throw emptied(from);
    if (to.isMerged) throw merged(to);

    await assertTaskPullRequestsRemain(tx, auth, { uuid: taskUuid, proposalUuid: proposal.uuid, taskSetUuid: from.uuid }, to.uuid);
    await tx.task.update({ where: { uuid: taskUuid }, data: { taskSetUuid: to.uuid } });
    const activity = await createActivityInTx(tx, {
      companyUuid, projectUuid: current.projectUuid, targetType: "task", targetUuid: taskUuid,
      actorType: auth.type, actorUuid: auth.actorUuid, action: "task_set_changed", value: { from: result.from, to: result.to },
    });
    return { move: { ...result, moved: true }, publish: activity.publish };
  });
  if (publish) {
    publish();
    eventBus.emitChange({ companyUuid, projectUuid: task.projectUuid, entityType: "task", entityUuid: taskUuid, action: "updated" });
    startSetRefresh(proposal.uuid);
    const ideaUuid = directIdeaUuidOfProposal(proposal);
    if (ideaUuid) startReviewRefresh(ideaUuid, { type: auth.type, actorUuid: auth.actorUuid, tasks: [{ uuid: taskUuid, taskSetUuid: move.from.uuid }] });
  }
  return move;
}

// ===== A new task and a new dependency =====

/**
 * The set of a new task, checked. In a proposal with sets every task names its set, except a design task, which is in none.
 * A set that is finished and merged takes no new task, unless it is the last one: a proposal whose sets are all merged could
 * otherwise get no follow-up task, and no new set either, because a request names existing tasks. The delivery service gives
 * such a task a pull request of its own in every repository where the set's pull request is merged.
 * Call it in the transaction that creates the task. `known`: the sets that this transaction has loaded, by proposal. A new task
 * changes no answer here: it makes a set unfinished, and a finished and merged set that is not the last one took no task anyway.
 */
export async function setOfNewTask(
  tx: Db,
  { companyUuid, proposalUuid, isDesign, taskSetUuid }: { companyUuid: string; proposalUuid?: string | null; isDesign?: boolean; taskSetUuid?: string | null },
  known?: KnownSets,
): Promise<string | null> {
  if (!proposalUuid || isDesign) {
    if (taskSetUuid) throw invalid(isDesign ? "A design task is in no set" : "Only a task of a proposal can be in a set");
    return null;
  }
  // An approved request for the first sets of this proposal waits here, or this task does: it can't end up without a set.
  let sets = known?.get(proposalUuid);
  if (!sets) {
    await lockSets(tx, proposalUuid);
    sets = await loadSetsForChange(tx, companyUuid, proposalUuid);
    known?.set(proposalUuid, sets);
  }
  if (!sets.length) {
    if (taskSetUuid) throw invalid("This proposal has no sets, so leave taskSetUuid out");
    return null;
  }
  if (!taskSetUuid) {
    throw new ApiError("TASK_SET_REQUIRED", "This proposal has sets, so every new task names its set with taskSetUuid. chorus_get_proposal lists the sets", 422);
  }
  const set = sets.find(({ uuid }) => uuid === taskSetUuid);
  if (!set) throw invalid("taskSetUuid is not a set of this proposal. chorus_get_proposal lists its sets");
  if (set.isMerged && set !== sets[sets.length - 1]) throw merged(set);
  return set.uuid;
}

/** Refuses a new dependency on a task in a later set of the same proposal. Call it in the transaction that saves the dependency. */
export async function assertDependencyOrder(tx: Db, companyUuid: string, proposalUuid: string, taskUuid: string, dependsOnUuid: string): Promise<void> {
  await lockSets(tx, proposalUuid);
  const tasks = await tx.task.findMany({ where: { companyUuid, proposalUuid, uuid: { in: [taskUuid, dependsOnUuid] }, taskSetUuid: { not: null } }, select: { uuid: true, taskSetUuid: true } });
  if (tasks.length < 2) return;
  const sets = await tx.taskSet.findMany({ where: { companyUuid, proposalUuid, status: "active", uuid: { in: tasks.map((task) => task.taskSetUuid!) } }, select: { uuid: true, position: true } });
  const positionOf = (uuid: string) => sets.find((set) => set.uuid === tasks.find((task) => task.uuid === uuid)!.taskSetUuid)?.position;
  const [own, other] = [positionOf(taskUuid), positionOf(dependsOnUuid)];
  if (own !== undefined && other !== undefined && other > own) throw orderError([{ taskUuid, dependsOnUuid }]);
}

// ===== Asking for a new set =====

export interface TaskSetView {
  uuid: string;
  status: "active" | "proposed" | "declined";
  /** null until a person approved the set: a requested set has no final position. */
  position: number | null;
  title: string;
  reason: string | null;
  /** The tasks in an active set. For a requested or declined set: the tasks that were asked for. */
  taskUuids: string[];
  approvalRequestUuid: string | null;
}

const plannedTasks = (set: Pick<TaskSet, "plannedTaskUuids">): string[] =>
  (Array.isArray(set.plannedTaskUuids) ? set.plannedTaskUuids.filter((uuid): uuid is string => typeof uuid === "string") : []);

function viewOf(set: TaskSet, taskUuids: string[]): TaskSetView {
  const { uuid, title, reason, approvalRequestUuid } = set;
  const status = set.status as TaskSetView["status"];
  return { uuid, status, position: status === "active" ? set.position : null, title, reason, taskUuids, approvalRequestUuid };
}

/** Every set of a proposal after approval: the active ones in order, then the requested and declined ones, oldest first. */
export async function listTaskSets(companyUuid: string, proposalUuid: string): Promise<TaskSetView[]> {
  const sets = await prisma.taskSet.findMany({ where: { companyUuid, proposalUuid }, orderBy: [{ position: "asc" }, { createdAt: "asc" }, { uuid: "asc" }] });
  if (!sets.length) return [];
  const tasks = await prisma.task.findMany({
    where: { companyUuid, taskSetUuid: { in: sets.map(({ uuid }) => uuid) } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { uuid: true, taskSetUuid: true },
  });
  const views = sets.map((set) => viewOf(set, set.status === "active" ? tasks.filter((task) => task.taskSetUuid === set.uuid).map((task) => task.uuid) : plannedTasks(set)));
  return [...views.filter(({ status }) => status === "active"), ...views.filter(({ status }) => status !== "active")];
}

/** The active sets, or for a proposal without sets the first set that its tasks become when a new set is approved. */
async function setsNow(tx: Db, proposal: SetsProposal): Promise<CheckedSet[]> {
  const active = await loadSetsForChange(tx, proposal.companyUuid, proposal.uuid);
  if (active.length) return active;
  const tasks = await tx.task.findMany({ where: { companyUuid: proposal.companyUuid, proposalUuid: proposal.uuid, isDesign: false }, select: { uuid: true } });
  return [{ uuid: null, position: 1, title: proposal.title.slice(0, MAX_SET_TITLE), taskUuids: tasks.map(({ uuid }) => uuid), isMerged: false }];
}

interface SetPlan {
  sets: CheckedSet[];
  /** The position of the new set: always the last one. */
  position: number;
  /** The tasks that move into it. */
  moving: { uuid: string; projectUuid: string }[];
}

/**
 * Checks a new last set with these tasks against the rules, holding the proposal's set lock. `whenApproved`: a task that has
 * started since the request stays where it is and no longer counts, and only approved proposals of the idea count as having sets.
 */
async function planNewSet(tx: Db, proposal: SetsProposal, taskUuids: string[], whenApproved: boolean): Promise<SetPlan> {
  const { companyUuid } = proposal;
  if (proposal.status !== "approved") throw invalid("Only an approved proposal can get a new set this way. A draft proposal uses chorus_pm_set_task_sets");
  const ideaUuid = directIdeaUuidOfProposal(proposal);
  // The rule of `loadSets`: an idea in another project than the proposal counts as one without its own branch.
  if (!(ideaUuid && await branchOfIdea(tx, companyUuid, ideaUuid, proposal.projectUuid))) {
    throw invalid("The idea doesn't use its own feature branch, so a set would have no effect");
  }
  if (await otherProposalHasSets(tx, proposal, whenApproved ? ["approved"] : ["pending", "approved"])) {
    throw invalid("Another proposal of this idea already has sets. Only one proposal of an idea can have sets");
  }

  // Approving the first set of a proposal changes every task of it, so all are locked, not only the ones that move.
  const firstSet = whenApproved && !await tx.taskSet.count({ where: { companyUuid, proposalUuid: proposal.uuid, status: "active" } });
  // By uuid, the order in which every other path locks tasks, so that none of them can wait for this one in a circle.
  const locked = await tx.$queryRaw<{ uuid: string; status: string; projectUuid: string; isDesign: boolean }[]>`
    SELECT "uuid", "status", "projectUuid", "isDesign" FROM "Task"
    WHERE "companyUuid" = ${companyUuid} AND "proposalUuid" = ${proposal.uuid}
      ${firstSet ? Prisma.empty : Prisma.sql`AND "uuid" IN (${Prisma.join(taskUuids)})`}
    ORDER BY "uuid" FOR UPDATE`;
  const rows = locked.filter((row) => taskUuids.includes(row.uuid));
  if (!whenApproved) {
    const unknown = taskUuids.find((uuid) => !rows.some((row) => row.uuid === uuid));
    if (unknown) throw invalid(`Task "${unknown}" is not a task of this proposal`);
    const design = rows.find((row) => row.isDesign);
    if (design) throw invalid(`Task "${design.uuid}" is a design task, which is in no set`);
  }
  const candidates = rows.filter((row) => !row.isDesign);
  const startedUuids = await findStartedInProjects(tx, companyUuid, candidates);
  if (!whenApproved && startedUuids.size) throw started([...startedUuids]);
  const moving = candidates.filter((row) => !startedUuids.has(row.uuid));
  if (!moving.length) throw started([...startedUuids]);

  const sets = await setsNow(tx, proposal);
  if (sets.length >= MAX_TASK_SETS) throw invalid(`A proposal can have up to ${MAX_TASK_SETS} sets`);
  const movingUuids = moving.map(({ uuid }) => uuid);
  const left = sets.find((set) => set.taskUuids.length && set.taskUuids.every((uuid) => movingUuids.includes(uuid)));
  if (left) throw emptied(left);
  const position = sets[sets.length - 1].position + 1;
  const breaks = await orderBreaks(tx, sets, movingUuids, position);
  if (breaks.length) throw orderError(breaks);
  return { sets, position, moving };
}

export interface TaskSetRequestInput {
  proposalUuid: string;
  title: string;
  reason: string;
  taskUuids: string[];
}

export interface TaskSetRequestResult {
  taskSet: TaskSetView;
  request: ApprovalRequestView;
  /** true: the agent's open request with the same question was returned, with the set that it asked for then. */
  existing: boolean;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * Asks a person for a new last set with these tasks. Saves the requested set together with one approval request on the idea,
 * or neither, and changes no task: `applyTaskSetAnswer` does that when a person approves.
 */
export async function requestTaskSet(auth: AuthContext, input: TaskSetRequestInput): Promise<TaskSetRequestResult> {
  const { companyUuid } = auth;
  const title = oneLine(input.title ?? "");
  const reason = oneLine(input.reason ?? "");
  const taskUuids = [...new Set(input.taskUuids ?? [])];
  if (!title || title.length > MAX_SET_TITLE) throw invalid(`The title needs 1 to ${MAX_SET_TITLE} characters`);
  if (!reason || reason.length > MAX_SET_REASON) throw invalid(`The reason why the set can't share the earlier pull request needs 1 to ${MAX_SET_REASON} characters`);
  if (!taskUuids.length || taskUuids.length > MAX_REQUESTED_TASKS) throw invalid(`Name 1 to ${MAX_REQUESTED_TASKS} tasks for the set`);

  const proposal = await prisma.proposal.findFirst({ where: { uuid: input.proposalUuid, companyUuid }, select: proposalFields });
  if (!proposal) throw new ApiError("NOT_FOUND", "Proposal not found", 404);
  if (!await ownsIdea(prisma, auth, proposal)) throw new ApiError("FORBIDDEN", "Only the agent that the idea is assigned to can ask for a new set", 403);
  const ideaUuid = directIdeaUuidOfProposal(proposal)!;
  const tasks = await prisma.task.findMany({ where: { companyUuid, proposalUuid: proposal.uuid, uuid: { in: taskUuids } }, select: { uuid: true, title: true } });
  const activeSets = await prisma.taskSet.count({ where: { companyUuid, proposalUuid: proposal.uuid, status: "active" } });

  const lines = tasks.slice(0, 15).map((task) => `- ${cut(oneLine(task.title), 70)}`);
  const { request, existing } = await createRequest({
    companyUuid, actor: { type: "agent", uuid: auth.actorUuid }, targetType: "idea", targetUuid: ideaUuid,
    question: `Add the set "${title}" to the proposal "${cut(oneLine(proposal.title), 150)}"?`,
    options: [
      { id: TASK_SET_ANSWERS.approve, label: "Approve", description: `${PRODUCT_NAME} adds the set and moves into it the tasks that haven't started.` },
      { id: TASK_SET_ANSWERS.decline, label: "Decline", description: "Every task stays where it is." },
    ],
    details: [
      `**Why it can't share the earlier pull request:** ${reason}`,
      "",
      "It becomes the last set, with its own branch and pull request. Its tasks wait until the tasks before it are finished and their pull requests are merged.",
      ...(activeSets ? [] : ["This proposal has no sets yet, so its other tasks become set 1."]),
      "",
      `**Tasks that move into it (${taskUuids.length}):**`,
      ...lines,
      ...(tasks.length > lines.length ? [`- and ${tasks.length - lines.length} more`] : []),
    ].join("\n"),
    reference: TASK_SET_REFERENCE,
  }, async (tx, created) => {
    await lockSets(tx, proposal.uuid);
    const current = await tx.proposal.findFirst({ where: { uuid: proposal.uuid, companyUuid }, select: proposalFields });
    if (!current || !await ownsIdea(tx, auth, current)) throw changedMeanwhile();
    await planNewSet(tx, current, taskUuids, false);
    // The position is given when a person approves: other sets can be approved before this one.
    await tx.taskSet.create({ data: {
      companyUuid, proposalUuid: proposal.uuid, position: 0, title, reason, status: "proposed", plannedTaskUuids: taskUuids, approvalRequestUuid: created.uuid,
    } });
  });

  const set = await prisma.taskSet.findFirst({ where: { companyUuid, approvalRequestUuid: request.uuid } });
  if (!set) {
    // An open request with the same question that was raised without a set. Nothing was saved now.
    throw new ApiError("CONFLICT", `Your open approval request ${request.uuid} already asks this question but belongs to no set. Withdraw it, then ask again`, 409);
  }
  return { taskSet: viewOf(set, plannedTasks(set)), request, existing };
}

// ===== The answer =====

/**
 * Applies the answer to an approval request that asked for a new set: call it in the transaction that closes the request, with
 * the answer's ID, or null when the request was withdrawn. It finds its set by the request's stored UUID and does nothing for
 * any other request. Approving makes the set active as the last one and moves into it the planned tasks that haven't started;
 * a proposal without sets gets its other tasks as set 1. When no task is left to move, or the rules no longer hold, the set is
 * declined, as it is for any other answer. Returns what to call after the commit.
 *
 * Every query uses `tx`: the embedded database has one connection. It takes no project lock: the caller holds the idea's lock.
 * The caller has locked the request row. Every path locks a request before its set, also revoking a proposal and deleting an agent.
 */
export async function applyTaskSetAnswer(
  tx: Db, request: Pick<ApprovalRequest, "uuid" | "companyUuid" | "answeredByUuid">, optionId: string | null,
): Promise<(() => void) | null> {
  const { companyUuid } = request;
  const found = await tx.taskSet.findFirst({ where: { companyUuid, approvalRequestUuid: request.uuid, status: "proposed" }, select: { uuid: true, proposalUuid: true } });
  if (!found) return null;
  const approves = optionId === TASK_SET_ANSWERS.approve;
  // The ideas of an approved proposal don't change, so this read needs no lock.
  const proposal = await tx.proposal.findFirst({ where: { uuid: found.proposalUuid, companyUuid }, select: proposalFields });
  const ideaUuid = proposal && directIdeaUuidOfProposal(proposal);
  if (approves && ideaUuid) await lockSetsOfIdea(tx, ideaUuid);
  await lockSets(tx, found.proposalUuid);
  const set = await tx.taskSet.findFirst({ where: { uuid: found.uuid, status: "proposed" } });
  if (!set) return null;
  const decline = async () => {
    await tx.taskSet.update({ where: { uuid: set.uuid }, data: { status: "declined" } });
    return null;
  };
  if (!approves) return decline();

  const planned = plannedTasks(set);
  if (!proposal || !planned.length) return decline();
  let plan: SetPlan;
  try {
    plan = await planNewSet(tx, proposal, planned, true);
  } catch (error) {
    // Only a refusal of the rules. A failed query has ended the transaction and must stop the answer.
    if (!(error instanceof ApiError)) throw error;
    return decline();
  }

  const { sets, position, moving } = plan;
  const movingUuids = moving.map(({ uuid }) => uuid);
  if (sets[0].uuid === null) {
    const first = await tx.taskSet.create({ data: { companyUuid, proposalUuid: proposal.uuid, position: 1, title: sets[0].title, reason: null } });
    // Raw, so that a finished task keeps its `updatedAt`.
    await tx.$executeRaw`UPDATE "Task" SET "taskSetUuid" = ${first.uuid}
      WHERE "companyUuid" = ${companyUuid} AND "proposalUuid" = ${proposal.uuid} AND "isDesign" = false AND "taskSetUuid" IS NULL`;
    sets[0] = { ...sets[0], uuid: first.uuid };
    // The first sets of the proposal: from here on only a person switches the idea's own branch off. The answer holds the idea's row lock.
    await keepBranchForSets(tx, proposal, request.answeredByUuid ? "user" : undefined);
  }
  await tx.taskSet.update({ where: { uuid: set.uuid }, data: { status: "active", position, plannedTaskUuids: Prisma.DbNull } });
  await tx.task.updateMany({ where: { companyUuid, uuid: { in: movingUuids } }, data: { taskSetUuid: set.uuid } });

  const to = { uuid: set.uuid, position, title: set.title };
  const actor = request.answeredByUuid ? { actorType: "user", actorUuid: request.answeredByUuid } : { actorType: SYSTEM_ACTOR.type, actorUuid: SYSTEM_ACTOR.uuid };
  const publishes: (() => void)[] = [];
  const moved: { uuid: string; taskSetUuid: string | null }[] = [];
  for (const task of moving) {
    const from = sets.find(({ taskUuids }) => taskUuids.includes(task.uuid));
    moved.push({ uuid: task.uuid, taskSetUuid: from?.uuid ?? null });
    const { publish } = await createActivityInTx(tx, {
      companyUuid, projectUuid: task.projectUuid, targetType: "task", targetUuid: task.uuid, ...actor,
      action: "task_set_changed", value: { from: from?.uuid ? refOf({ ...from, uuid: from.uuid }) : null, to },
    });
    publishes.push(publish, () => eventBus.emitChange({ companyUuid, projectUuid: task.projectUuid, entityType: "task", entityUuid: task.uuid, action: "updated" }));
  }
  return () => {
    for (const publish of publishes) {
      try {
        publish();
      } catch (err) {
        log.error({ err, setUuid: set.uuid }, "New set saved, but a live update failed");
      }
    }
    startSetRefresh(proposal.uuid);
    if (ideaUuid) startReviewRefresh(ideaUuid, { type: actor.actorType, actorUuid: actor.actorUuid, tasks: moved });
  };
}
