"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { clearTaskBlock, setTaskBlock, TaskBlockRefused } from "@/services/task-block.service";
import type { TaskBlock, TaskBlockRefusal } from "@/lib/task-block";
import { getServerAuthContext } from "@/lib/auth-server";
import { claimTask, claimTaskWithAssignmentActivity, getTaskByUuid, updateTask, releaseTask, createTask, createTaskBatch, deleteTask, assertReplacementCriteria, type LoadedTask } from "@/services/task.service";
import { getAssignableAgents, getCompanyUsers } from "@/services/agent.service";
import { handoffTask, releaseInProgressTask } from "@/services/task-handoff.service";
import { agentLimitStates } from "@/services/plan-limit.service";
import type { LimitState } from "@/lib/plan-limit-state";
import { resolveAssigneeAgentUuid } from "@/lib/uuid-resolver";
import { pinActivityValue, resolveAssignmentTarget, resolveRepin } from "@/services/assignment-target.service";
import { createActivity } from "@/services/activity.service";
import { listIdeas } from "@/services/idea.service";
import { ACCEPTANCE_CRITERIA_SHAPE_MESSAGE, areAcceptanceCriteriaItems, normalizeAcceptanceCriteria, type AcceptanceCriteriaItemInput } from "@/lib/acceptance-criteria";
import { getAgentInstances, NO_AGENT_INSTANCES, type AgentInstances } from "@/lib/agent-instances";
import logger from "@/lib/logger";
import { ApiError } from "@/lib/api-handler";
import { actionErrorText } from "@/lib/action-error";
import { areIds, areOptionalIds, INVALID_ARGS, isOptionalRecord } from "@/lib/action-args";
import { denyUnlessEntityAccess, denyUnlessProjectAccess } from "@/lib/project-access-action";
import type { UserAuthContext } from "@/types/auth";
import { OpenQuestionRoundError } from "@/services/question-round-gate";
import { UnmetCriteriaError } from "@/services/unmet-criteria-error";
import { TaskSetWaitingError } from "@/services/task-set-waiting-error";
import type { TaskSetOfTask } from "@/services/task-set-view.service";
import { setWaitingResult } from "../set-waiting-result";
import { TaskStartBlockedError } from "@/services/unresolved-dependencies-error";
import { EditConflictError, TaskStatusChangedError } from "@/services/edit-conflict-error";

export async function claimTaskAction(taskUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    // Validate task exists and belongs to this company
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    // Only open or assigned tasks can be claimed/reassigned
    if (task.status !== "open" && task.status !== "assigned") {
      return { success: false, error: "Task is not available for claiming" };
    }

    await claimTask({
      taskUuid,
      companyUuid: auth.companyUuid,
      assigneeType: auth.type,
      assigneeUuid: auth.actorUuid,
      assignedByType: "user",
      assignedByUuid: auth.actorUuid,
    });

    // Record activity
    await createActivity({
      companyUuid: auth.companyUuid,
      projectUuid: task.projectUuid,
      targetType: "task",
      targetUuid: taskUuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      action: "assigned",
      value: { assigneeType: auth.type, assigneeUuid: auth.actorUuid },
    });

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to claim task");
    return { success: false, error: error instanceof Error && error.name === "AssigneeAccessError" ? error.message : "Failed to claim task" };
  }
}

// Assigns the task to an agent and wakes it. `resolveAssignmentTarget` decides which folder it is pinned to.
export async function claimTaskToAgentAction(
  taskUuid: string,
  agentUuid: string,
  instanceUuid?: string | null,
) {
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user") {
    return { success: false, error: "Unauthorized" };
  }
  if (!areIds(agentUuid) || !areOptionalIds(instanceUuid)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    if (task.status !== "open" && task.status !== "assigned") {
      return { success: false, error: "Task is not available for claiming" };
    }

    const pin = await resolveAssignmentTarget(auth, task, agentUuid, instanceUuid, taskUuid);
    await claimTaskWithAssignmentActivity({
      taskUuid,
      companyUuid: auth.companyUuid,
      assigneeType: "agent",
      assigneeUuid: agentUuid,
      assignedByType: "user",
      assignedByUuid: auth.actorUuid,
      ...pin,
    }, {
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      value: {
        assigneeType: "agent",
        assigneeUuid: agentUuid,
        ...pinActivityValue(agentUuid, pin),
      },
    });

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true };
  } catch (error) {
    return { success: false, error: actionErrorText(error, "Failed to claim task") };
  }
}

