// src/services/task.service.ts
// Task Service Layer (ARCHITECTURE.md §3.1 Service Layer)
// UUID-Based Architecture: All operations use UUIDs

import { insertActivities, insertActivity } from "@/lib/activity-write";
import { confirmDescriptionVisible } from "./description-mention-revision";
import { oneLine } from "@/lib/one-line";
import { prisma, TransactionClient } from "@/lib/prisma";
import { taskBlockSelect, type TaskBlockFields } from "./task-block-fields";
import { commitTaskBlockNotification, taskBlockNotification } from "./task-block-notification";
import { loadTaskBlocks } from "./task-block-view.service";
import type { TaskBlock } from "@/lib/task-block";
import { completionPatch, FINISHED_TASK_STATUSES, TASK_STATUS_TRANSITIONS } from "./task-completion";
import { lockProposalForLinkedWrite } from "./proposal-write-lock";
import { hasTaskStarted, lockResearchProject, EXECUTED_TASK_STATUSES, type ResearchDb } from "@/services/research-eligibility.service";
import { formatAssigneeComplete, formatCreatedBy, batchResolveActorIdentities, batchFormatCreatedBy, batchResolveAssignmentActors, resolveAssigneeAgentUuid, type AssigneeInstanceInfo } from "@/lib/uuid-resolver";
import type { Prisma, Task } from "@/generated/prisma/client";
import { eventBus } from "@/lib/event-bus";
import { AlreadyClaimedError, NotClaimedError, isPrismaNotFound } from "@/lib/errors";
import { ApiError } from "@/lib/api-handler";
import { fixIdeaFeatureBranches, inputUuidsOf, lockIdeasToFix } from "@/services/idea-feature-branch.service";
import { assertTaskStoryPoints } from "./task-story-points-guard";
import { assertText } from "./text-field-guard";
import { hasPermission, isAgent } from "@/lib/auth";
import { heldTaskUuids } from "./human-gates.service";
import { assertNoOpenRound } from "@/services/question-round-gate";
import { hasUnattributedOpenItems, lockLiveAgent, moveOpenQuestions, retiredInstanceOwner, tryLockLiveAgent, withdrawOpenQuestions } from "@/services/task-owner-change";
import { getReviewWarningInTx, type ReviewWarning } from "./review-status.service";
import { UnmetCriteriaError } from "@/services/unmet-criteria-error";
import { assertDependencyOrder, setOfNewTask, type KnownSets } from "@/services/task-set-change.service";
import { assertTaskPullRequestsRemain, findWaitingSet, findWaitingTasks, type WaitingSet } from "@/services/task-set.service";
import { startReviewRefreshOfTasks } from "@/services/pull-request-review-notice.service";
import { startSetRefresh } from "@/services/task-set-notice.service";
import { TaskSetWaitingError } from "@/services/task-set-waiting-error";
import { TaskStartBlockedError } from "@/services/unresolved-dependencies-error";
import { EditConflictError, TaskStatusChangedError, assertLoaded } from "@/services/edit-conflict-error";
import { canActorAccessProject, computeProjectAccess, requireProjectAccess, type ProjectAccessClient } from "@/services/project-access.service";
import { batchCommentCounts } from "@/services/comment.service";
import * as mentionService from "@/services/mention.service";
import * as activityService from "@/services/activity.service";
import { visibleLinkProjects, withoutProject } from "@/services/task-link-access.service";
import { prepareWaitingTaskRefresh } from "@/services/waiting-task-refresh.service";
import { assigneeForViewer, assigneeWithInstance, loadAssigneeInstances } from "@/services/assignee-access.service";
import { HIDDEN_TASK_LINK, isHiddenTaskLink, TASK_IDEA_LINK_CROSS_PROJECT_MESSAGE, type HiddenTaskLink } from "@/lib/task-links";
import type { AuthContext } from "@/types/auth";
import logger from "@/lib/logger";
import {
  ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE,
  ACCEPTANCE_CRITERIA_SHAPE_MESSAGE,
  MAX_CRITERIA_PER_CREATE,
  MAX_CRITERIA_PER_WRITE,
  MAX_CRITERION_DESCRIPTION_LENGTH,
  MAX_CRITERION_EVIDENCE_LENGTH,
  MAX_TASKS_PER_CREATE,
  areAcceptanceCriteriaItems,
  normalizeAcceptanceCriteria,
  type AcceptanceCriteriaItemInput,
  type NormalizedAcceptanceCriteriaItem,
} from "@/lib/acceptance-criteria";

// ===== Type Definitions =====

export interface TaskListParams {
  companyUuid: string;
  projectUuid: string;
  skip: number;
  take: number;
  status?: string;
  priority?: string;
  proposalUuids?: string[];
  ideaUuid?: string;  // Filter to Quick Tasks directly linked to this Idea
  viewer: AuthContext;  // Decides which linked tasks are shown
}

export interface TaskCreateParams {
  companyUuid: string;
  projectUuid: string;
  title: string;
  description?: string | null;
  priority?: string;
  storyPoints?: number | null;
  isDeploy?: boolean;
  isDesign?: boolean;  // Design task of a proposal; cannot change after creation
  acceptanceCriteria?: string | null;  // acceptance criteria
  proposalUuid?: string | null;
  expectedProposalStatus?: string;
  ideaUuid?: string | null;  // Direct Idea link (Quick Tasks only; see assertValidTaskIdeaLink)
  taskSetUuid?: string | null;  // Required for a task of a proposal that has sets, except a design task
  createdByUuid: string;
  viewer?: AuthContext;  // Required when creating a direct Idea link.
}

export interface TaskClaimParams {
  taskUuid: string;
  companyUuid: string;
  assigneeType: string;
  assigneeUuid: string;
  assignedByType?: "user" | "agent" | null;
  assignedByUuid?: string | null;
  // Optional durable AgentInstance override pin (add-agent-instance-addressing).
  // When provided, the TASK ROW carries its own pin via the polymorphic assignee:
  // it is persisted as assigneeType="agent_instance", assigneeUuid=<instance uuid>
  // (overriding the `assigneeType`/`assigneeUuid` passed in). The instance must
  // belong to `companyUuid`, else the call is rejected. When omitted/null the
  // task has no override (assigneeType="agent") and its wake-time instance is
  // inherited from the root idea or its own idea by the wake path (T6) — not resolved here.
  instanceUuid?: string | null;
  cwdSource?: string | null;
  cwdHost?: string | null;
  runtimeCwd?: string | null;
  /** Who gets the returned task. Without it, a pinned assignee is returned as a plain agent. */
  viewer?: AuthContext;
}

export interface TaskUpdateParams {
  title?: string;
  description?: string | null;
  status?: string;
  priority?: string;
  storyPoints?: number | null;
  isDeploy?: boolean;
  acceptanceCriteria?: string | null;  // acceptance criteria
  ideaUuid?: string | null;  // Set / change / clear the direct Idea link (Quick Tasks only)
}

/** One criterion as an edit form loaded it. A new mark sets a new time, and new criteria get new UUIDs. */
export interface LoadedCriterion {
  uuid: string;
  description: string;
  required: boolean;
  status: string;
  devStatus: string;
  markedAt: string | null;
  devMarkedAt: string | null;
}

/**
 * What an edit form loaded. A change to one of these is saved only while the task still stores the loaded value.
 * A value that is left out is not compared.
 */
export interface LoadedTask {
  title?: string;
  description?: string | null;
  criteria?: LoadedCriterion[];
}

/** Changes saved in the same transaction as the task's fields and status. */
export interface TaskEdit {
  /** Replaces the task's acceptance criteria, which discards their marks. */
  criteria?: AcceptanceCriteriaItemInput[];
  loaded?: LoadedTask;
  moveToTodo?: boolean;
  releaseAssignee?: Omit<AssigneeColumns, "companyUuid">;
  /** The version of the submitted task viewed in Pending. */
  pendingSendBackVersion?: string;
}

// Dependency summary info
export interface TaskDependencyInfo {
  uuid: string;
  title: string;
  status: string;
}

export type TaskLink = TaskDependencyInfo | HiddenTaskLink;

// `from` depends on `to`
export type TaskGraphEdge = { from: string; to: string } | ({ from: string } & HiddenTaskLink);

// API response format
export interface AcceptanceCriterionResponse {
  uuid: string;
  description: string;
  required: boolean;
  devStatus: string;  // pending | passed | failed
  devEvidence: string | null;
  devMarkedByType: string | null;
  devMarkedBy: string | null;
  devMarkedAt: string | null;
  status: string;  // pending | passed | failed
  evidence: string | null;
  markedByType: string | null;
  markedBy: string | null;
  markedAt: string | null;
  sortOrder: number;
}

export interface AcceptanceSummary {
  total: number;
  required: number;
  passed: number;
  failed: number;
  pending: number;
  requiredPassed: number;
  requiredFailed: number;
  requiredPending: number;
}

export interface TaskResponse {
  block: TaskBlock | null;
  reviewWarning?: ReviewWarning;
  needsAssignee?: true;
  openItemsPreserved?: true;
  uuid: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  storyPoints: number | null;
  isDeploy: boolean;
  isDesign: boolean;
  acceptanceCriteria: string | null;  // acceptance criteria (Markdown, legacy)
  acceptanceCriteriaItems: AcceptanceCriterionResponse[];
  acceptanceStatus: string;  // not_started | in_progress | passed | failed
  acceptanceSummary: AcceptanceSummary;
  assignee: {
    type: string;
    uuid: string;
    name: string;
    avatarSeed?: string | null;
    assignedAt: string | null;
    assignedBy: { type: string; uuid: string; name: string; avatarSeed?: string | null } | null;
    // Present only when type === "agent_instance": the pinned (host, cwd) place +
    // owning agent uuid, so the UI can render the instance and gate ownership.
    instance?: AssigneeInstanceInfo;
  } | null;
  proposalUuid: string | null;
  ideaUuid: string | null;  // Direct Idea link (Quick Tasks); null for proposal tasks / unlinked
  project?: { uuid: string; name: string };
  createdBy: { type: string; uuid: string; name: string; avatarSeed?: string | null } | null;
  dependsOn: TaskLink[];
  dependedBy: TaskLink[];
  commentCount: number;
  createdAt: string;
  updatedAt: string;
}

export { TASK_STATUS_TRANSITIONS };

// Validate whether a status transition is valid
export function isValidTaskStatusTransition(from: string, to: string): boolean {
  const allowed = TASK_STATUS_TRANSITIONS[from] || [];
  return allowed.includes(to);
}

// ===== Acceptance Criteria Helpers =====

const emptySummary: AcceptanceSummary = {
  total: 0, required: 0, passed: 0, failed: 0, pending: 0,
  requiredPassed: 0, requiredFailed: 0, requiredPending: 0,
};

export function computeAcceptanceStatus(
  items: Array<{ required: boolean; status: string }>,
): { status: string; summary: AcceptanceSummary } {
  if (items.length === 0) {
    return { status: "not_started", summary: { ...emptySummary } };
  }

  const summary: AcceptanceSummary = { ...emptySummary, total: items.length };
  for (const item of items) {
    if (item.required) summary.required++;
    if (item.status === "passed") {
      summary.passed++;
      if (item.required) summary.requiredPassed++;
    } else if (item.status === "failed") {
      summary.failed++;
      if (item.required) summary.requiredFailed++;
    } else {
      summary.pending++;
      if (item.required) summary.requiredPending++;
    }
  }

  if (summary.requiredFailed > 0) return { status: "failed", summary };
  if (summary.requiredPassed === summary.required && summary.required > 0) return { status: "passed", summary };
  if (summary.passed > 0 || summary.failed > 0) return { status: "in_progress", summary };
  return { status: "not_started", summary };
}

function formatCriterionResponse(
  c: { uuid: string; description: string; required: boolean; devStatus: string; devEvidence: string | null; devMarkedByType: string | null; devMarkedBy: string | null; devMarkedAt: Date | null; status: string; evidence: string | null; markedByType: string | null; markedBy: string | null; markedAt: Date | null; sortOrder: number },
): AcceptanceCriterionResponse {
  return {
    uuid: c.uuid,
    description: c.description,
    required: c.required,
    devStatus: c.devStatus,
    devEvidence: c.devEvidence,
    devMarkedByType: c.devMarkedByType,
    devMarkedBy: c.devMarkedBy,
    devMarkedAt: c.devMarkedAt?.toISOString() ?? null,
    status: c.status,
    evidence: c.evidence,
    markedByType: c.markedByType,
    markedBy: c.markedBy,
    markedAt: c.markedAt?.toISOString() ?? null,
    sortOrder: c.sortOrder,
  };
}

// ===== Assignment access (add-private-project-access, D4 "Assignment") =====

export const ASSIGNEE_ACCESS_DENIED_MESSAGE = "Assignee does not have access to this project";

// Thrown when an idea/task would be assigned to an actor without `editor`
// access to its project. An ApiError (403 FORBIDDEN) so withErrorHandler
// surfaces it on REST; MCP tools surface the message as an isError result.
//
// `details` (optional) is surfaced as `error.details` by withErrorHandler — the
// cascade move uses it to report `{ blockedAssignees }` (fix-idea-move-dangling-assignee D2).
export class AssigneeAccessError extends ApiError {
  constructor(message = ASSIGNEE_ACCESS_DENIED_MESSAGE, details?: unknown) {
    super("FORBIDDEN", message, 403, details);
    this.name = "AssigneeAccessError";
  }
}

// The access actor behind a stored assignee, plus its display name.
export interface LiveAssignee {
  type: "user" | "agent";
  uuid: string;
  name: string | null;
}

export type AssigneeLookupClient = Pick<typeof prisma, "user" | "agent" | "agentInstance">;

