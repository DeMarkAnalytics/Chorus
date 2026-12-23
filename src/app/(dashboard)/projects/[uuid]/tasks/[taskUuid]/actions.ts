"use server";

import { revalidatePath } from "next/cache";
import { getServerAuthContext } from "@/lib/auth-server";
import { claimTask, getTaskByUuid, updateTask, releaseTask, createTask, createTaskBatch, deleteTask, assertReplacementCriteria, type LoadedTask } from "@/services/task.service";
import { getAssignableAgents, getCompanyUsers } from "@/services/agent.service";
import { requirePinnableInstance } from "@/services/daemon-connection.service";
import { resolveProjectAgentCwdTarget } from "@/services/project-agent-cwd.service";
import { createActivity } from "@/services/activity.service";
import { listIdeas } from "@/services/idea.service";
import { normalizeAcceptanceCriteria, type AcceptanceCriteriaItemInput } from "@/lib/acceptance-criteria";
import { getAgentInstances, NO_AGENT_INSTANCES, type AgentInstances } from "@/lib/agent-instances";
import logger from "@/lib/logger";
import { ApiError } from "@/lib/api-handler";
import { areIds, areOptionalIds, INVALID_ARGS } from "@/lib/action-args";
import { denyUnlessEntityAccess, denyUnlessProjectAccess } from "@/lib/project-access-action";
import type { UserAuthContext } from "@/types/auth";
import { OpenQuestionRoundError } from "@/services/question-round-gate";
import { UnmetCriteriaError } from "@/services/unmet-criteria-error";
import { UnresolvedDependenciesError } from "@/services/unresolved-dependencies-error";
import { EditConflictError } from "@/services/edit-conflict-error";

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

// Claim task to a specific agent, optionally pinning a DURABLE AgentInstance
// (the (agent, host, cwd) place) for the autonomous wake. When `instanceUuid` is
// given the row is persisted as assigneeType="agent_instance"/assigneeUuid=<that
// uuid> (checked by requirePinnableInstance); omitting it assigns the plain
// agent. The InstancePicker only offers ONLINE instances, so a pin is always to a
// reachable place; a fully-offline agent shows no picker and assigns plainly.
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

    const target = await resolveProjectAgentCwdTarget({
      companyUuid: auth.companyUuid,
      actorUserUuid: auth.actorUuid,
      projectUuid: task.projectUuid,
      agentUuid,
    });
    let resolvedInstanceUuid = instanceUuid;
    if (target.source === "project_fixed") {
      resolvedInstanceUuid = target.agentInstanceUuid;
    } else if (instanceUuid) {
      await requirePinnableInstance(auth, agentUuid, instanceUuid);
    }

    await claimTask({
      taskUuid,
      companyUuid: auth.companyUuid,
      assigneeType: "agent",
      assigneeUuid: agentUuid,
      assignedByType: "user",
      assignedByUuid: auth.actorUuid,
      // Thread the durable AgentInstance pin. claimTask promotes the row to assigneeType="agent_instance"; with
      // no instanceUuid the assignment stays a plain agent (also the path that
      // reverts a prior instance pin back to the plain agent on re-assignment).
      instanceUuid: resolvedInstanceUuid ?? undefined,
      cwdSource: target.source === "project_fixed" ? target.source : null,
      cwdHost: target.source === "project_fixed" ? target.host : null,
      runtimeCwd: target.source === "project_fixed" ? target.cwd : null,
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
      value: {
        assigneeType: "agent",
        assigneeUuid: agentUuid,
        // Record the durable instance pin in the activity value so the timeline
        // reflects which place was chosen (omitted when un-pinned).
        ...(resolvedInstanceUuid ? { instanceUuid: resolvedInstanceUuid } : {}),
        ...(target.source === "project_fixed"
          ? {
              resolvedCwdAgentUuid: target.agentUuid,
              resolvedCwdSource: target.source,
              resolvedCwdHost: target.host,
              resolvedRuntimeCwd: target.cwd,
            }
          : {}),
      },
    });

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to claim task to agent");
    return { success: false, error: error instanceof Error && error.name === "AssigneeAccessError" ? error.message : "Failed to claim task" };
  }
}