// Pins the task to a folder before a wake.
export async function reassignTaskInstanceNoWakeAction(
  taskUuid: string,
  agentUuid: string,
  instanceUuid: string,
) {
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user") {
    return { success: false, error: "Unauthorized" };
  }
  if (!areIds(agentUuid, instanceUuid)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    if (task.status !== "open" && task.status !== "assigned") {
      return { success: false, error: "Task is not available for claiming" };
    }

    const pin = await resolveRepin(auth, task, agentUuid, instanceUuid, taskUuid);
    if (!pin) return { success: true };
    await claimTask({
      taskUuid,
      companyUuid: auth.companyUuid,
      assigneeType: "agent",
      assigneeUuid: agentUuid,
      assignedByType: "user",
      assignedByUuid: auth.actorUuid,
      ...pin,
    });

    // NO createActivity({action:"assigned"}) here — that activity is what wakes
    // the daemon today. This action pins only; the wake is a separate step.

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true };
  } catch (error) {
    return { success: false, error: actionErrorText(error, "Failed to reassign task") };
  }
}

export async function releaseTaskAction(taskUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    // Validate task exists and belongs to this company
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    if (task.status !== "assigned") {
      return { success: false, error: "Task is not in assigned status" };
    }

    await releaseTask(task, { actorType: auth.type, actorUuid: auth.actorUuid });

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true };
  } catch (error) {
    return { success: false, error: actionErrorText(error, "Failed to release task") };
  }
}

/** An agent the dialog offers for a hand-off. The state is all a browser gets: no percentages, no reset times. */
export interface HandoffAgent {
  uuid: string;
  name: string;
  limitState: LimitState;
}

// The agents an in-progress task can be handed to: the caller's assignable agents without the current owner.
// Only people who may hand the task off get the list, because it shows each agent's plan-limit state.
export async function getHandoffAgentsAction(taskUuid: string): Promise<{ agents: HandoffAgent[] }> {
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user") return { agents: [] };
  if (await denyUnlessEntityAccess(auth, "task", taskUuid, "editor")) return { agents: [] };

  try {
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) return { agents: [] };
    const [agents, ownerAgentUuid] = await Promise.all([
      getAssignableAgents(auth.companyUuid, "task:write", auth.actorUuid),
      // A task pinned to one of an agent's instances is owned by that agent.
      resolveAssigneeAgentUuid(auth.companyUuid, task.assigneeType, task.assigneeUuid),
    ]);
    const offered = agents.filter((agent) => agent.uuid !== ownerAgentUuid);
    const states = await agentLimitStates(auth.companyUuid, offered.map((agent) => agent.uuid));
    return { agents: offered.map(({ uuid, name }) => ({ uuid, name, limitState: states.get(uuid) ?? "ok" })) };
  } catch (error) {
    logger.error({ err: error }, "Failed to get hand-off agents");
    return { agents: [] };
  }
}

/**
 * A refused access check, with a code the dialog has text for. A task that is gone, or that the caller cannot see,
 * is "not found"; a caller who can see it but cannot edit its project has no access.
 */
function accessRefusal(denied: { success: false; error: string }) {
  return { ...denied, code: denied.error === "Task not found" ? ("NOT_FOUND" as const) : ("NO_ACCESS" as const) };
}

/** A refusal keeps its code, so the dialog can say why in the reader's language. Anything else is logged. */
function handoffRefusal(error: unknown, fallback: string, logAs = fallback) {
  if (error instanceof ApiError) return { success: false as const, error: error.message, code: error.code };
  // The check of the chosen working directory throws a plain Error. The MCP tool answers NOT_FOUND for it too.
  if (error instanceof Error && error.message === "Agent instance not found") {
    return { success: false as const, error: error.message, code: "NOT_FOUND" };
  }
  logger.error({ err: error }, logAs);
  return { success: false as const, error: fallback };
}