// Resolve a stored (polymorphic) assignee to the actor whose project access
// decides it — `agent_instance` maps to its agent. Returns null when the
// assignee is DANGLING: no User / Agent / AgentInstance row in the company, the
// instance's agent row is gone, or the type is unknown. Used by the cascade
// move, which treats a dangling assignee as unassigned for the access check
// only (fix-idea-move-dangling-assignee D1). Claim/assign keep rejecting a
// non-existent assignee via assertAssigneeProjectAccess.
export async function resolveLiveAssignee(
  companyUuid: string,
  assignee: { type: string; uuid: string },
  client: AssigneeLookupClient = prisma,
): Promise<LiveAssignee | null> {
  if (assignee.type === "user") {
    const user = await client.user.findFirst({
      where: { uuid: assignee.uuid, companyUuid },
      select: { name: true },
    });
    return user ? { type: "user", uuid: assignee.uuid, name: user.name ?? null } : null;
  }
  let agentUuid: string;
  if (assignee.type === "agent") {
    agentUuid = assignee.uuid;
  } else if (assignee.type === "agent_instance") {
    const instance = await client.agentInstance.findFirst({
      where: { uuid: assignee.uuid, companyUuid },
      select: { agentUuid: true },
    });
    if (!instance) return null;
    agentUuid = instance.agentUuid;
  } else {
    return null;
  }
  const agent = await client.agent.findFirst({
    where: { uuid: agentUuid, companyUuid },
    select: { name: true },
  });
  return agent ? { type: "agent", uuid: agentUuid, name: agent.name } : null;
}

type AssigneeColumns = { companyUuid: string; assigneeType: string | null; assigneeUuid: string | null };

const CLEAR_TASK_ASSIGNEE = {
  assigneeType: null,
  assigneeUuid: null,
  cwdSource: null,
  cwdHost: null,
  runtimeCwd: null,
  assignmentActivityUuid: null,
  assignedAt: null,
  assignedByType: null,
  assignedByUuid: null,
};

function sameAssignee(a: Omit<AssigneeColumns, "companyUuid">, b: Omit<AssigneeColumns, "companyUuid">): boolean {
  return a.assigneeType === b.assigneeType && a.assigneeUuid === b.assigneeUuid;
}

async function assertReleaseAssignee(
  tx: ResearchDb, held: AssigneeColumns, checked: Omit<AssigneeColumns, "companyUuid">,
): Promise<void> {
  if (sameAssignee(held, checked)) return;
  const owner = await liveAssigneeOf(held, tx);
  const expected = await liveAssigneeOf({ ...checked, companyUuid: held.companyUuid }, tx);
  if (!owner || owner.type !== expected?.type || owner.uuid !== expected.uuid) {
    throw new ApiError("CONFLICT", "The task has a new owner, so it was not released. Refresh and try again.", 409);
  }
}

/** Returns whether open items may need manual review because the owner could not be identified. */
async function withdrawTaskOwnerQuestions(tx: ResearchDb, task: AssigneeColumns & { uuid: string }): Promise<boolean> {
  const { assigneeType, assigneeUuid } = task;
  if (!assigneeUuid) return false;
  if (assigneeType === "user" || assigneeType === "agent") {
    await withdrawOpenQuestions(tx, task, { type: assigneeType, uuid: assigneeUuid });
  } else if (assigneeType === "agent_instance") {
    const instance = await tx.agentInstance.findFirst({
      where: { companyUuid: task.companyUuid, uuid: assigneeUuid },
      select: { agentUuid: true },
    });
    const agentUuid = instance?.agentUuid ?? await retiredInstanceOwner(tx, task, assigneeUuid);
    if (!agentUuid) return hasUnattributedOpenItems(tx, task);
    await withdrawOpenQuestions(tx, task, { type: "agent", uuid: agentUuid });
  }
  return false;
}

/** The person or agent behind a task's stored assignee; null when the task has none or it no longer exists. */
export async function liveAssigneeOf(task: AssigneeColumns, client: AssigneeLookupClient = prisma): Promise<LiveAssignee | null> {
  if (!task.assigneeType || !task.assigneeUuid) return null;
  return resolveLiveAssignee(task.companyUuid, { type: task.assigneeType, uuid: task.assigneeUuid }, client);
}

// Reject an assignment unless the ASSIGNEE (not the caller) has `editor`
// access to the project. Users by membership, agents via their owner (ownerless
// agents only on public projects), agent_instance via its agent. Public
// projects floor every company actor at editor, so behaviour there is unchanged.
export async function assertAssigneeProjectAccess(
  companyUuid: string,
  assignee: { type: string; uuid: string },
  projectUuid: string,
  db: ProjectAccessClient & Pick<typeof prisma, "agent" | "agentInstance"> = prisma,
): Promise<void> {
  // A public project's editor floor is not proof that this is a live user.
  // Keep historical resolution separate from eligibility for a new assignment.
  if (assignee.type === "user") {
    const user = await db.user.findFirst({
      where: { uuid: assignee.uuid, companyUuid, status: "active", deletedAt: null },
      select: { uuid: true },
    });
    if (!user) throw new AssigneeAccessError();
  }
  let actor = assignee;
  if (assignee.type === "agent_instance") {
    const instance = await db.agentInstance.findFirst({
      where: { uuid: assignee.uuid, companyUuid },
      select: { agentUuid: true },
    });
    if (!instance) throw new AssigneeAccessError();
    actor = { type: "agent", uuid: instance.agentUuid };
  }
  if (actor.type === "agent") {
    const builtIn = await db.agent.findFirst({
      where: { uuid: actor.uuid, companyUuid },
      select: { builtInKind: true },
    });
    if (builtIn?.builtInKind) throw new AssigneeAccessError();
  }
  const allowed = await canActorAccessProject(companyUuid, actor, projectUuid, "editor", db);
  if (!allowed) throw new AssigneeAccessError();
}

// ===== Internal Helper Functions =====

/** The assignee columns of a task or an idea. A pin must be one of the assigned agent's own instances; `requirePinnableInstance` checks the caller first. */
export async function resolveAssigneeFields(
  companyUuid: string,
  assigneeType: string,
  assigneeUuid: string,
  instanceUuid: string | null | undefined,
  db: Pick<typeof prisma, "agentInstance">,
): Promise<{ assigneeType: string; assigneeUuid: string; accessActor: { type: string; uuid: string } }> {
  if (!instanceUuid) {
    return { assigneeType, assigneeUuid, accessActor: { type: assigneeType, uuid: assigneeUuid } };
  }
  const instance = await db.agentInstance.findFirst({
    where: { uuid: instanceUuid, companyUuid, agentUuid: assigneeUuid },
    select: { uuid: true, agentUuid: true },
  });
  if (!instance) {
    throw new Error("Agent instance not found");
  }
  // Project access for a pinned instance is decided by the agent it belongs to.
  return {
    assigneeType: "agent_instance",
    assigneeUuid: instance.uuid,
    accessActor: { type: "agent", uuid: instance.agentUuid },
  };
}

export function normalizeAssignmentProvenance(
  assignedByType?: "user" | "agent" | null,
  assignedByUuid?: string | null,
): {
  assignedByType?: "user" | "agent";
  assignedByUuid?: string;
} {
  if (!assignedByType && !assignedByUuid) {
    return {};
  }
  if (!assignedByType || !assignedByUuid) {
    throw new Error("Assignment provenance type and UUID must be provided together");
  }
  return { assignedByType, assignedByUuid };
}

type RawLinkedTask = { uuid: string; title: string; status: string; projectUuid: string };
type RawTaskLinks = {
  projectUuid?: string;
  dependsOn?: Array<{ dependsOn: RawLinkedTask }>;
  dependedBy?: Array<{ task: RawLinkedTask }>;
};

// Formats both directions of each task's links. A null viewer sees only links inside the tasks' own projects.
async function linkFormatter(viewer: AuthContext | null, tasks: RawTaskLinks[]) {
  const dependsOn = (task: RawTaskLinks) => (task.dependsOn ?? []).map((d) => d.dependsOn);
  const dependedBy = (task: RawTaskLinks) => (task.dependedBy ?? []).map((d) => d.task);
  const visible = await visibleLinkProjects(
    viewer,
    tasks.map((task) => task.projectUuid),
    tasks.flatMap((task) => [...dependsOn(task), ...dependedBy(task)]).map((link) => link.projectUuid),
  );
  const format = (link: RawLinkedTask): TaskLink => visible.has(link.projectUuid)
    ? { uuid: link.uuid, title: link.title, status: link.status }
    : HIDDEN_TASK_LINK;
  return (task: RawTaskLinks): { dependsOn: TaskLink[]; dependedBy: TaskLink[] } => ({
    dependsOn: dependsOn(task).map(format),
    dependedBy: dependedBy(task).map(format),
  });
}

type RawTask = TaskBlockFields & {
  companyUuid: string;
  projectUuid?: string;
  uuid: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  storyPoints: number | null;
  isDeploy: boolean;
  isDesign: boolean;
  acceptanceCriteria: string | null;
  assigneeType: string | null;
  assigneeUuid: string | null;
  assignedAt: Date | null;
  assignedByType: string | null;
  assignedByUuid: string | null;
  proposalUuid: string | null;
  ideaUuid?: string | null;
  createdByUuid: string;
  createdAt: Date;
  updatedAt: Date;
  project?: { uuid: string; name: string };
  dependsOn?: Array<{ dependsOn: RawLinkedTask }>;
  dependedBy?: Array<{ task: RawLinkedTask }>;
  acceptanceCriteriaItems?: Array<{ uuid: string; description: string; required: boolean; devStatus: string; devEvidence: string | null; devMarkedByType: string | null; devMarkedBy: string | null; devMarkedAt: Date | null; status: string; evidence: string | null; markedByType: string | null; markedBy: string | null; markedAt: Date | null; sortOrder: number }>;
};

// Format a single Task into API response format
export async function formatTaskResponse(
  task: RawTask,
  commentCount: number = 0,
  viewer: AuthContext | null = null,
): Promise<TaskResponse> {
  const [assignee, instances, createdBy, linksOf, blockOf] = await Promise.all([
    formatAssigneeComplete(
      task.assigneeType,
      task.assigneeUuid,
      task.assignedAt,
      task.assignedByUuid,
      task.assignedByType,
      task.companyUuid,
    ),
    loadAssigneeInstances(task.companyUuid, viewer, [task]),
    formatCreatedBy(task.createdByUuid, undefined, task.companyUuid),
    linkFormatter(viewer, [task]),
    loadTaskBlocks(prisma, task.companyUuid, [task]),
  ]);

  const { dependsOn, dependedBy } = linksOf(task);

  const criteriaItems = (task.acceptanceCriteriaItems || []).map(formatCriterionResponse);
  const { status: acceptanceStatus, summary: acceptanceSummary } = computeAcceptanceStatus(
    task.acceptanceCriteriaItems || [],
  );

  return {
    uuid: task.uuid,
    block: blockOf(task),
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    storyPoints: task.storyPoints,
    isDeploy: task.isDeploy,
    isDesign: task.isDesign,
    acceptanceCriteria: task.acceptanceCriteria,
    acceptanceCriteriaItems: criteriaItems,
    acceptanceStatus,
    acceptanceSummary,
    assignee: assigneeWithInstance(assignee, instances),
    proposalUuid: task.proposalUuid,
    ideaUuid: task.ideaUuid ?? null,
    ...(task.project && { project: task.project }),
    createdBy,
    dependsOn,
    dependedBy,
    commentCount,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
  };
}

// Batch format multiple tasks with bounded queries instead of per-task lookups.
async function formatTaskResponsesBatch(
  tasks: RawTask[],
  commentCounts: Record<string, number>,
  viewer: AuthContext | null = null,
): Promise<TaskResponse[]> {
  if (tasks.length === 0) return [];

  // Collect all unique actors for batch resolution
  const actors: Array<{ type: string; uuid: string }> = [];
  const createdByUuids: string[] = [];

  for (const task of tasks) {
    if (task.assigneeType && task.assigneeUuid) {
      actors.push({ type: task.assigneeType, uuid: task.assigneeUuid });
    }
    createdByUuids.push(task.createdByUuid);
  }

  // Batch queries instead of N * (3-5) individual queries
  const [actorNames, createdByMap, instances, assignedByActors, linksOf, blockOf] = await Promise.all([
    batchResolveActorIdentities(tasks[0].companyUuid, actors),
    batchFormatCreatedBy(createdByUuids, tasks[0].companyUuid),
    loadAssigneeInstances(tasks[0].companyUuid, viewer, tasks),
    batchResolveAssignmentActors(
      tasks[0].companyUuid,
      tasks.map((task) => ({
        assignedByType: task.assignedByType,
        assignedByUuid: task.assignedByUuid,
      })),
    ),
    linkFormatter(viewer, tasks),
    loadTaskBlocks(prisma, tasks[0].companyUuid, tasks),
  ]);

  // Build responses synchronously from lookup maps
  return tasks.map((task, taskIndex) => {
    let assignee: TaskResponse["assignee"] = null;
    if (task.assigneeType && task.assigneeUuid) {
      const identity = actorNames.get(`${task.assigneeType}:${task.assigneeUuid}`);
      if (identity) {
        const assignedBy = assignedByActors[taskIndex];
        assignee = assigneeWithInstance({
          ...identity,
          assignedAt: task.assignedAt?.toISOString() ?? null,
          assignedBy,
        }, instances);
      }
    }

    const createdBy = createdByMap.get(task.createdByUuid) ?? null;

    const { dependsOn, dependedBy } = linksOf(task);

    const criteriaItems = (task.acceptanceCriteriaItems || []).map(formatCriterionResponse);
    const { status: acceptanceStatus, summary: acceptanceSummary } = computeAcceptanceStatus(
      task.acceptanceCriteriaItems || [],
    );

    return {
      uuid: task.uuid,
      block: blockOf(task),
      title: task.title,
      description: task.description,
      status: task.status,
      priority: task.priority,
      storyPoints: task.storyPoints,
      isDeploy: task.isDeploy,
      isDesign: task.isDesign,
      acceptanceCriteria: task.acceptanceCriteria,
      acceptanceCriteriaItems: criteriaItems,
      acceptanceStatus,
      acceptanceSummary,
      assignee,
      proposalUuid: task.proposalUuid,
      ideaUuid: task.ideaUuid ?? null,
      ...(task.project && { project: task.project }),
      createdBy,
      dependsOn,
      dependedBy,
      commentCount: commentCounts[task.uuid] ?? 0,
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
    };
  });
}

// ===== Dependency relation include template =====