// Pin a task's assignee to a specific DURABLE AgentInstance WITHOUT waking the
// agent (pin-cwd-before-wake, D2). This is the non-waking sibling of
// `claimTaskToAgentAction`: it calls the same non-waking `claimTask` service
// (which promotes the row to assigneeType="agent_instance" via
// resolveTaskAssigneeFields and emits only emitChange('updated')) but
// DELIBERATELY omits the `createActivity({action:"assigned"})` call — that
// activity is what triggers the wake today. The result is a durably-pinned task
// that has NOT been woken; the caller (the pin-then-wake button flow) fires the
// wake as a separate step. `requirePinnableInstance` checks `instanceUuid` before
// any write.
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

    await requirePinnableInstance(auth, agentUuid, instanceUuid);
    await claimTask({
      taskUuid,
      companyUuid: auth.companyUuid,
      assigneeType: "agent",
      assigneeUuid: agentUuid,
      assignedByType: "user",
      assignedByUuid: auth.actorUuid,
      instanceUuid,
    });

    // NO createActivity({action:"assigned"}) here — that activity is what wakes
    // the daemon today. This action pins only; the wake is a separate step.

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to reassign task instance (no wake)");
    return { success: false, error: error instanceof Error && error.name === "AssigneeAccessError" ? error.message : "Failed to reassign task" };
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

    // Only assigned or in_progress tasks can be released
    if (task.status !== "assigned" && task.status !== "in_progress") {
      return { success: false, error: "Task is not in assigned status" };
    }

    // Release task
    await releaseTask(taskUuid);

    // Record activity
    await createActivity({
      companyUuid: auth.companyUuid,
      projectUuid: task.projectUuid,
      targetType: "task",
      targetUuid: taskUuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      action: "released",
    });

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to release task");
    return { success: false, error: "Failed to release task" };
  }
}

export async function updateTaskStatusAction(taskUuid: string, newStatus: string) {
  if (newStatus === "done") return verifyTaskAction(taskUuid);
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

    await updateTask(taskUuid, { status: newStatus }, { actorType: auth.type, actorUuid: auth.actorUuid, auth }, task.status);

    // Record activity
    await createActivity({
      companyUuid: auth.companyUuid,
      projectUuid: task.projectUuid,
      targetType: "task",
      targetUuid: taskUuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      action: "status_changed",
      value: { status: newStatus },
    });

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true };
  } catch (error) {
    if (error instanceof OpenQuestionRoundError) return { success: false, error: error.message, openRoundNumber: error.roundNumber };
    if (error instanceof UnresolvedDependenciesError) {
      return { success: false, error: error.message, blocked: true, blockers: error.blockers };
    }
    logger.error({ err: error }, "Failed to update task status");
    return { success: false, error: "Failed to update task status" };
  }
}

// Verify task (to_verify -> done) - Human only
export async function verifyTaskAction(taskUuid: string) {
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
    if (error instanceof UnmetCriteriaError) return { success: false, error: error.message };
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
  if (!areOptionalIds(input.ideaUuid)) return INVALID_ARGS;
  const denied = await denyUnlessProjectAccess(auth, input.projectUuid, "editor");
  if (denied) return denied;
  const ideaUuid = normalizeIdeaUuid(input.ideaUuid) ?? null;

  try {
    const params = {
      companyUuid: auth.companyUuid,
      projectUuid: input.projectUuid,
      title: input.title,
      description: input.description || null,
      priority: input.priority || "medium",
      storyPoints: input.storyPoints,
      ...(input.isDeploy !== undefined && { isDeploy: input.isDeploy }),
      acceptanceCriteria: input.acceptanceCriteria,
      ideaUuid,
      createdByUuid: auth.actorUuid,
    };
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
  if (!areOptionalIds(input.ideaUuid)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "task", input.taskUuid, "editor");
  if (denied) return denied;

  try {
    const task = await getTaskByUuid(auth.companyUuid, input.taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    // Checked before the fields are saved, so refused criteria leave the task as it was.
    if (input.acceptanceCriteriaItems !== undefined) {
      await assertReplacementCriteria(auth.companyUuid, input.taskUuid, input.acceptanceCriteriaItems);
    }

    const ideaUuid = normalizeIdeaUuid(input.ideaUuid);
    // Structured acceptance criteria are replaced only when the client sends
    // them (i.e. they actually changed). Omitting the field leaves the existing
    // criteria — and their dev/admin verification marks — untouched. They are
    // saved in the same transaction as the fields, so a refusal saves neither.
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
    logger.error({ err: error }, "Failed to update task");
    return { success: false, error: error instanceof Error ? error.message : "Failed to update task" };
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

    await deleteTask(taskUuid);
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

// The agent's instances for the assign dialog's folder picker.
export async function getAgentInstancesAction(agentUuid: string, projectUuid?: string): Promise<AgentInstances> {
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user" || !areIds(agentUuid)) return NO_AGENT_INSTANCES;
  if (projectUuid && (await denyUnlessProjectAccess(auth, projectUuid, "viewer"))) return NO_AGENT_INSTANCES;
  return getAgentInstances(auth as UserAuthContext, agentUuid, projectUuid);
}