// Hands an in-progress task to an agent. The folder is chosen as for an assignment: the project's fixed folder,
// else the instance the caller picked, else none.
export async function handoffTaskAction(
  taskUuid: string,
  agentUuid: string,
  reason: string,
  instanceUuid?: string | null,
) {
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user") {
    return { success: false as const, error: "Unauthorized" };
  }
  if (!areIds(taskUuid, agentUuid) || !areOptionalIds(instanceUuid) || typeof reason !== "string") return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return accessRefusal(denied);

  try {
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false as const, error: "Task not found", code: "NOT_FOUND" };
    }

    const pin = await resolveAssignmentTarget(auth, task, agentUuid, instanceUuid, taskUuid);
    await handoffTask({
      companyUuid: auth.companyUuid,
      taskUuid,
      agentUuid,
      ...pin,
      reason,
      actor: { type: "user", uuid: auth.actorUuid },
      auth,
    });

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true as const };
  } catch (error) {
    return handoffRefusal(error, "Failed to hand off task");
  }
}

// Puts an in-progress task back to open with no owner. An assigned task is released by `releaseTaskAction`.
export async function releaseInProgressTaskAction(taskUuid: string, reason: string) {
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user") {
    return { success: false as const, error: "Unauthorized" };
  }
  if (!areIds(taskUuid) || typeof reason !== "string") return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return accessRefusal(denied);

  try {
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false as const, error: "Task not found", code: "NOT_FOUND" };
    }

    await releaseInProgressTask({
      companyUuid: auth.companyUuid,
      taskUuid,
      reason,
      actor: { type: "user", uuid: auth.actorUuid },
      auth,
    });

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true as const };
  } catch (error) {
    return handoffRefusal(error, "Failed to release task", "Failed to release in-progress task");
  }
}

export async function updateTaskStatusAction(taskUuid: string, newStatus: string, expectedStatus?: string): Promise<TaskStatusChangeResult> {
  if (expectedStatus !== undefined && typeof expectedStatus !== "string") return INVALID_ARGS;
  if (newStatus === "done") return verifyTaskAction(taskUuid, expectedStatus);
  return changeTaskStatus(taskUuid, newStatus, { expectedStatus });
}

const STALE_PENDING_TASK = { success: false, code: "stale" } as const;

export async function sendTaskBackFromPendingAction(taskUuid: string, expectedVersion: string) {
  if (typeof expectedVersion !== "string") return STALE_PENDING_TASK;
  return changeTaskStatus(taskUuid, "in_progress", { pendingSendBackVersion: expectedVersion });
}

type TaskStatusChangeResult =
  | { success: true; needsAssignee?: true; openItemsPreserved?: true }
  | { success: false; error: string; openRoundNumber?: number; reason?: "statusChanged"; blocked?: true; blockers?: TaskStartBlockedError["blockers"]; block?: NonNullable<TaskStartBlockedError["block"]>; setWaiting?: TaskSetOfTask };

function changeTaskStatus(taskUuid: string, newStatus: string, options: { expectedStatus?: string }): Promise<TaskStatusChangeResult>;
function changeTaskStatus(taskUuid: string, newStatus: string, options: { pendingSendBackVersion: string }):
  Promise<TaskStatusChangeResult | typeof STALE_PENDING_TASK>;
async function changeTaskStatus(
  taskUuid: string,
  newStatus: string,
  { expectedStatus, pendingSendBackVersion }: { expectedStatus?: string; pendingSendBackVersion?: string },
): Promise<TaskStatusChangeResult | typeof STALE_PENDING_TASK> {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    // Validate task exists and belongs to this company
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return pendingSendBackVersion !== undefined ? STALE_PENDING_TASK : { success: false, error: "Task not found" };
    }

    const actor = { actorType: auth.type, actorUuid: auth.actorUuid, auth };
    if (expectedStatus !== undefined && task.status !== expectedStatus) return TASK_STATUS_CHANGED;

    let edit;
    if (pendingSendBackVersion !== undefined) {
      edit = { pendingSendBackVersion };
    } else if (task.status === "assigned" && newStatus === "open") {
      edit = { releaseAssignee: { assigneeType: task.assigneeType, assigneeUuid: task.assigneeUuid } };
    }
    const updated = edit
      ? await updateTask(taskUuid, { status: newStatus }, actor, task.status, edit)
      : await updateTask(taskUuid, { status: newStatus }, actor, task.status);

    // Record activity
    await createActivity({
      companyUuid: auth.companyUuid,
      projectUuid: task.projectUuid,
      targetType: "task",
      targetUuid: taskUuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      action: "status_changed",
      value: { status: updated?.status ?? newStatus },
    });

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return {
      success: true,
      ...(updated?.needsAssignee && { needsAssignee: true }),
      ...(updated?.openItemsPreserved && { openItemsPreserved: true }),
    };
  } catch (error) {
    if (error instanceof OpenQuestionRoundError) return { success: false, error: error.message, openRoundNumber: error.roundNumber };
    if (error instanceof ApiError && (error.code === "INVALID_STATUS_TRANSITION" || error.code === "CONFLICT")) {
      if (error.code === "CONFLICT") {
        if (pendingSendBackVersion !== undefined) return STALE_PENDING_TASK;
        if (expectedStatus !== undefined && error instanceof TaskStatusChangedError) return TASK_STATUS_CHANGED;
      }
      return { success: false, error: error.message };
    }
    if (error instanceof TaskSetWaitingError) return setWaitingResult(auth, taskUuid, error);
    if (error instanceof TaskStartBlockedError) {
      return { success: false, error: error.message, blocked: true, blockers: error.blockers, ...(error.block && { block: error.block }) };
    }
    logger.error({ err: error }, "Failed to update task status");
    return { success: false, error: "Failed to update task status" };
  }
}