const dependencyInclude = {
  dependsOn: {
    select: {
      dependsOn: { select: { uuid: true, title: true, status: true, projectUuid: true } },
    },
  },
  dependedBy: {
    select: {
      task: { select: { uuid: true, title: true, status: true, projectUuid: true } },
    },
  },
  acceptanceCriteriaItems: {
    orderBy: { sortOrder: "asc" as const },
  },
} as const;

const taskListSelect = {
  uuid: true,
  projectUuid: true,
  title: true,
  description: true,
  status: true,
  priority: true,
  storyPoints: true,
  isDeploy: true,
  isDesign: true,
  acceptanceCriteria: true,
  companyUuid: true,
  assigneeType: true,
  assigneeUuid: true,
  assignedAt: true,
  assignedByType: true,
  assignedByUuid: true,
  proposalUuid: true,
  ideaUuid: true,
  createdByUuid: true,
  createdAt: true,
  updatedAt: true,
  ...dependencyInclude,
  ...taskBlockSelect,
} as const;

// ===== Service Methods =====

// List tasks query
export async function listTasks({
  companyUuid,
  projectUuid,
  skip,
  take,
  status,
  priority,
  proposalUuids,
  ideaUuid,
  viewer,
}: TaskListParams): Promise<{ tasks: TaskResponse[]; total: number }> {
  const where = {
    projectUuid,
    companyUuid,
    ...(status && { status }),
    ...(priority && { priority }),
    ...(proposalUuids && proposalUuids.length > 0 && { proposalUuid: { in: proposalUuids } }),
    ...(ideaUuid && { ideaUuid }),
  };

  const [rawTasks, total] = await Promise.all([
    prisma.task.findMany({
      where,
      skip,
      take,
      orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
      select: taskListSelect,
    }),
    prisma.task.count({ where }),
  ]);

  // Batch-fetch comment counts for all tasks in one query
  const commentCounts = await batchCommentCounts(
    companyUuid,
    "task",
    rawTasks.map((t) => t.uuid),
  );

  // Batch format: 2 queries total instead of N * (3-4)
  const tasks = await formatTaskResponsesBatch(rawTasks, commentCounts, viewer);
  return { tasks, total };
}

export type BoardScope = { proposalUuids: string[]; ideaUuid: string | null } | null;

export interface BoardTasks {
  tasks: TaskResponse[];
  hiddenDoneCount: number;
  doneVisibleDays: number;
}

export async function listBoardTasks({
  companyUuid,
  projectUuid,
  scope,
  viewer,
}: {
  companyUuid: string;
  projectUuid: string;
  scope: BoardScope;
  viewer: AuthContext;
}): Promise<BoardTasks> {
  const projectWhere = { companyUuid, projectUuid };
  const where = scope ? {
    ...projectWhere,
    OR: [
      ...(scope.proposalUuids.length ? [{ proposalUuid: { in: scope.proposalUuids } }] : []),
      ...(scope.ideaUuid ? [{ ideaUuid: scope.ideaUuid }] : []),
    ],
  } : projectWhere;

  // The active rows, visible finished rows, and count must see the same status
  // snapshot when a task is completed or reopened during this read.
  const { rawTasks, hiddenDoneCount, doneVisibleDays } = await prisma.$transaction(async (tx) => {
    const project = await tx.project.findFirst({
      where: { uuid: projectUuid, companyUuid },
      select: { doneVisibleDays: true },
    });
    if (!project) throw new ApiError("NOT_FOUND", "Project not found", 404);

    const { doneVisibleDays } = project;
    if (scope && !scope.proposalUuids.length && !scope.ideaUuid) {
      return { rawTasks: [], hiddenDoneCount: 0, doneVisibleDays };
    }
    const cutoff = doneVisibleDays === 0
      ? null
      : new Date(Date.now() - doneVisibleDays * 86_400_000);
    const finishedWhere = {
      ...where,
      status: { in: FINISHED_TASK_STATUSES },
    };
    const [active, finished, hiddenDoneCount] = await Promise.all([
      tx.task.findMany({
        where: { ...where, status: { in: ["open", "assigned", "in_progress", "to_verify"] } },
        orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
        select: taskListSelect,
      }),
      tx.task.findMany({
        where: cutoff ? {
          AND: [finishedWhere, { OR: [{ completedAt: { gte: cutoff } }, { completedAt: null }] }],
        } : finishedWhere,
        orderBy: [{ completedAt: { sort: "desc", nulls: "last" } }, { uuid: "asc" }],
        select: taskListSelect,
      }),
      cutoff ? tx.task.count({ where: { ...finishedWhere, completedAt: { lt: cutoff } } }) : 0,
    ]);
    return { rawTasks: [...active, ...finished], hiddenDoneCount, doneVisibleDays };
  }, { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 15_000 });

  const commentCounts = await batchCommentCounts(companyUuid, "task", rawTasks.map((task) => task.uuid));
  const tasks = await formatTaskResponsesBatch(rawTasks, commentCounts, viewer);
  return { tasks, hiddenDoneCount, doneVisibleDays };
}

// Get Task details
export async function getTask(
  companyUuid: string,
  uuid: string,
  viewer: AuthContext,
): Promise<TaskResponse | null> {
  const task = await prisma.task.findFirst({
    where: { uuid, companyUuid },
    include: {
      project: { select: { uuid: true, name: true } },
      ...dependencyInclude,
    },
  });

  if (!task) return null;

  const commentCount = await prisma.comment.count({
    where: { companyUuid, targetType: "task", targetUuid: uuid },
  });

  return formatTaskResponse(task, commentCount, viewer);
}

// Get raw Task data by UUID (internal use, for permission checks etc.)
export async function getTaskByUuid(companyUuid: string, uuid: string) {
  return prisma.task.findFirst({
    where: { uuid, companyUuid },
  });
}

// ===== Direct Idea link (Quick Tasks) =====

export const TASK_IDEA_LINK_PROPOSAL_CONFLICT_MESSAGE = "A task linked to a proposal cannot also link to an idea directly";
export const TASK_IDEA_LINK_CONTAINER_MESSAGE = "Theme ideas cannot have tasks; link a child idea";
export const DESIGN_TASK_LINK_MESSAGE = "A design task belongs to a proposal (proposalUuid) and cannot link to an idea directly";
export const DESIGN_TASK_UNAPPROVED_MESSAGE = "This is a design task, so it can be verified only once its proposal is approved";
export const DESIGN_TASK_STAYS_FINISHED_MESSAGE = "This design task stays finished because its proposal is closed or deleted";
export const DESIGN_TASK_CLOSED_PROPOSAL_MESSAGE = "This proposal is closed, so it cannot get a new design task";

/** A design task needs a proposal and never takes a direct Idea link, which would count it as progress on the Idea. */
export function assertValidDesignTaskLink(link: { isDesign?: boolean; proposalUuid?: string | null; ideaUuid?: string | null }): void {
  if (link.isDesign && (!link.proposalUuid || link.ideaUuid)) {
    throw new ApiError("BAD_REQUEST", DESIGN_TASK_LINK_MESSAGE, 400);
  }
}

/**
 * Validate a Task → Idea direct link (link-quick-task-to-idea D2). The single
 * write-path guard, called from createTask / updateTask:
 *  1. ideaUuid null/undefined → valid (no link / clears the link)
 *  2. task carries a proposalUuid → reject (proposal tasks reach their Idea via the proposal)
 *  3. idea must exist in the company and be visible to the caller → else 404
 *  4. idea.projectUuid must equal the task's projectUuid → else 400
 *  5. theme (container) ideas are rejected → 400
 *  6. any native idea status is allowed; linking never mutates the Idea row
 */
export async function assertValidTaskIdeaLink(
  companyUuid: string,
  link: { projectUuid: string; proposalUuid?: string | null; ideaUuid?: string | null },
  viewer: AuthContext | undefined,
  db: ProjectAccessClient & Pick<typeof prisma, "idea"> = prisma,
): Promise<void> {
  if (link.ideaUuid == null) return;
  if (link.proposalUuid) {
    throw new ApiError("BAD_REQUEST", TASK_IDEA_LINK_PROPOSAL_CONFLICT_MESSAGE, 400);
  }
  const idea = await db.idea.findFirst({
    where: { uuid: link.ideaUuid, companyUuid },
    select: { projectUuid: true, isContainer: true },
  });
  if (!idea || !viewer || viewer.companyUuid !== companyUuid ||
      (await computeProjectAccess(viewer, idea.projectUuid, db)).level === "none") {
    throw new ApiError("NOT_FOUND", "Idea not found", 404);
  }
  if (idea.projectUuid !== link.projectUuid) {
    throw new ApiError("BAD_REQUEST", TASK_IDEA_LINK_CROSS_PROJECT_MESSAGE, 400);
  }
  if (idea.isContainer) {
    throw new ApiError("BAD_REQUEST", TASK_IDEA_LINK_CONTAINER_MESSAGE, 400);
  }
}

// Call publish after the enclosing transaction commits.
export async function createTaskInTx(db: ResearchDb, params: TaskCreateParams, knownSets?: KnownSets) {
  assertValidDesignTaskLink(params);
  // A move or delete of the idea, or a delete of its project, waits for this lock, so the check holds until the task
  // is saved. Not limited to `projectUuid`: the idea may be moving there right now.
  if (params.ideaUuid) {
    await db.$queryRaw`SELECT "uuid" FROM "Idea"
      WHERE "uuid" = ${params.ideaUuid} AND "companyUuid" = ${params.companyUuid} FOR UPDATE`;
  }
  await assertValidTaskIdeaLink(params.companyUuid, {
    projectUuid: params.projectUuid,
    proposalUuid: params.proposalUuid,
    ideaUuid: params.ideaUuid,
  }, params.viewer, db);
  if (params.proposalUuid) {
    const proposal = await lockProposalForLinkedWrite(db, { ...params, proposalUuid: params.proposalUuid });
    if (params.isDesign && proposal.status === "closed") {
      throw new ApiError("BAD_REQUEST", DESIGN_TASK_CLOSED_PROPOSAL_MESSAGE, 400);
    }
  }
  const taskSetUuid = await setOfNewTask(db, params, knownSets);
  const task = await db.task.create({
    data: {
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      title: params.title,
      description: params.description,
      status: "open",
      priority: params.priority || "medium",
      storyPoints: params.storyPoints,
      ...(params.isDeploy !== undefined && { isDeploy: params.isDeploy }),
      ...(params.isDesign !== undefined && { isDesign: params.isDesign }),
      acceptanceCriteria: params.acceptanceCriteria,
      proposalUuid: params.proposalUuid,
      ideaUuid: params.ideaUuid ?? null,
      taskSetUuid,
      createdByUuid: params.createdByUuid,
    },
    select: {
      uuid: true,
      title: true,
      description: true,
      status: true,
      priority: true,
      storyPoints: true,
      isDeploy: true,
      isDesign: true,
      taskSetUuid: true,
      acceptanceCriteria: true,
      companyUuid: true,
      assigneeType: true,
      assigneeUuid: true,
      assignedAt: true,
      assignedByType: true,
      assignedByUuid: true,
      proposalUuid: true,
      ideaUuid: true,
      createdByUuid: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return {
    task,
    /** The proposal whose sets this task changed, or null for a task in no set. */
    setsOfProposalUuid: taskSetUuid ? params.proposalUuid ?? null : null,
    publish: () => eventBus.emitChange({
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      entityType: "task",
      entityUuid: task.uuid,
      action: "created",
    }),
  };
}

export async function createTask(params: TaskCreateParams): Promise<TaskResponse> {
  assertTaskStoryPoints(params.storyPoints);
  const { task, publish, setsOfProposalUuid } = params.proposalUuid || params.ideaUuid
    ? await prisma.$transaction((tx) => createTaskInTx(tx, params))
    : await createTaskInTx(prisma, params);
  publish();
  refreshSetsOfNewTasks([setsOfProposalUuid]);
  startReviewRefreshOfTasks([task]);
  return formatTaskResponse(task);
}

/** A new unfinished task in a set makes the sets after it wait again, so what was said about them is worked out again. */
function refreshSetsOfNewTasks(proposalUuids: (string | null)[]): void {
  for (const proposalUuid of new Set(proposalUuids)) if (proposalUuid) startSetRefresh(proposalUuid);
}

/** Refuses criteria that `normalizeAcceptanceCriteria` cannot read. The dashboard actions pass a caller's criteria on unparsed. */
function assertAcceptanceCriteriaItems(items: unknown): void {
  if (!areAcceptanceCriteriaItems(items)) {
    throw new ApiError("VALIDATION_ERROR", ACCEPTANCE_CRITERIA_SHAPE_MESSAGE, 422, { acceptanceCriteriaItems: ACCEPTANCE_CRITERIA_SHAPE_MESSAGE });
  }
}

// Saves the batch in one transaction or not at all. Every task needs a criterion with a description,
// and the size limits are checked before the transaction opens.
export async function createTaskBatch(
  inputs: (TaskCreateParams & { acceptanceCriteriaItems: AcceptanceCriteriaItemInput[] })[],
) {
  if (inputs.length > MAX_TASKS_PER_CREATE) {
    throw new ApiError("BAD_REQUEST", `Create at most ${MAX_TASKS_PER_CREATE} tasks in one call.`, 400);
  }
  for (const input of inputs) {
    assertTaskStoryPoints(input.storyPoints);
    assertAcceptanceCriteriaItems(input.acceptanceCriteriaItems);
  }
  const criteria = inputs.map((input) => normalizeAcceptanceCriteria(input.acceptanceCriteriaItems));
  if (criteria.some((items) => items.length === 0)) {
    throw new ApiError("BAD_REQUEST", ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE, 400);
  }
  if (criteria.some((items) => items.length > MAX_CRITERIA_PER_WRITE)) {
    throw new ApiError("BAD_REQUEST", `A task can be created with at most ${MAX_CRITERIA_PER_WRITE} acceptance criteria.`, 400);
  }
  if (criteria.reduce((total, items) => total + items.length, 0) > MAX_CRITERIA_PER_CREATE) {
    throw new ApiError("BAD_REQUEST", `Create at most ${MAX_CRITERIA_PER_CREATE} acceptance criteria in one call.`, 400);
  }
  if (criteria.some((items) => items.some(isTooLong))) {
    throw new ApiError("BAD_REQUEST", DESCRIPTION_TOO_LONG_MESSAGE, 400);
  }
  const created = await prisma.$transaction(async (tx) => {
    const batch: Awaited<ReturnType<typeof createTaskInTx>>[] = [];
    // The sets of a proposal are loaded once for the batch, not once per task.
    const knownSets: KnownSets = new Map();
    for (const input of inputs) batch.push(await createTaskInTx(tx, input, knownSets));
    await tx.acceptanceCriterion.createMany({
      data: batch.flatMap(({ task }, index) => criteria[index].map((item, sortOrder) => ({ taskUuid: task.uuid, ...item, sortOrder }))),
    });
    return batch;
  });
  for (const row of created) row.publish();
  refreshSetsOfNewTasks(created.map(({ setsOfProposalUuid }) => setsOfProposalUuid));
  startReviewRefreshOfTasks(created.map(({ task }) => task));
  return created.map(({ task }) => ({ uuid: task.uuid, title: task.title }));
}

type IdeaWorkTask = { companyUuid: string; projectUuid: string; proposalUuid: string | null; ideaUuid?: string | null; isDesign: boolean };

/**
 * The Ideas whose work this task is: every input Idea of its proposal, or the directly linked Idea (Quick Tasks).
 * Design tasks are planning work, so they never count as execution of the Idea.
 */
async function ideasOfTask(tx: ResearchDb, task: IdeaWorkTask): Promise<string[]> {
  if (task.isDesign) return [];
  if (task.proposalUuid) {
    const proposal = await tx.proposal.findFirst({
      where: { uuid: task.proposalUuid, companyUuid: task.companyUuid, projectUuid: task.projectUuid, inputType: "idea" },
      select: { inputUuids: true },
    });
    return inputUuidsOf(proposal);
  }
  return task.ideaUuid ? [task.ideaUuid] : [];
}

/** Locks the Ideas that a change of this task may write. Call after the project lock and before the task lock. */
export async function lockIdeasOfTask(tx: ResearchDb, task: IdeaWorkTask, linkUuid?: string | null) {
  await lockIdeasToFix(tx, task, await ideasOfTask(tx, task), linkUuid);
}

/**
 * Keeps on each Idea that its work started, also when the task is deleted, and fixes its feature branch choice.
 * Call inside the transaction, holding the project lock, and call the result after the commit.
 */
async function preserveIdeaExecution(
  tx: ResearchDb,
  task: IdeaWorkTask & { uuid: string },
  actorContext?: { actorType: string; actorUuid: string },
): Promise<() => void> {
  const candidateUuids = await ideasOfTask(tx, task);
  if (!candidateUuids.length) return () => {};
  const ideas = await tx.idea.findMany({
    where: { companyUuid: task.companyUuid, projectUuid: task.projectUuid, uuid: { in: candidateUuids } },
    select: { uuid: true },
  });
  if (!ideas.length) return () => {};
  const value = task.proposalUuid
    ? { taskUuid: task.uuid, proposalUuid: task.proposalUuid }
    : { taskUuid: task.uuid, ideaUuid: task.ideaUuid };
  await insertActivities(tx, { data: ideas.map((idea) => ({
    companyUuid: task.companyUuid, projectUuid: task.projectUuid,
    targetType: "idea", targetUuid: idea.uuid, action: "execution_started",
    actorType: actorContext?.actorType ?? "system", actorUuid: actorContext?.actorUuid ?? "",
    value,
  })) });
  return fixIdeaFeatureBranches(tx, { companyUuid: task.companyUuid, projectUuid: task.projectUuid }, ideas.map((idea) => idea.uuid));
}

/**
 * Keeps that a task was executed when its status changes to `to`, for the task (the row before the change) and its Idea.
 * Call inside the transaction, holding the project lock, and call the result after the commit.
 */
export async function recordTaskExecution(
  tx: ResearchDb,
  task: Parameters<typeof preserveIdeaExecution>[1] & { status: string; descriptionMentionRevision: number },
  to: string,
  actorContext?: { actorType: string; actorUuid: string },
  sentBackFromPending = false,
): Promise<() => void> {
  if (!EXECUTED_TASK_STATUSES.includes(to) && !EXECUTED_TASK_STATUSES.includes(task.status)) return () => {};
  const isHumanReviewReturn = actorContext?.actorType === "user" && task.status === "to_verify" &&
    (to === "in_progress" || to === "open");
  await insertActivity(tx, { data: {
    companyUuid: task.companyUuid, projectUuid: task.projectUuid,
    targetType: "task", targetUuid: task.uuid, action: "execution_started",
    actorType: actorContext?.actorType ?? "system", actorUuid: actorContext?.actorUuid ?? "",
    value: { from: task.status, to, ...(isHumanReviewReturn && { sentBackFromPending }) },
    ...(actorContext?.actorType === "user" && task.status === "to_verify" &&
      { visibleDescriptionRevision: task.descriptionMentionRevision }),
    // The transaction may have waited for the task lock after it started.
    ...(isHumanReviewReturn && sentBackFromPending && { createdAt: new Date() }),
  } });
  return preserveIdeaExecution(tx, task, actorContext);
}

// `readStatus` is the status the caller saw: a new status or new criteria are refused when the task has left it.
// `edit` is saved with the fields and the status, or not at all.
export async function updateTask(
  uuid: string,
  data: TaskUpdateParams,
  actorContext?: TaskActorContext,
  readStatus?: string,
  edit: TaskEdit = {},
): Promise<TaskResponse> {
  try {
    return await applyTaskUpdate(uuid, data, actorContext, readStatus, false, edit);
  } catch (error) {
    throw error instanceof StartBlocked ? await startRefusal(error, actorContext?.auth ?? null) : error;
  }
}

/** What a refused start tells this viewer. */
async function startRefusal({ blocked, block, waiting }: StartBlocked, viewer: AuthContext | null): Promise<ApiError> {
  const describe = async (dependencies: BlockedTask["dependencies"]) =>
    (await describeBlockers({ ...blocked, dependencies }, viewer)).map((blocker) => isHiddenTaskLink(blocker) ? blocker : withoutProject(blocker));
  if (!waiting) return new TaskStartBlockedError(await describe(blocked.dependencies), block);
  const awaited = new Set(waiting.tasks.map(({ uuid }) => uuid));
  const visible = await visibleLinkProjects(viewer, [blocked.projectUuid], waiting.pullRequests.map(({ projectUuid }) => projectUuid));
  return new TaskSetWaitingError({
    set: waiting.set,
    tasks: await describe(waiting.tasks.map((dependsOn) => ({ dependsOn }))),
    // The set an awaited pull request belongs to is for the screens; the documented refusal stays as it was.
    pullRequests: waiting.pullRequests.map(({ uuid, repository, branch, number, url, status, projectUuid }) =>
      (visible.has(projectUuid) ? { uuid, repository, branch, number, url, status } : HIDDEN_TASK_LINK)),
    blockers: await describe(blocked.dependencies.filter(({ dependsOn }) => !awaited.has(dependsOn.uuid))),
    ...(block && { block }),
  });
}

/**
 * updateTask for a caller that may start a task despite unresolved dependencies. Records the forced change and the blockers it skipped.
 * It does not skip a set that waits.
 */
export async function forceUpdateTask(
  uuid: string,
  data: TaskUpdateParams,
  actorContext: TaskActorContext,
  readStatus: string,
): Promise<TaskResponse> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await applyTaskUpdate(uuid, data, actorContext, readStatus, true);
    } catch (error) {
      if (error instanceof StartBlocked) throw await startRefusal(error, actorContext.auth ?? null);
      if (!(error instanceof ForcedStartWakeChanged)) throw error;
      if (attempt === 3) throw new ApiError("CONFLICT", "Task changed during update. Refresh and try again.", 409);
    }
  }
}

class ForcedStartWakeChanged extends Error {}

async function prepareForcedStartWake(uuid: string, data: TaskUpdateParams, actor: TaskActorContext) {
  const task = await prisma.task.findUnique({ where: { uuid } });
  if (!task?.blockedAt || !["open", "assigned"].includes(task.status)) return null;
  const owner = await liveAssigneeOf(task);
  if (owner?.type !== "agent") return null;
  const taskEdit = {
    ...(data.title !== undefined && { title: data.title }),
    ...(!task.proposalUuid && data.ideaUuid !== undefined && data.ideaUuid !== task.ideaUuid && { ideaUuid: data.ideaUuid }),
  };
  if (taskEdit.ideaUuid) {
    await assertValidTaskIdeaLink(task.companyUuid, { ...task, ideaUuid: taskEdit.ideaUuid }, actor.auth);
  }
  const title = taskEdit.title ?? task.title;
  const notice = await taskBlockNotification({ ...task, title }, owner, { type: actor.actorType, uuid: actor.actorUuid }, {
    ownerWake: true,
    message: (name) => [
      `${name} started "${oneLine(title)}" although it is blocked.`,
      `Reason: ${oneLine(task.blockedReason ?? "")}`,
      ...(task.blockedUntil ? [`End time: ${task.blockedUntil.toISOString()}`] : []),
      "The blocked flag is still set.",
      "You can work on it now.",
    ].join("\n"),
  });
  return { task, notice: { ...notice, taskEdit } };
}

/** Values used to build and route the wake before taking the task lock. */
function sameForcedStartWake(before: Task, current: Task): boolean {
  return sameAssignee(before, current) && before.status === current.status
    && before.projectUuid === current.projectUuid && before.title === current.title
    && before.blockedReason === current.blockedReason
    && before.blockedUntil?.getTime() === current.blockedUntil?.getTime()
    && before.ideaUuid === current.ideaUuid && before.proposalUuid === current.proposalUuid
    && before.taskSetUuid === current.taskSetUuid
    && before.cwdHost === current.cwdHost && before.runtimeCwd === current.runtimeCwd
    && before.assignmentActivityUuid === current.assignmentActivityUuid;
}

type TaskActorContext = {
  actorType: string;
  actorUuid: string;
  // Without it, a folder in a new mention is ignored, and blockers in other projects and pinned instances are hidden.
  auth?: AuthContext;
};

/** Ends the transaction of a refused start. The viewer's access is looked up on other connections, so that waits until the locks are released. */
class StartBlocked extends Error {
  constructor(readonly blocked: BlockedTask, readonly block: TaskBlock | null, readonly waiting: WaitingSet | null) {
    super("Task start blocked");
  }
}

/** The dashboard passes a caller's values on unparsed, and Prisma would save an object such as `{ set: "x" }`. */
function assertTaskFieldTypes(data: TaskUpdateParams): void {
  assertText("Title", data.title);
  assertText("Description", data.description, { nullable: true });
  assertText("Priority", data.priority);
  if (data.title?.trim() === "") throw new ApiError("VALIDATION_ERROR", "Title cannot be empty", 422);
  if (data.priority !== undefined && !["low", "medium", "high"].includes(data.priority)) {
    throw new ApiError("VALIDATION_ERROR", "Priority must be low, medium, or high", 422);
  }
  assertText("Acceptance criteria", data.acceptanceCriteria, { nullable: true });
  if (data.isDeploy !== undefined && typeof data.isDeploy !== "boolean") {
    throw new ApiError("VALIDATION_ERROR", "isDeploy must be a boolean", 422);
  }
  assertTaskStoryPoints(data.storyPoints);
}