const TASK_STATUS_CHANGED = { success: false, error: "Task status changed", reason: "statusChanged" } as const;

// Verify task (to_verify -> done) - Human only
export async function verifyTaskAction(taskUuid: string, expectedStatus?: string): Promise<TaskStatusChangeResult> {
  if (expectedStatus !== undefined && typeof expectedStatus !== "string") return INVALID_ARGS;
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user") {
    return { success: false, error: "Only humans can verify tasks" };
  }
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    if (expectedStatus !== undefined && task.status !== expectedStatus) return TASK_STATUS_CHANGED;
    if (task.status !== "to_verify") {
      return { success: false, error: "Task is not in to_verify status" };
    }

    await updateTask(taskUuid, { status: "done" }, {
      actorType: auth.type,
      actorUuid: auth.actorUuid,
    }, task.status);

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true };
  } catch (error) {
    if (error instanceof ApiError && error.code === "MISSING_ACCEPTANCE_CRITERIA") {
      const t = await getTranslations("acceptanceCriteria");
      return { success: false, error: t("atLeastOneRequired") };
    }
    if (error instanceof ApiError && error.code === "INVALID_STATUS_TRANSITION") return { success: false, error: error.message };
    if (error instanceof UnmetCriteriaError) return { success: false, error: error.message };
    if (expectedStatus !== undefined && error instanceof TaskStatusChangedError) return TASK_STATUS_CHANGED;
    logger.error({ err: error }, "Failed to verify task");
    return { success: false, error: "Failed to verify task" };
  }
}

// Assign task to another user
export async function claimTaskToUserAction(taskUuid: string, userUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user") {
    return { success: false, error: "Unauthorized" };
  }
  if (!areIds(userUuid)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    if (task.status !== "open" && task.status !== "assigned") {
      return { success: false, error: "Task is not available for assigning" };
    }

    await claimTask({
      taskUuid,
      companyUuid: auth.companyUuid,
      assigneeType: "user",
      assigneeUuid: userUuid,
      assignedByType: "user",
      assignedByUuid: auth.actorUuid,
    });

    // Record activity
    await createActivity({
      companyUuid: auth.companyUuid,
      projectUuid: task.projectUuid,
      targetType: "task",
      targetUuid: taskUuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      action: "assigned",
      value: { assigneeType: "user", assigneeUuid: userUuid },
    });

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to assign task to user");
    return { success: false, error: error instanceof Error && error.name === "AssigneeAccessError" ? error.message : "Failed to assign task" };
  }
}

// Create a new task
interface CreateTaskInput {
  projectUuid: string;
  title: string;
  description?: string;
  priority?: string;
  storyPoints?: number | null;
  isDeploy?: boolean;
  acceptanceCriteria?: string | null;
  acceptanceCriteriaItems?: AcceptanceCriteriaItemInput[];  // Saved with the task, in one transaction
  ideaUuid?: string | null;  // Direct Idea link (Quick Tasks); validated by task.service
}