async function applyTaskUpdate(
  uuid: string,
  data: TaskUpdateParams,
  actorContext: TaskActorContext | undefined,
  readStatus: string | undefined,
  force: boolean,
  { criteria, loaded, moveToTodo, releaseAssignee, pendingSendBackVersion }: TaskEdit = {},
): Promise<TaskResponse> {
  if (data.status !== undefined && (typeof data.status !== "string" || !Object.hasOwn(TASK_STATUS_TRANSITIONS, data.status))) {
    throw new ApiError("BAD_REQUEST", "Invalid task status", 400);
  }
  assertTaskFieldTypes(data);
  // Also refuses 0, "" and false, which the checks below would read as criteria that are left out.
  assertAcceptanceCriteriaItems(criteria);
  // New criteria have no marks, and a task is done only with its required criteria passed.
  if (criteria && data.status === "done") {
    throw new ApiError("BAD_REQUEST", "Acceptance criteria can't be replaced in the call that marks a task done.", 400);
  }
  // Without a lock, the criteria limits are checked before anything is read.
  if (criteria) assertReplacementLimits(criteria);

  const links = data.ideaUuid !== undefined;
  // Lock before Prisma timestamps the update and read the description this save actually replaces.
  const tracksMentions = Boolean(actorContext && data.description);
  // A new title is compared with the stored one.
  const locks = Boolean(data.status || criteria || loaded || links || tracksMentions || data.title !== undefined);
  let oldDescription: string | null = null;

  const returnsToWork = (from: string) => moveToTodo ||
    (data.status === "in_progress" && (from === "to_verify" || from === "done"));
  let needsAssignee = false;
  let openItemsPreserved = false;
  let publishForcedStart: (() => void) | undefined;
  let publishRelease: (() => void) | undefined;
  let statusBefore: string | undefined;
  let linkBefore: string | null | undefined;
  let publishVerification: (() => void) | undefined;
  let refreshWaitingTasks: (() => void) | undefined;
  let reviewWarning: ReviewWarning | undefined;
  const publishFixedIdeas: (() => void)[] = [];
  const forcedStartWake = force && data.status === "in_progress" && actorContext
    ? await prepareForcedStartWake(uuid, data, actorContext)
    : null;
  const task = await commitTaskBlockNotification(uuid, forcedStartWake?.notice ?? null, async (tx, markForDelivery) => {
    const anchor = locks
      ? await tx.task.findUnique({
          where: { uuid },
          select: { companyUuid: true, projectUuid: true, proposalUuid: true, isDesign: true, status: true, assigneeType: true, assigneeUuid: true },
        })
      : null;
    let previous: { projectUuid: string; status: string } | undefined;
    let current: Awaited<ReturnType<typeof tx.task.findUnique>> = null;
    let assigneeLocked = false;
    if (locks && anchor) {
      // Agent deletion locks the agent before it reads the tasks it can release.
      const checkAssignee = returnsToWork(anchor.status) && anchor.assigneeUuid;
      if (checkAssignee && anchor.assigneeType !== "user") {
        const agentUuid = anchor.assigneeType === "agent" ? checkAssignee
          : anchor.assigneeType === "agent_instance" ? (await tx.agentInstance.findFirst({
            where: { companyUuid: anchor.companyUuid, uuid: checkAssignee },
            select: { agentUuid: true },
          }))?.agentUuid : null;
        if (agentUuid) assigneeLocked = await tryLockLiveAgent(tx, anchor.companyUuid, agentUuid);
      }
      // Text-only edits take the task row lock without taking the project lock.
      if (data.status || criteria || links) await lockResearchProject(tx, anchor.companyUuid, anchor.projectUuid);
      if (checkAssignee && anchor.assigneeType === "user") {
        // Company deletion locks projects before user rows.
        const users = await tx.$queryRaw<unknown[]>`
          SELECT "uuid" FROM "User"
          WHERE "uuid" = ${checkAssignee} AND "companyUuid" = ${anchor.companyUuid}
            AND "status" = 'active' AND "deletedAt" IS NULL FOR SHARE`;
        assigneeLocked = users.length > 0;
      }
      // Read under the project lock, which every call that links the task also takes.
      const storedLink = data.status || links
        ? await tx.task.findUnique({ where: { uuid }, select: { ideaUuid: true } })
        : null;
      if (storedLink) {
        const ideaUuid = links ? data.ideaUuid : storedLink.ideaUuid;
        await lockIdeasOfTask(tx, { ...anchor, ideaUuid }, links ? ideaUuid : null);
      }
      if (links) {
        if (anchor.isDesign && data.ideaUuid) throw new ApiError("BAD_REQUEST", DESIGN_TASK_LINK_MESSAGE, 400);
        await assertValidTaskIdeaLink(anchor.companyUuid, {
          projectUuid: anchor.projectUuid,
          proposalUuid: anchor.proposalUuid,
          ideaUuid: data.ideaUuid,
        }, actorContext?.auth, tx);
      }
      // Deleting its idea or proposal takes no project lock. Keep the task in place throughout history attribution.
      await tx.$queryRaw`SELECT "uuid" FROM "Task"
        WHERE "uuid" = ${uuid} AND "companyUuid" = ${anchor.companyUuid} FOR UPDATE`;
      current = await tx.task.findUnique({ where: { uuid } });
      const moved = (data.status || criteria) && readStatus && current?.status !== readStatus;
      // Deleting the idea unlinks the task without the project lock.
      const relinked = storedLink && (current?.ideaUuid ?? null) !== (storedLink.ideaUuid ?? null);
      if (current && moved) throw new TaskStatusChangedError();
      if (links) linkBefore = current?.ideaUuid;
      if (current && (current.projectUuid !== anchor.projectUuid || relinked)) {
        throw new ApiError("CONFLICT", "Task changed during update. Refresh and try again.", 409);
      }
    }
    if (pendingSendBackVersion !== undefined &&
        (data.status !== "in_progress" || current?.status !== "to_verify" ||
          current.updatedAt.toISOString() !== pendingSendBackVersion)) {
      throw new ApiError("CONFLICT", "Task changed during update. Refresh and try again.", 409);
    }
    if (criteria && !current) throw new ApiError("NOT_FOUND", "Task not found", 404);
    if (current && loaded) {
      assertLoaded("Task", data.title, loaded.title, current.title);
      assertLoaded("Task", data.description, loaded.description, current.description);
    }
    // Mentions are compared with the text that this save replaces.
    if (current) oldDescription = current.description;
    const descriptionRevision = tracksMentions && data.description !== oldDescription
      ? { descriptionMentionRevision: { increment: 1 } } : {};
    const newCriteria = criteria && current
      ? await assertReplacementCriteria(current.companyUuid, uuid, criteria, tx)
      : undefined;
    if (newCriteria && loaded?.criteria !== undefined && !(await areLoadedCriteria(tx, uuid, loaded.criteria))) {
      throw new EditConflictError("Task");
    }
    let status = data.status;
    let clearAssignee = false;
    let wakesAssignee = false;
    if (status && current && anchor) {
      if (returnsToWork(current.status)) {
        if (!returnsToWork(anchor.status) || !sameAssignee(anchor, current)) {
          throw new ApiError("CONFLICT", "Task changed during update. Refresh and try again.", 409);
        }
        const live = assigneeLocked && (current.assigneeType === "user" || Boolean(await liveAssigneeOf(current, tx)));
        if (moveToTodo) status = live ? "assigned" : "open";
        if (!live && current.assigneeUuid) {
          status = "open";
          needsAssignee = true;
        }
      }
      if (status === "open" && (moveToTodo || needsAssignee || current.status === "assigned")) {
        if (releaseAssignee) await assertReleaseAssignee(tx, current, releaseAssignee);
        clearAssignee = true;
      }
    }
    if (status && anchor) {
      const reopens = current && FINISHED_TASK_STATUSES.includes(current.status) && !FINISHED_TASK_STATUSES.includes(status);
      const finishes = status === "done" && current?.status !== "done";
      const verificationAuth = finishes && actorContext?.auth?.type === "agent" ? actorContext.auth : undefined;
      if (current && verificationAuth) await requireProjectAccess(verificationAuth, current.projectUuid, "editor", tx);
      if (current?.isDesign && (reopens || finishes)) {
        const proposal = current.proposalUuid && await tx.proposal.findFirst({
          where: { uuid: current.proposalUuid, companyUuid: anchor.companyUuid },
          select: { status: true },
        });
        if (finishes && (!proposal || proposal.status !== "approved")) {
          throw new ApiError("INVALID_STATUS_TRANSITION", DESIGN_TASK_UNAPPROVED_MESSAGE, 400);
        }
        // Like creating one. This also stops a page that has not shown the close yet.
        if (reopens && (!proposal || proposal.status === "closed")) {
          throw new ApiError("INVALID_STATUS_TRANSITION", DESIGN_TASK_STAYS_FINISHED_MESSAGE, 400);
        }
      }
      if (current) previous = { projectUuid: anchor.projectUuid, status: current.status };
      statusBefore = current?.status;
      const waiting = current && EXECUTED_TASK_STATUSES.includes(status) ? await findWaitingSet(tx, current) : null;
      if (status === "to_verify" && current && current.status !== "to_verify" && !waiting) {
        await assertNoOpenRound("task", uuid, anchor.companyUuid, tx);
      }
      if (status === "done" && current && !waiting) await assertRequiredCriteriaPassed(anchor.companyUuid, uuid, tx);
      if (current && (status === "in_progress" || waiting)) {
        const { companyUuid, projectUuid } = anchor;
        const dependencies = await findUnresolvedDependencies(uuid, tx);
        const blocked = { companyUuid, projectUuid, dependencies };
        const block = current.blockedAt && ["open", "assigned"].includes(current.status)
          ? (await loadTaskBlocks(tx, companyUuid, [current]))(current)
          : null;
        if (waiting || ((dependencies.length || block) && !force)) throw new StartBlocked(blocked, block, waiting);
        if (force) {
          ({ publish: publishForcedStart } = await activityService.createActivityInTx(tx, {
            companyUuid, projectUuid, targetType: "task", targetUuid: uuid, action: "force_status_change",
            actorType: actorContext?.actorType ?? "system", actorUuid: actorContext?.actorUuid ?? "",
            value: JSON.stringify({
              from: current.status,
              to: status,
              ...(dependencies.length > 0 && { blockers: await describeBlockers(blocked, "record", tx) }),
              ...(block && { block }),
            }),
          }));
          if (status === "in_progress" && block && !dependencies.length && actorContext) {
            // Resolve the owner from the locked row so a concurrent handoff can't wake the old owner.
            const owner = await liveAssigneeOf(current, tx);
            if (owner?.type === "agent") {
              if (actorContext.auth) await requireProjectAccess(actorContext.auth, projectUuid, "editor", tx);
              if (!forcedStartWake || forcedStartWake.notice.recipientUuid !== owner.uuid
                || !sameForcedStartWake(forcedStartWake.task, current)) throw new ForcedStartWakeChanged();
              wakesAssignee = true;
            }
          }
        }
      }
      // Route activity writes happen later: persist history atomically with execution.
      if (current) {
        // Attribute to the post-update Idea link when this same call changes it.
        publishFixedIdeas.push(await recordTaskExecution(
          tx,
          data.ideaUuid !== undefined ? { ...current, ideaUuid: data.ideaUuid } : current,
          status,
          actorContext,
          pendingSendBackVersion !== undefined,
        ));
      }
      if (current && verificationAuth) {
        const { companyUuid, projectUuid } = current;
        const target = { companyUuid, targetType: "task", targetUuid: uuid } as const;
        reviewWarning = await getReviewWarningInTx(tx, target, {
          projectUuid, taskIdeaUuid: current.proposalUuid ? undefined : data.ideaUuid,
        });
        const ownerUuid = isAgent(verificationAuth) ? verificationAuth.ownerUuid : undefined;
        ({ publish: publishVerification } = await activityService.createActivityInTx(tx, {
          ...target, projectUuid, actorType: "agent", actorUuid: verificationAuth.actorUuid, action: "verified",
          value: {
            ...(reviewWarning && { reviewWarning: reviewWarning.code }),
            // The owner at this moment. A later change of owner doesn't change who the agent acted for.
            ...(ownerUuid && { onBehalfOf: { uuid: ownerUuid } }),
          },
        }));
      }
    }
    if (data.ideaUuid && current && await hasTaskStarted(tx, current)) {
      publishFixedIdeas.push(await fixIdeaFeatureBranches(tx, current, [data.ideaUuid]));
    }
    // Moving back from to_verify resets the criteria marks.
    if (previous?.status === "to_verify" && status !== "done") {
      await tx.acceptanceCriterion.updateMany({
        where: { taskUuid: uuid },
        data: {
          status: "pending",
          evidence: null,
          markedByType: null,
          markedBy: null,
          markedAt: null,
          devStatus: "pending",
          devEvidence: null,
          devMarkedByType: null,
          devMarkedBy: null,
          devMarkedAt: null,
        },
      });
    }

    if (newCriteria && current) {
      const previousCriteria = await tx.acceptanceCriterion.findMany({
        where: { taskUuid: uuid },
        orderBy: { sortOrder: "asc" },
        select: { description: true, required: true },
      });
      const auth = actorContext?.auth;
      const agent = actorContext?.actorType === "agent" || auth?.type === "agent";
      const canChangeRequired = auth && isAgent(auth) && hasPermission(auth, "task:admin");
      if (agent && !canChangeRequired &&
          (criteriaAreProtected(current.status) || criteriaAreProtected(status ?? current.status))) {
        preserveRequiredCriteria(previousCriteria, newCriteria);
      }
      await replaceCriteria(tx, uuid, newCriteria);
      await insertActivity(tx, { data: {
        companyUuid: current.companyUuid,
        projectUuid: current.projectUuid,
        targetType: "task",
        targetUuid: uuid,
        action: "acceptance_criteria_replaced",
        actorType: actorContext?.actorType ?? "system",
        actorUuid: actorContext?.actorUuid ?? "",
        value: { previousCriteria },
      } });
    }
    const include = { project: { select: { uuid: true, name: true } } };
    // Replacing only the criteria leaves the task's row, and so its update time, alone.
    if (newCriteria && Object.values(data).every((value) => value === undefined)) {
      return tx.task.findUniqueOrThrow({ where: { uuid }, include });
    }

    if (clearAssignee && current) {
      openItemsPreserved = await withdrawTaskOwnerQuestions(tx, current);
      if (current.assigneeUuid && actorContext) publishRelease = await recordQuietTaskRelease(tx, current, actorContext);
    }

    // Cancel a pending assignment when this start supplies its wake or the task returns to Assigned.
    const endAssignmentDelivery = wakesAssignee || (moveToTodo && status === "assigned");
    // A project move can put concurrent status changes under a different project lock.
    try {
      const updated = await tx.task.update({
        where: { uuid, ...previous },
        data: previous && status !== undefined
          ? {
              ...data, ...descriptionRevision, status, ...completionPatch(previous.status, status),
              ...(clearAssignee && CLEAR_TASK_ASSIGNEE),
              ...(endAssignmentDelivery && { assignmentActivityUuid: null }),
            }
          : { ...data, ...descriptionRevision },
        include,
      });
      // The blocker lines of other tasks show this task's title while it is unfinished.
      const finished = FINISHED_TASK_STATUSES.includes(updated.status);
      const finishedChanged = current && FINISHED_TASK_STATUSES.includes(current.status) !== finished;
      if (finishedChanged || (!finished && data.title !== undefined && data.title !== current?.title)) {
        refreshWaitingTasks = await prepareWaitingTaskRefresh(tx, updated.companyUuid, [uuid]);
      }
      if (wakesAssignee) markForDelivery();
      return updated;
    } catch (error) {
      if (previous && isPrismaNotFound(error)) {
        throw new ApiError("CONFLICT", "Task changed during update. Refresh and try again.", 409);
      }
      throw error;
    }
  });

  const visibility = actorContext?.actorType === "agent" && tracksMentions && data.description !== oldDescription
    ? confirmDescriptionVisible(prisma) : null;
  eventBus.emitChange({ companyUuid: task.companyUuid, projectUuid: task.project.uuid, entityType: "task", entityUuid: task.uuid, action: "updated" });
  refreshWaitingTasks?.();
  publishForcedStart?.();
  publishRelease?.();
  for (const publish of publishFixedIdeas) publish();
  // A later set can start when the last task before it is finished, and waits again when one is reopened.
  const finishedChanged = statusBefore !== undefined && FINISHED_TASK_STATUSES.includes(statusBefore) !== FINISHED_TASK_STATUSES.includes(task.status);
  if (task.taskSetUuid && task.proposalUuid && finishedChanged) startSetRefresh(task.proposalUuid);
  const linkChanged = linkBefore !== undefined && linkBefore !== task.ideaUuid;
  if (finishedChanged || linkChanged) {
    startReviewRefreshOfTasks([task, ...(linkChanged ? [{ ...task, ideaUuid: linkBefore }] : [])], actorContext && { type: actorContext.actorType, actorUuid: actorContext.actorUuid });
  }
  publishVerification?.();

  // Process new @mentions in description (append-only: only new mentions)
  if (data.description !== undefined && actorContext && data.description) {
    processNewMentions(
      task.companyUuid,
      task.project.uuid,
      "task",
      task.uuid,
      task.title,
      oldDescription,
      data.description,
      actorContext.actorType,
      actorContext.actorUuid,
      { writtenAt: task.updatedAt, visibility, revision: task.descriptionMentionRevision },
      actorContext.auth,
    ).catch((err) => logger.error({ err }, "Failed to process task mentions"));
  }

  const response = await formatTaskResponse(task, 0, actorContext?.auth ?? null);
  if (needsAssignee) response.needsAssignee = true;
  if (openItemsPreserved) response.openItemsPreserved = true;
  if (reviewWarning) response.reviewWarning = reviewWarning;
  return response;
}