// The Idea Select sends "" for "no idea"; treat it (and whitespace) as no link
// so the service never looks up an empty uuid ("Idea not found").
function normalizeIdeaUuid(ideaUuid: string | null | undefined): string | null | undefined {
  if (ideaUuid === undefined || ideaUuid === null) return ideaUuid;
  const trimmed = ideaUuid.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function createTaskAction(input: CreateTaskInput) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  if (!input || !areOptionalIds(input.ideaUuid)) return INVALID_ARGS;
  const denied = await denyUnlessProjectAccess(auth, input.projectUuid, "editor");
  if (denied) return denied;
  const title = input.title ?? "";
  if (typeof title !== "string") return { success: false, error: "Title must be a string" };
  if (title.trim() === "") return { success: false, error: "Title is required" };
  const priority = input.priority === undefined ? "medium" : input.priority;
  if (!["low", "medium", "high"].includes(priority)) {
    return { success: false, error: "Priority must be low, medium, or high" };
  }
  const ideaUuid = normalizeIdeaUuid(input.ideaUuid) ?? null;

  try {
    const params = {
      companyUuid: auth.companyUuid,
      projectUuid: input.projectUuid,
      title: title.trim(),
      description: input.description || null,
      priority,
      storyPoints: input.storyPoints,
      ...(input.isDeploy !== undefined && { isDeploy: input.isDeploy }),
      acceptanceCriteria: input.acceptanceCriteria,
      ideaUuid,
      createdByUuid: auth.actorUuid,
      viewer: auth,
    };
    if (!areAcceptanceCriteriaItems(input.acceptanceCriteriaItems)) return { success: false, error: ACCEPTANCE_CRITERIA_SHAPE_MESSAGE };
    // A person may create a task without criteria; criteria they did enter are saved with it.
    const acceptanceCriteriaItems = normalizeAcceptanceCriteria(input.acceptanceCriteriaItems);
    const task = acceptanceCriteriaItems.length > 0
      ? (await createTaskBatch([{ ...params, acceptanceCriteriaItems }]))[0]
      : await createTask(params);

    // Record activity
    await createActivity({
      companyUuid: auth.companyUuid,
      projectUuid: input.projectUuid,
      targetType: "task",
      targetUuid: task.uuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      action: "task_created",
      ...(ideaUuid ? { value: { ideaUuid } } : {}),
    });

    revalidatePath(`/projects/${input.projectUuid}/tasks`);
    return { success: true, taskUuid: task.uuid };
  } catch (error) {
    logger.error({ err: error }, "Failed to create task");
    // Surface Idea-link validation failures (400/404 ApiError) verbatim.
    return { success: false, error: error instanceof ApiError ? error.message : "Failed to create task" };
  }
}

// Update task editable fields. The edit form sends only what the user changed.
interface UpdateTaskFieldsInput {
  taskUuid: string;
  projectUuid: string;
  title?: string;
  description?: string | null;
  priority?: string;
  storyPoints?: number | null;
  isDeploy?: boolean;
  acceptanceCriteria?: string | null;
  acceptanceCriteriaItems?: AcceptanceCriteriaItemInput[];
  ideaUuid?: string | null;  // Set / change / clear the direct Idea link; omit to leave unchanged
  /** What the form loaded. A changed title, description or set of criteria is refused when the task no longer stores it. */
  loaded?: LoadedTask;
}

export async function updateTaskFieldsAction(input: UpdateTaskFieldsInput) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  if (!input || !areIds(input.projectUuid) || !areOptionalIds(input.ideaUuid) || !isOptionalRecord(input.loaded)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "task", input.taskUuid, "editor");
  if (denied) return denied;

  try {
    const task = await getTaskByUuid(auth.companyUuid, input.taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    // Refuses bad criteria before any lock is taken.
    if (input.acceptanceCriteriaItems !== undefined) {
      await assertReplacementCriteria(auth.companyUuid, input.taskUuid, input.acceptanceCriteriaItems);
    }

    const ideaUuid = normalizeIdeaUuid(input.ideaUuid);
    // Omitted criteria keep their marks.
    await updateTask(input.taskUuid, {
      title: input.title,
      description: input.description,
      priority: input.priority,
      storyPoints: input.storyPoints,
      ...(input.isDeploy !== undefined && { isDeploy: input.isDeploy }),
      acceptanceCriteria: input.acceptanceCriteria,
      ...(ideaUuid !== undefined && { ideaUuid }),
    }, {
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      auth,
    }, task.status, { criteria: input.acceptanceCriteriaItems, loaded: input.loaded });

    revalidatePath(`/projects/${input.projectUuid}/tasks`);
    return { success: true };
  } catch (error) {
    if (error instanceof EditConflictError) {
      return { success: false, error: error.message, reason: "changedSinceLoaded" as const };
    }
    return { success: false, error: actionErrorText(error, "Failed to update task") };
  }
}