// Claim Task (atomic: only succeeds if status is "open" or "assigned")
// The atomic update is keyed on the task uuid + status guard; `companyUuid` is
// used to company-scope the optional instance-override validation.
export async function claimTask(params: TaskClaimParams): Promise<TaskResponse> {
  const { task, publish } = await prisma.$transaction((tx) => claimTaskInTx(tx, params));
  publish();
  return formatTaskResponse(task, 0, params.viewer ?? null);
}

/**
 * An agent's claim for itself. A task that is already its own, directly or through a pin to one of its places,
 * stays as it is: `changed` is false, and the caller records no assignment.
 */
export async function claimOwnTask(
  { agentUuid, ...params }: Pick<TaskClaimParams, "taskUuid" | "companyUuid" | "viewer"> & { agentUuid: string },
): Promise<{ task: TaskResponse; changed: boolean }> {
  const claim = { ...params, assigneeType: "agent", assigneeUuid: agentUuid };
  const { task, publish, changed } = await prisma.$transaction((tx) => claimTaskInTx(tx, claim, { keepOwn: true }));
  publish();
  return { task: await formatTaskResponse(task, 0, params.viewer ?? null), changed };
}

export async function claimTaskWithAssignmentActivity(
  params: TaskClaimParams,
  actor: Pick<activityService.ActivityCreateParams, "actorType" | "actorUuid" | "value">,
): Promise<void> {
  const { claimed, assignment } = await prisma.$transaction(async (tx) => {
    const claimed = await claimTaskInTx(tx, params);
    const assignment = await activityService.createTaskAssignmentActivityInTx(tx, claimed.task, actor);
    return { claimed, assignment };
  });
  claimed.publish();
  assignment.publish();
}