// Delete a task
export async function deleteTaskAction(taskUuid: string, projectUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    await deleteTask(taskUuid, auth);
    revalidatePath(`/projects/${projectUuid}/tasks`);
    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to delete task");
    return { success: false, error: "Failed to delete task" };
  }
}

// Candidate Ideas for a Quick Task's direct Idea link (create / edit Idea Select).
// Same-project, non-container (theme) ideas only — the service rejects theme
// links, so they are never offered. Lightweight {uuid,title} rows.
const TASK_IDEA_OPTIONS_LIMIT = 200;

export async function getTaskIdeaOptionsAction(projectUuid: string): Promise<{
  success: boolean;
  data: { uuid: string; title: string }[];
  hasMore: boolean;
  error?: string;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, data: [], hasMore: false, error: "Unauthorized" };
  }
  if (await denyUnlessProjectAccess(auth, projectUuid, "viewer")) {
    return { success: false, data: [], hasMore: false, error: "Forbidden" };
  }

  try {
    const { ideas, total } = await listIdeas({
      companyUuid: auth.companyUuid,
      projectUuid,
      skip: 0,
      take: TASK_IDEA_OPTIONS_LIMIT,
      viewer: auth,
    });
    return {
      success: true,
      data: ideas
        .filter((idea) => !idea.isContainer)
        .map((idea) => ({ uuid: idea.uuid, title: idea.title })),
      hasMore: total > ideas.length,
    };
  } catch (error) {
    logger.error({ err: error }, "Failed to get task idea options");
    return { success: false, data: [], hasMore: false, error: "Failed to load ideas" };
  }
}

// Get assignable agents and users (for assign modal).
// Returns every agent in the company — no role gating. The agent's
// permission set still gates what it can actually do once assigned.
export async function getDeveloperAgentsAction() {
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user") {
    return { agents: [], users: [] };
  }

  try {
    const [agents, users] = await Promise.all([
      getAssignableAgents(auth.companyUuid, "task:write", auth.actorUuid),
      getCompanyUsers(auth.companyUuid),
    ]);
    return {
      agents,
      users,
      currentUserUuid: auth.actorUuid,
    };
  } catch (error) {
    logger.error({ err: error }, "Failed to get assignable agents");
    return { agents: [], users: [] };
  }
}

// The agent's instances for the assign dialog's folder picker, and the folder it shows for `taskUuid`.
export async function getAgentInstancesAction(agentUuid: string, projectUuid?: string, taskUuid?: string): Promise<AgentInstances> {
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user" || !areIds(agentUuid) || !areOptionalIds(taskUuid)) return NO_AGENT_INSTANCES;
  if (projectUuid && (await denyUnlessProjectAccess(auth, projectUuid, "viewer"))) return NO_AGENT_INSTANCES;
  if (taskUuid && (await denyUnlessEntityAccess(auth, "task", taskUuid, "viewer"))) return NO_AGENT_INSTANCES;
  return getAgentInstances(auth as UserAuthContext, agentUuid, projectUuid, taskUuid);
}

/** Pass null to clear the current block. */
export async function setTaskBlockAction(
  taskUuid: string,
  input: unknown,
): Promise<{ success: true; data: TaskBlock | null } | { success: false; error: string; reason?: TaskBlockRefusal; host?: string }> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;
  try {
    if (input && typeof input === "object" && "waitingOn" in input && input.waitingOn === "unchanged") {
      const data = await setTaskBlock(auth, taskUuid, { ...input, waitingOn: undefined }, { keepWaitingOn: true });
      return { success: true, data };
    }
    if (input !== null) return { success: true, data: await setTaskBlock(auth, taskUuid, input) };
    await clearTaskBlock(auth, taskUuid);
    return { success: true, data: null };
  } catch (error) {
    if (error instanceof TaskBlockRefused) return { success: false, error: error.message, reason: error.reason, host: error.host };
    if (error instanceof ApiError) return { success: false, error: error.message };
    throw error;
  }
}