// Needs a transaction: it locks the task row, and what the previous owner of an assigned task has open on it goes
// to the new owner in the same commit. Call publish after the enclosing transaction commits.
export async function claimTaskInTx(db: ResearchDb, {
  taskUuid,
  companyUuid,
  assigneeType,
  assigneeUuid,
  assignedByUuid,
  assignedByType,
  instanceUuid,
  cwdSource,
  cwdHost,
  runtimeCwd,
}: TaskClaimParams, { keepOwn = false }: { keepOwn?: boolean } = {}) {
  try {
    if (assigneeType === "agent") await lockLiveAgent(db, companyUuid, assigneeUuid);
    // An instance override pins the task to that instance (assigneeType "agent_instance").
    // Assigning again without one puts a pinned task back on the plain agent.
    const resolved = await resolveAssigneeFields(companyUuid, assigneeType, assigneeUuid, instanceUuid, db);
    const provenance = normalizeAssignmentProvenance(assignedByType, assignedByUuid);

    // Locked before its owner is read, so a round being saved now is found below, and a second assignment sees the first.
    // Lock order: agent, then task row, as in a hand-off (agent, project, ideas, task row) and an agent's deletion.
    const [anchor] = await db.$queryRaw<Array<AssigneeColumns & { projectUuid: string; status: string }>>`
      SELECT "companyUuid", "projectUuid", "status", "assigneeType", "assigneeUuid" FROM "Task"
      WHERE "uuid" = ${taskUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
    // A task outside this company reads as not claimable.
    if (!anchor) throw new AlreadyClaimedError("Task");
    // The assignee must have editor access to the task's project (private
    // project isolation).
    await assertAssigneeProjectAccess(
      companyUuid,
      resolved.accessActor,
      anchor.projectUuid,
      db,
    );

    // With `keepOwn`, an assigned task that the assignee already has, also through a pin to one of its places, is
    // not written again: its pin, its folder, its assigned time and its pending assignment delivery stay.
    if (keepOwn && anchor.status === "assigned") {
      const owner = await liveAssigneeOf(anchor, db);
      if (owner?.type === resolved.accessActor.type && owner.uuid === resolved.accessActor.uuid) {
        const task = await db.task.findUniqueOrThrow({
          where: { uuid: taskUuid },
          include: { project: { select: { uuid: true, name: true } } },
        });
        return { task, changed: false, publish: () => {} };
      }
    }

    const task = await db.task.update({
      where: { uuid: taskUuid, status: { in: ["open", "assigned"] } },
      data: {
        status: "assigned",
        ...completionPatch(anchor.status, "assigned"),
        assigneeType: resolved.assigneeType,
        assigneeUuid: resolved.assigneeUuid,
        cwdSource: runtimeCwd && cwdSource?.trim() ? cwdSource : null,
        cwdHost: runtimeCwd ? cwdHost : null,
        runtimeCwd: runtimeCwd ?? null,
        assignmentActivityUuid: null,
        assignedAt: new Date(),
        ...provenance,
      },
      include: {
        project: { select: { uuid: true, name: true } },
      },
    });
    // An assigned task that goes to someone else, as in a hand-off. The previous owner is the agent behind a stored
    // instance, and `accessActor` is the agent behind a new pin, so the same agent in another place keeps what it has.
    // Nothing is taken over on an open task, also when a status change left an assignee on it: what that one has open stays.
    const previous = anchor.status === "assigned" ? await liveAssigneeOf(anchor, db) : null;
    await moveOpenQuestions(db, task, previous, resolved.accessActor);

    return {
      task,
      changed: true,
      publish: () => eventBus.emitChange({
        companyUuid: task.companyUuid,
        projectUuid: task.project.uuid,
        entityType: "task",
        entityUuid: task.uuid,
        action: "updated",
      }),
    };
  } catch (e: unknown) {
    if (isPrismaNotFound(e)) {
      throw new AlreadyClaimedError("Task");
    }
    throw e;
  }
}

/** Snapshots the outgoing owner for activity history without notifying them. */
async function recordQuietTaskRelease(
  tx: ResearchDb,
  task: AssigneeColumns & { uuid: string; projectUuid: string },
  { actorType, actorUuid }: Pick<TaskActorContext, "actorType" | "actorUuid">,
): Promise<() => void> {
  const { companyUuid, projectUuid, uuid, assigneeType, assigneeUuid } = task;
  const agentUuid = await resolveAssigneeAgentUuid(companyUuid, assigneeType, assigneeUuid, tx)
    ?? (assigneeType === "agent_instance" && assigneeUuid ? await retiredInstanceOwner(tx, task, assigneeUuid) : null);
  const previousAssigneeUuid = assigneeType === "user" ? assigneeUuid : agentUuid;
  const previousAssigneeType = previousAssigneeUuid ? (assigneeType === "user" ? "user" : "agent") : null;
  const { publish } = await activityService.createActivityInTx(tx, {
    companyUuid, projectUuid, targetType: "task", targetUuid: uuid, actorType, actorUuid, action: "released",
    value: { previousAssigneeType, previousAssigneeUuid, notifyPreviousOwner: false },
  });
  return publish;
}

// Releases an assigned task and withdraws what its owner has open on it.
// `checked` is the task as the caller loaded it; if someone else owns it by now, the release is refused.
export async function releaseTask(
  checked: { uuid: string } & Omit<AssigneeColumns, "companyUuid">,
  actor?: Pick<TaskActorContext, "actorType" | "actorUuid">,
): Promise<TaskResponse> {
  const { uuid } = checked;
  try {
    const { task, publishRelease } = await prisma.$transaction(async (tx) => {
      // The task row is locked before its owner is read, for the reasons given in `claimTaskInTx`.
      const [held] = await tx.$queryRaw<Array<AssigneeColumns & { status: string }>>`
        SELECT "companyUuid", "status", "assigneeType", "assigneeUuid" FROM "Task" WHERE "uuid" = ${uuid} FOR UPDATE`;
      if (held?.status !== "assigned") throw new NotClaimedError("Task");
      await assertReleaseAssignee(tx, held, checked);
      const released = await tx.task.update({
        where: { uuid, status: "assigned" },
        data: {
          status: "open",
          ...completionPatch("assigned", "open"),
          ...CLEAR_TASK_ASSIGNEE,
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      await withdrawTaskOwnerQuestions(tx, { ...held, uuid });
      const publishRelease = actor ? await recordQuietTaskRelease(tx, { ...held, uuid, projectUuid: released.project.uuid }, actor) : undefined;
      return { task: released, publishRelease };
    });

    eventBus.emitChange({ companyUuid: task.companyUuid, projectUuid: task.project.uuid, entityType: "task", entityUuid: task.uuid, action: "updated" });
    publishRelease?.();

    return formatTaskResponse(task);
  } catch (e: unknown) {
    if (isPrismaNotFound(e)) {
      throw new NotClaimedError("Task");
    }
    throw e;
  }
}

export async function deleteTask(uuid: string, auth?: AuthContext) {
  let publishFixedIdeas = () => {};
  let refreshWaitingTasks = () => {};
  const task = await prisma.$transaction(async (tx) => {
    const anchor = await tx.task.findUnique({ where: { uuid }, select: { companyUuid: true, projectUuid: true } });
    if (anchor) {
      await lockResearchProject(tx, anchor.companyUuid, anchor.projectUuid);
      // Execution, reopening, or a project move may have committed while the lock was pending.
      const current = await tx.task.findUnique({ where: { uuid } });
      const { proposalUuid, taskSetUuid } = current ?? {};
      const guardSetPullRequests = auth?.type === "agent" && current && proposalUuid && taskSetUuid;
      if (guardSetPullRequests && current.projectUuid !== anchor.projectUuid) {
        throw new ApiError("CONFLICT", "Task changed projects during deletion. Refresh and try again.", 409);
      }
      if (current && (current.proposalUuid || current.ideaUuid) && await hasTaskStarted(tx, current)) {
        publishFixedIdeas = await preserveIdeaExecution(tx, current);
      }
      // A branch record that links this task commits first, so the delete also removes its link.
      await tx.$queryRaw`SELECT "uuid" FROM "Task" WHERE "uuid" = ${uuid} AND "companyUuid" = ${anchor.companyUuid} FOR UPDATE`;
      if (guardSetPullRequests) {
        await assertTaskPullRequestsRemain(tx, auth, { uuid, proposalUuid, taskSetUuid });
      }
      refreshWaitingTasks = await prepareWaitingTaskRefresh(tx, anchor.companyUuid, [uuid]);
    }
    return tx.task.delete({ where: { uuid } });
  });
  eventBus.emitChange({ companyUuid: task.companyUuid, projectUuid: task.projectUuid, entityType: "task", entityUuid: task.uuid, action: "deleted" });
  refreshWaitingTasks();
  publishFixedIdeas();
  // The later sets no longer wait for a deleted task.
  if (task.taskSetUuid && task.proposalUuid) startSetRefresh(task.proposalUuid);
  startReviewRefreshOfTasks([task], auth);
  return task;
}

// Batch create Tasks (used for Proposal approval)
// Accepts a task list with draftUuids, returns { tasks, draftToTaskUuidMap }
export async function createTasksFromProposal(
  companyUuid: string,
  projectUuid: string,
  proposalUuid: string,
  createdByUuid: string,
  tasks: Array<{ uuid?: string; title: string; description?: string; priority?: string; storyPoints?: number; isDeploy?: boolean; acceptanceCriteria?: string }>,
  tx?: TransactionClient
): Promise<{ tasks: TaskResponse[]; draftToTaskUuidMap: Map<string, string> }> {
  const draftToTaskUuidMap = new Map<string, string>();

  const createPromises = tasks.map((task) => {
    const input = {
      data: {
        companyUuid,
        projectUuid,
        title: task.title,
        description: task.description || null,
        status: "open",
        priority: task.priority || "medium",
        storyPoints: task.storyPoints ?? null,
        isDeploy: task.isDeploy === true,
        acceptanceCriteria: task.acceptanceCriteria || null,
        proposalUuid,
        createdByUuid,
      },
      select: {
        uuid: true,
        title: true,
        description: true,
        status: true,
        priority: true,
        storyPoints: true,
        isDeploy: true,
        isDesign: true,
        acceptanceCriteria: true,
        companyUuid: true,
        assigneeType: true,
        assigneeUuid: true,
        assignedAt: true,
        assignedByType: true,
        assignedByUuid: true,
        proposalUuid: true,
        ideaUuid: true,
        createdByUuid: true,
        createdAt: true,
        updatedAt: true,
      },
    } as const;
    return tx ? tx.task.create(input) : prisma.task.create(input);
  });

  const rawTasks = await Promise.all(createPromises);

  // Build draftUuid → taskUuid mapping
  for (let i = 0; i < tasks.length; i++) {
    if (tasks[i].uuid) {
      draftToTaskUuidMap.set(tasks[i].uuid!, rawTasks[i].uuid);
    }
  }

  const formattedTasks = await formatTaskResponsesBatch(rawTasks, {});
  return { tasks: formattedTasks, draftToTaskUuidMap };
}

// ===== Acceptance Criteria CRUD =====

// Bulk create acceptance criteria for a new task. `db` is the transaction that creates the task.
export async function createAcceptanceCriteria(
  taskUuid: string,
  items: Array<{ description: string; required?: boolean; sortOrder?: number }>,
  db: Pick<typeof prisma, "acceptanceCriterion">,
): Promise<AcceptanceCriterionResponse[]> {
  if (items.length === 0) return [];

  const createPromises = items.map((item, index) =>
    db.acceptanceCriterion.create({
      data: {
        taskUuid,
        description: item.description,
        required: item.required ?? true,
        sortOrder: item.sortOrder ?? index,
      },
    })
  );

  const created = await Promise.all(createPromises);
  return created.map(formatCriterionResponse);
}

function assertCriteriaCount(count: number) {
  if (count > MAX_CRITERIA_PER_WRITE) {
    throw new ApiError("BAD_REQUEST", `Send at most ${MAX_CRITERIA_PER_WRITE} acceptance criteria in one call.`, 400);
  }
}

const DESCRIPTION_TOO_LONG_MESSAGE = `An acceptance criterion's description can be at most ${MAX_CRITERION_DESCRIPTION_LENGTH} characters.`;

const isTooLong = ({ description }: { description: string }) => description.length > MAX_CRITERION_DESCRIPTION_LENGTH;

/** The checks of `assertReplacementCriteria` that read nothing: a criterion with a description, and at most 200 criteria. */
function assertReplacementLimits(items: AcceptanceCriteriaItemInput[]): NormalizedAcceptanceCriteriaItem[] {
  assertAcceptanceCriteriaItems(items);
  const normalized = normalizeAcceptanceCriteria(items);
  if (normalized.length === 0) {
    throw new ApiError("BAD_REQUEST", ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE, 400);
  }
  assertCriteriaCount(normalized.length);
  return normalized;
}

/** Whether the task still stores the criteria, with this text, required flag and marks, that an edit form loaded. Call it under the task lock. */
async function areLoadedCriteria(db: Pick<typeof prisma, "acceptanceCriterion">, taskUuid: string, loaded: unknown): Promise<boolean> {
  const stored = await db.acceptanceCriterion.findMany({
    where: { taskUuid },
    select: { uuid: true, description: true, required: true, status: true, devStatus: true, markedAt: true, devMarkedAt: true },
  });
  // The form is a client, so its copy can have any shape.
  if (!Array.isArray(loaded) || loaded.length !== stored.length) return false;
  // Matched by UUID: criteria with the same sortOrder have no fixed order, and a replacement gives every criterion a new UUID.
  const seenByUuid = new Map<unknown, Partial<LoadedCriterion>>();
  for (const seen of loaded) if (seen != null && typeof seen === "object") seenByUuid.set(seen.uuid, seen);
  return stored.every((row) => {
    const seen = seenByUuid.get(row.uuid);
    return seen !== undefined && seen.description === row.description && seen.required === row.required
      && seen.status === row.status && seen.devStatus === row.devStatus
      && (seen.markedAt ?? null) === (row.markedAt?.toISOString() ?? null)
      && (seen.devMarkedAt ?? null) === (row.devMarkedAt?.toISOString() ?? null);
  });
}

function criteriaAreProtected(status: string): boolean {
  return status !== "open" && status !== "assigned";
}

/** Match every required row, including duplicates, before storing a replacement. */
function preserveRequiredCriteria(
  previous: NormalizedAcceptanceCriteriaItem[],
  replacement: NormalizedAcceptanceCriteriaItem[],
) {
  const available = new Map<string, NormalizedAcceptanceCriteriaItem[]>();
  for (const item of replacement) {
    if (!item.required) continue;
    const matches = available.get(item.description) ?? [];
    matches.push(item);
    available.set(item.description, matches);
  }
  for (const item of previous) {
    if (!item.required) continue;
    const match = available.get(item.description.trim())?.pop();
    if (!match) {
      throw new ApiError("FORBIDDEN", "Keep every existing required acceptance criterion after work starts. Ask a person or an agent with task:admin to change one.", 403);
    }
    // Preserve the exact text of older criteria even if they predate trimming.
    match.description = item.description;
  }
}

/** Deletes the task's criteria, with their marks, and stores `items` in their place. Call it under the task lock. */
async function replaceCriteria(db: Pick<typeof prisma, "acceptanceCriterion">, taskUuid: string, items: NormalizedAcceptanceCriteriaItem[]) {
  await db.acceptanceCriterion.deleteMany({ where: { taskUuid } });
  await db.acceptanceCriterion.createMany({
    data: items.map((item, index) => ({
      taskUuid,
      description: item.description,
      required: item.required,
      sortOrder: index,
    })),
  });
}

/**
 * Checks and normalizes a set that is to replace a task's criteria. A description over the limit passes only if
 * the task already stores it. Callers may use it early; the save calls it again with `db`, under the task lock.
 */
export async function assertReplacementCriteria(
  companyUuid: string,
  taskUuid: string,
  items: AcceptanceCriteriaItemInput[],
  db: Pick<typeof prisma, "acceptanceCriterion"> = prisma,
): Promise<NormalizedAcceptanceCriteriaItem[]> {
  const normalized = assertReplacementLimits(items);
  const tooLong = normalized.filter(isTooLong);
  if (tooLong.length === 0) return normalized;

  const stored = await db.acceptanceCriterion.findMany({
    where: { taskUuid, task: { companyUuid } },
    select: { description: true },
  });
  const unused = new Map<string, number>();
  for (const row of stored) {
    const description = row.description.trim();
    unused.set(description, (unused.get(description) ?? 0) + 1);
  }
  for (const { description } of tooLong) {
    const left = unused.get(description) ?? 0;
    if (left === 0) throw new ApiError("BAD_REQUEST", DESCRIPTION_TOO_LONG_MESSAGE, 400);
    unused.set(description, left - 1);
  }
  return normalized;
}

// Call before any read or lock: the limits bound how long a criteria write holds its locks.
// The service checks types as well as length.
function assertCriteriaMarks(marks: { result: unknown; evidence: unknown }[]) {
  for (const { result, evidence } of marks) {
    if (result !== "passed" && result !== "failed") {
      throw new ApiError("BAD_REQUEST", "A criterion can only be marked passed or failed.", 400);
    }
    if (evidence != null && (typeof evidence !== "string" || evidence.length > MAX_CRITERION_EVIDENCE_LENGTH)) {
      throw new ApiError("BAD_REQUEST", `Evidence for one criterion must be text of at most ${MAX_CRITERION_EVIDENCE_LENGTH} characters.`, 400);
    }
  }
}

/**
 * Runs a criteria write under the locks that `updateTask` takes, then notifies the UI. A `verification` write is
 * refused when the task has left `readStatus`, the status the caller saw (by default the one read here).
 */
async function writeCriteria<T>(
  companyUuid: string,
  taskUuid: string,
  write: (tx: Pick<typeof prisma, "acceptanceCriterion">) => Promise<T>,
  { verification, readStatus }: { verification: boolean; readStatus?: string },
): Promise<T> {
  const task = await prisma.task.findFirst({
    where: { uuid: taskUuid, companyUuid },
    select: { status: true, projectUuid: true },
  });
  if (!task) throw new Error("Task not found");

  const result = await prisma.$transaction(async (tx) => {
    // Project before task, as a status change and a project delete do.
    await lockResearchProject(tx, companyUuid, task.projectUuid);
    const [locked] = await tx.$queryRaw<{ status: string }[]>`SELECT "status" FROM "Task"
      WHERE "uuid" = ${taskUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
    if (!locked) throw new Error("Task not found");
    if (verification && locked.status !== (readStatus ?? task.status)) {
      throw new ApiError("CONFLICT", "Task changed during update. Refresh and try again.", 409);
    }
    return write(tx);
  });

  eventBus.emitChange({ companyUuid, projectUuid: task.projectUuid, entityType: "task", entityUuid: taskUuid, action: "updated" });
  return result;
}

async function updateCriteria<C extends { uuid: string }>(
  companyUuid: string,
  taskUuid: string,
  criteria: C[],
  toData: (criterion: C) => Prisma.AcceptanceCriterionUpdateManyMutationInput,
  options: { verification: boolean; readStatus?: string },
) {
  assertCriteriaCount(criteria.length);
  await writeCriteria(companyUuid, taskUuid, async (tx) => {
    const rows = await tx.acceptanceCriterion.findMany({ where: { taskUuid }, select: { uuid: true } });
    const validUuids = new Set(rows.map((r) => r.uuid));
    for (const c of criteria) {
      if (!validUuids.has(c.uuid)) throw new Error(`Criterion ${c.uuid} does not belong to task ${taskUuid}`);
    }
    // The last entry for a criterion wins.
    for (const c of new Map(criteria.map((item) => [item.uuid, item])).values()) {
      await tx.acceptanceCriterion.update({ where: { uuid: c.uuid }, data: toData(c) });
    }
  }, options);
  return getAcceptanceStatus(companyUuid, taskUuid);
}

// Admin/user marks verification status on acceptance criteria
export async function markAcceptanceCriteria(
  companyUuid: string,
  taskUuid: string,
  criteria: Array<{ uuid: string; status: "passed" | "failed"; evidence?: string }>,
  auth: { type: string; actorUuid: string },
  readStatus?: string,
): Promise<{ items: AcceptanceCriterionResponse[]; status: string; summary: AcceptanceSummary }> {
  assertCriteriaMarks(criteria.map((c) => ({ result: c.status, evidence: c.evidence })));
  return updateCriteria(companyUuid, taskUuid, criteria, (c) => ({
    status: c.status,
    evidence: c.evidence ?? null,
    markedByType: auth.type,
    markedBy: auth.actorUuid,
    markedAt: new Date(),
  }), { verification: true, readStatus });
}

// Dev agent reports self-check on acceptance criteria
export async function reportCriteriaSelfCheck(
  companyUuid: string,
  taskUuid: string,
  criteria: Array<{ uuid: string; devStatus: "passed" | "failed"; devEvidence?: string }>,
  auth: { type: string; actorUuid: string },
): Promise<{ items: AcceptanceCriterionResponse[]; status: string; summary: AcceptanceSummary }> {
  assertCriteriaMarks(criteria.map((c) => ({ result: c.devStatus, evidence: c.devEvidence })));
  return updateCriteria(companyUuid, taskUuid, criteria, (c) => ({
    devStatus: c.devStatus,
    devEvidence: c.devEvidence ?? null,
    devMarkedByType: auth.type,
    devMarkedBy: auth.actorUuid,
    devMarkedAt: new Date(),
  }), { verification: false });
}

// Reset a single acceptance criterion back to pending (admin/user undo)
export async function resetAcceptanceCriterion(
  companyUuid: string,
  taskUuid: string,
  criterionUuid: string,
  readStatus?: string,
): Promise<void> {
  await writeCriteria(companyUuid, taskUuid, async (tx) => {
    const { count } = await tx.acceptanceCriterion.updateMany({
      where: { uuid: criterionUuid, taskUuid },
      data: {
        status: "pending",
        evidence: null,
        markedByType: null,
        markedBy: null,
        markedAt: null,
      },
    });
    if (count === 0) throw new Error("Criterion not found for this task");
  }, { verification: true, readStatus });
}

// Get acceptance status for a task
export async function getAcceptanceStatus(
  companyUuid: string,
  taskUuid: string,
): Promise<{ items: AcceptanceCriterionResponse[]; status: string; summary: AcceptanceSummary }> {
  // Validate task belongs to company
  const task = await prisma.task.findFirst({ where: { uuid: taskUuid, companyUuid } });
  if (!task) throw new Error("Task not found");

  const rows = await prisma.acceptanceCriterion.findMany({
    where: { taskUuid },
    orderBy: { sortOrder: "asc" },
  });

  const items = rows.map(formatCriterionResponse);
  const { status, summary } = computeAcceptanceStatus(rows);

  return { items, status, summary };
}

/** Lightweight AC rows (required + verification status) for scope summaries. */
export async function listAcceptanceCriteriaStatus(
  taskUuid: string,
): Promise<Array<{ required: boolean; status: string }>> {
  return prisma.acceptanceCriterion.findMany({
    where: { taskUuid },
    select: { required: true, status: true },
  });
}

/** Call under the task lock. Proposal tasks need a criterion, and all required criteria must have passed. */
export async function assertRequiredCriteriaPassed(
  companyUuid: string,
  taskUuid: string,
  db: Pick<typeof prisma, "task">,
): Promise<void> {
  const task = await db.task.findFirst({
    where: { uuid: taskUuid, companyUuid },
    select: { proposalUuid: true, acceptanceCriteriaItems: { orderBy: { sortOrder: "asc" } } },
  });
  if (!task) throw new ApiError("NOT_FOUND", "Task not found", 404);
  const rows = task.acceptanceCriteriaItems;
  if (task.proposalUuid && rows.length === 0) {
    throw new ApiError("MISSING_ACCEPTANCE_CRITERIA", "Add at least one acceptance criterion before marking this proposal task as Done.", 400);
  }
  const unresolved = rows.filter((r) => r.required && r.status !== "passed");
  if (unresolved.length === 0) return;

  const { summary } = computeAcceptanceStatus(rows);
  throw new UnmetCriteriaError(
    `Not all required acceptance criteria are passed. Required: ${summary.required}, Passed: ${summary.requiredPassed}, Failed: ${summary.requiredFailed}, Pending: ${summary.requiredPending}`,
    unresolved.map(formatCriterionResponse),
  );
}

// ===== Mention Processing (append-only) =====

// Process new @mentions by diffing old vs new content
export async function processNewMentions(
  companyUuid: string,
  projectUuid: string,
  sourceType: "task" | "idea",
  sourceUuid: string,
  entityTitle: string,
  oldContent: string | null,
  newContent: string,
  actorType: string,
  actorUuid: string,
  { writtenAt, visibility, revision }: Omit<mentionService.DescriptionMentionEdit, "visibleMicros">
    & { visibility: Promise<bigint | null> | null },
  auth?: AuthContext,
): Promise<void> {
  // Every old mention counts, also those past the delivery limit.
  const oldMentions = oldContent ? mentionService.parseMentions(oldContent, Infinity) : [];
  const newMentions = mentionService.parseMentions(newContent);

  // Find only truly new mentions (not in old set)
  const oldKeys = new Set(oldMentions.map((m) => `${m.type}:${m.uuid}`));
  const brandNewMentions = newMentions.filter((m) => !oldKeys.has(`${m.type}:${m.uuid}`));

  if (brandNewMentions.length === 0) return;

  const visibleMicros = brandNewMentions.some((mention) => mention.type === "user") ? await visibility : null;

  await mentionService.createMentions({
    companyUuid,
    sourceType,
    sourceUuid,
    content: newContent,
    excludeMentions: oldMentions,
    descriptionEdit: { writtenAt, visibleMicros, revision },
    actorType,
    actorUuid,
    projectUuid,
    entityTitle,
    auth,
  });

  // Log activity for each new mention
  for (const mention of brandNewMentions) {
    if (mention.type === actorType && mention.uuid === actorUuid) continue;
    await activityService.createActivity({
      companyUuid,
      projectUuid,
      targetType: sourceType,
      targetUuid: sourceUuid,
      actorType,
      actorUuid,
      action: "mentioned",
      value: {
        mentionedType: mention.type,
        mentionedUuid: mention.uuid,
        mentionedName: mention.displayName,
        sourceType,
        sourceUuid,
      },
    });
  }
}

// ===== Dependency Management =====

// DFS cycle detection: check if targetUuid is reachable from startUuid via existing edges
async function wouldCreateCycle(
  startUuid: string,
  targetUuid: string
): Promise<boolean> {
  // Get all dependency edges within the project
  const allDeps = await prisma.taskDependency.findMany({
    select: { taskUuid: true, dependsOnUuid: true },
  });

  // Build adjacency list: taskUuid depends on dependsOnUuid
  // If adding edge: taskUuid=targetUuid -> dependsOnUuid=startUuid
  // Need to check if startUuid can reach targetUuid via existing edges
  const adjacency = new Map<string, string[]>();
  for (const dep of allDeps) {
    if (!adjacency.has(dep.taskUuid)) {
      adjacency.set(dep.taskUuid, []);
    }
    adjacency.get(dep.taskUuid)!.push(dep.dependsOnUuid);
  }

  // DFS from startUuid following existing edges (taskUuid -> dependsOnUuid)
  const visited = new Set<string>();
  const stack = [startUuid];

  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === targetUuid) return true;
    if (visited.has(current)) continue;
    visited.add(current);

    const neighbors = adjacency.get(current) || [];
    for (const neighbor of neighbors) {
      if (!visited.has(neighbor)) {
        stack.push(neighbor);
      }
    }
  }

  return false;
}

// Add task dependency
export async function addTaskDependency(
  companyUuid: string,
  taskUuid: string,
  dependsOnUuid: string
): Promise<{ taskUuid: string; dependsOnUuid: string; createdAt: Date }> {
  // Cannot depend on itself
  if (taskUuid === dependsOnUuid) {
    throw new ApiError("BAD_REQUEST", "A task cannot depend on itself", 400);
  }

  // Verify both tasks exist and belong to the same project
  const [task, dependsOnTask] = await Promise.all([
    prisma.task.findFirst({ where: { uuid: taskUuid, companyUuid } }),
    prisma.task.findFirst({ where: { uuid: dependsOnUuid, companyUuid } }),
  ]);

  if (!task) throw new ApiError("NOT_FOUND", "Task not found", 404);
  if (!dependsOnTask) throw new ApiError("NOT_FOUND", "Dependency task not found", 404);

  if (task.projectUuid !== dependsOnTask.projectUuid) {
    throw new ApiError("BAD_REQUEST", "Tasks must belong to the same project", 400);
  }

  // Cycle detection: if adding the edge taskUuid -> dependsOnUuid,
  // check if dependsOnUuid can reach taskUuid via existing edges (forming a cycle)
  const cycleDetected = await wouldCreateCycle(dependsOnUuid, taskUuid);
  if (cycleDetected) {
    throw new ApiError("CONFLICT", "Adding this dependency would create a cycle", 409);
  }

  // Tasks of one proposal can be in sets: a task must not depend on a task in a later set.
  const { proposalUuid } = task;
  const dep = proposalUuid && proposalUuid === dependsOnTask.proposalUuid
    ? await prisma.$transaction(async (tx) => {
        await assertDependencyOrder(tx, companyUuid, proposalUuid, taskUuid, dependsOnUuid);
        return tx.taskDependency.create({ data: { taskUuid, dependsOnUuid } });
      })
    : await prisma.taskDependency.create({
        data: { taskUuid, dependsOnUuid },
      });

  // Notify live consumers (project Resource Graph + any other list/canvas
  // tracking the task DAG) that the dependency set changed. We use the
  // existing `task:updated` channel — same shape every other task mutation
  // already emits — rather than introducing a new event type. Emitting for
  // BOTH endpoints lets a per-entity subscriber (`useRealtimeEntityEvent`)
  // wake on either side of the edge; entity-type subscribers see a single
  // type and de-dup naturally.
  eventBus.emitChange({
    companyUuid: task.companyUuid,
    projectUuid: task.projectUuid,
    entityType: "task",
    entityUuid: taskUuid,
    action: "updated",
  });
  eventBus.emitChange({
    companyUuid: dependsOnTask.companyUuid,
    projectUuid: dependsOnTask.projectUuid,
    entityType: "task",
    entityUuid: dependsOnUuid,
    action: "updated",
  });

  return { taskUuid: dep.taskUuid, dependsOnUuid: dep.dependsOnUuid, createdAt: dep.createdAt };
}

// Remove task dependency
export async function removeTaskDependency(
  companyUuid: string,
  taskUuid: string,
  dependsOnUuid: string
): Promise<void> {
  // Verify task belongs to this company
  const task = await prisma.task.findFirst({ where: { uuid: taskUuid, companyUuid } });
  if (!task) throw new ApiError("NOT_FOUND", "Task not found", 404);

  // Look up the other endpoint so we can emit for both (and to fence
  // cross-project / cross-company removal — symmetry with addTaskDependency).
  const dependsOnTask = await prisma.task.findFirst({
    where: { uuid: dependsOnUuid, companyUuid },
  });

  await prisma.taskDependency.deleteMany({
    where: { taskUuid, dependsOnUuid },
  });

  // Mirror addTaskDependency: emit `task:updated` for both endpoints so the
  // Resource Graph (and other live consumers of the task DAG) re-fetch and
  // the removed edge disappears in real time. We emit for the dependsOn
  // endpoint only when it was resolvable in the caller's company — a
  // dangling dependsOnUuid (already deleted task, cross-company) skips the
  // second emit but still emits for the surviving task.
  eventBus.emitChange({
    companyUuid: task.companyUuid,
    projectUuid: task.projectUuid,
    entityType: "task",
    entityUuid: taskUuid,
    action: "updated",
  });
  if (dependsOnTask) {
    eventBus.emitChange({
      companyUuid: dependsOnTask.companyUuid,
      projectUuid: dependsOnTask.projectUuid,
      entityType: "task",
      entityUuid: dependsOnUuid,
      action: "updated",
    });
  }
}

// Get task dependencies
export async function getTaskDependencies(
  companyUuid: string,
  taskUuid: string,
  viewer: AuthContext,
): Promise<{ dependsOn: TaskLink[]; dependedBy: TaskLink[] }> {
  const task = await prisma.task.findFirst({
    where: { uuid: taskUuid, companyUuid },
    include: dependencyInclude,
  });

  if (!task) throw new Error("Task not found");

  return (await linkFormatter(viewer, [task]))(task);
}

// Get tasks ready to start: all dependencies are resolved and their set doesn't wait. Open human holds are excluded
// before pagination.
export async function getUnblockedTasks({
  companyUuid,
  projectUuid,
  proposalUuids,
  skip,
  take,
  viewer,
}: {
  companyUuid: string;
  projectUuid: string;
  viewer: AuthContext;
  proposalUuids?: string[];
  skip?: number;
  take?: number;
}): Promise<{ tasks: TaskResponse[]; total: number }> {
  const held = await heldTaskUuids(companyUuid, undefined, { projectUuid });
  const unblocked = {
    ...(held.size > 0 && { uuid: { notIn: [...held] } }),
    projectUuid,
    companyUuid,
    status: { in: ["open", "assigned"] },
    blockedAt: null,
    ...(proposalUuids && proposalUuids.length > 0 && { proposalUuid: { in: proposalUuids } }),
    // Exclude tasks that have any dependency NOT in done/closed
    NOT: {
      dependsOn: {
        some: {
          dependsOn: {
            status: { notIn: ["done", "closed"] },
          },
        },
      },
    },
  };

  // Counted by set, so that a project without sets needs no other query to find that out.
  const counts = await prisma.task.groupBy({ by: ["taskSetUuid"], where: unblocked, _count: true });
  const waiting = counts.some(({ taskSetUuid }) => taskSetUuid)
    ? await findWaitingTasks(prisma, companyUuid, await prisma.task.findMany({
      where: { ...unblocked, taskSetUuid: { not: null } }, select: { uuid: true, status: true, projectUuid: true, taskSetUuid: true },
    }))
    : new Set<string>();
  const total = counts.reduce((sum, { _count }) => sum + _count, 0) - waiting.size;
  const rawTasks = await prisma.task.findMany({
    // One list for both: a second `uuid` key would replace the held tasks.
    where: waiting.size ? { ...unblocked, uuid: { notIn: [...held, ...waiting] } } : unblocked,
    skip,
    take,
    orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
    select: taskListSelect,
  });

  const commentCounts = await batchCommentCounts(
    companyUuid,
    "task",
    rawTasks.map((t) => t.uuid),
  );

  // Batch format: 2 queries total instead of N * (3-4)
  const tasks = await formatTaskResponsesBatch(rawTasks, commentCounts, viewer);
  return { tasks, total };
}

// Blocker info for unresolved dependencies
export interface BlockerInfo {
  uuid: string;
  title: string;
  status: string;
  assignee: { type: string; uuid: string; name: string; avatarSeed?: string | null } | null;
  sessionCheckin: { sessionUuid: string; sessionName: string } | null;
}
/** A blocker as a viewer sees it. */
export type TaskBlocker = BlockerInfo | HiddenTaskLink;
type StoredBlocker = BlockerInfo & { projectUuid: string };

/** Matches the dependencies that keep a task from starting. */
const UNRESOLVED_DEPENDENCY = {
  dependsOn: { status: { notIn: FINISHED_TASK_STATUSES } },
} satisfies Prisma.TaskDependencyWhereInput;

/** The unfinished tasks that `taskUuid` depends on. Runs in the caller's transaction. */
function findUnresolvedDependencies(taskUuid: string, db: Pick<typeof prisma, "taskDependency">) {
  return db.taskDependency.findMany({
    where: { taskUuid, ...UNRESOLVED_DEPENDENCY },
    orderBy: { id: "asc" },
    select: {
      dependsOn: {
        select: { projectUuid: true, uuid: true, title: true, status: true, assigneeType: true, assigneeUuid: true },
      },
    },
  });
}

type BlockedTask = {
  companyUuid: string;
  projectUuid: string;
  dependencies: Awaited<ReturnType<typeof findUnresolvedDependencies>>;
};

/**
 * Adds assignees and sessions to unresolved dependencies. A blocker the viewer cannot access keeps no details.
 * "record" keeps every detail. It is only for a stored activity, which activitiesForViewer filters for each viewer.
 */
async function describeBlockers(
  { companyUuid, projectUuid, dependencies }: BlockedTask,
  viewer: AuthContext | null | "record",
  db: Pick<typeof prisma, "sessionTaskCheckin" | "user" | "agent" | "agentInstance"> = prisma,
): Promise<(StoredBlocker | HiddenTaskLink)[]> {
  const linkedProjects = dependencies.map((d) => d.dependsOn.projectUuid);
  const visible = viewer === "record"
    ? new Set(linkedProjects)
    : await visibleLinkProjects(viewer, [projectUuid], linkedProjects);
  const visibleDeps = dependencies.filter((d) => visible.has(d.dependsOn.projectUuid));

  const [checkins, instances, actorNames] = await Promise.all([
    db.sessionTaskCheckin.findMany({
      where: {
        taskUuid: { in: visibleDeps.map((d) => d.dependsOn.uuid) },
        checkoutAt: null,
        session: { companyUuid },
      },
      select: {
        taskUuid: true,
        sessionUuid: true,
        session: { select: { name: true } },
      },
    }),
    viewer === "record" ? null : loadAssigneeInstances(companyUuid, viewer, visibleDeps.map((d) => d.dependsOn), db),
    batchResolveActorIdentities(companyUuid,
      visibleDeps
        .filter((d) => d.dependsOn.assigneeType && d.dependsOn.assigneeUuid)
        .map((d) => ({ type: d.dependsOn.assigneeType!, uuid: d.dependsOn.assigneeUuid! })),
      false,
      db,
    ),
  ]);
  const checkinMap = new Map(checkins.map((c) => [c.taskUuid, { sessionUuid: c.sessionUuid, sessionName: c.session.name }]));

  return dependencies.map(({ dependsOn: task }): StoredBlocker | HiddenTaskLink => {
    if (!visible.has(task.projectUuid)) return HIDDEN_TASK_LINK;
    const assignee = actorNames.get(`${task.assigneeType}:${task.assigneeUuid}`) ?? null;
    return {
      uuid: task.uuid,
      title: task.title,
      status: task.status,
      assignee: assignee && instances ? assigneeForViewer(assignee, instances) : assignee,
      sessionCheckin: checkinMap.get(task.uuid) ?? null,
      projectUuid: task.projectUuid,
    };
  });
}

// Get all task dependencies within a project (for DAG visualization)
export async function getProjectTaskDependencies(
  companyUuid: string,
  projectUuid: string,
  viewer: AuthContext,
): Promise<{
  nodes: Array<{ uuid: string; title: string; status: string; priority: string; proposalUuid: string | null }>;
  edges: TaskGraphEdge[];
}> {
  const [tasks, dependencies] = await Promise.all([
    prisma.task.findMany({
      where: { companyUuid, projectUuid },
      select: { uuid: true, title: true, status: true, priority: true, proposalUuid: true },
    }),
    prisma.taskDependency.findMany({
      where: {
        task: { companyUuid, projectUuid },
      },
      select: { taskUuid: true, dependsOnUuid: true, dependsOn: { select: { projectUuid: true } } },
    }),
  ]);
  const visible = await visibleLinkProjects(viewer, [projectUuid], dependencies.map((d) => d.dependsOn.projectUuid));

  return {
    nodes: tasks.map((t) => ({
      uuid: t.uuid,
      title: t.title,
      status: t.status,
      priority: t.priority,
      proposalUuid: t.proposalUuid ?? null,
    })),
    edges: dependencies.map((d): TaskGraphEdge => visible.has(d.dependsOn.projectUuid)
      ? { from: d.taskUuid, to: d.dependsOnUuid }
      : { from: d.taskUuid, ...HIDDEN_TASK_LINK }),
  };
}
