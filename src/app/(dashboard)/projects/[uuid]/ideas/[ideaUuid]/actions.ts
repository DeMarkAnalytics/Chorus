"use server";

import { revalidatePath } from "next/cache";
import { getServerAuthContext } from "@/lib/auth-server";
import { assignIdea, releaseIdea, getIdeaByUuid } from "@/services/idea.service";
import { allowSetToStart } from "@/services/task-set.service";
import { getAssignableAgents, getCompanyUsers } from "@/services/agent.service";
import { pinActivityValue, resolveAssignmentTarget, resolveRepin } from "@/services/assignment-target.service";
import { createActivity } from "@/services/activity.service";
import { actionErrorText } from "@/lib/action-error";
import { ApiError } from "@/lib/api-handler";
import { getAgentInstances, NO_AGENT_INSTANCES, type AgentInstances } from "@/lib/agent-instances";
import logger from "@/lib/logger";
import { areIds, areOptionalIds, INVALID_ARGS } from "@/lib/action-args";
import { denyUnlessEntityAccess, denyUnlessProjectAccess } from "@/lib/project-access-action";
import type { UserAuthContext } from "@/types/auth";

export async function claimIdeaAction(ideaUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "idea", ideaUuid, "editor");
  if (denied) return denied;

  try {
    // Validate idea exists and belongs to this company
    const idea = await getIdeaByUuid(auth.companyUuid, ideaUuid);
    if (!idea) {
      return { success: false, error: "Idea not found" };
    }

    await assignIdea({
      ideaUuid,
      companyUuid: auth.companyUuid,
      assigneeType: auth.type,
      assigneeUuid: auth.actorUuid,
      assignedByType: "user",
      assignedByUuid: auth.actorUuid,
    });

    await createActivity({
      companyUuid: auth.companyUuid,
      projectUuid: idea.projectUuid,
      targetType: "idea",
      targetUuid: ideaUuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      action: "assigned",
      value: { assigneeType: auth.type, assigneeUuid: auth.actorUuid },
    });

    revalidatePath(`/projects/${idea.projectUuid}/ideas/${ideaUuid}`);
    revalidatePath(`/projects/${idea.projectUuid}/ideas`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to claim idea");
    return { success: false, error: error instanceof Error && error.name === "AssigneeAccessError" ? error.message : "Failed to claim idea" };
  }
}

// Assigns the idea to an agent and wakes it. `resolveAssignmentTarget` decides which folder it is pinned to.
export async function claimIdeaToAgentAction(
  ideaUuid: string,
  agentUuid: string,
  instanceUuid?: string | null,
) {
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user") {
    return { success: false, error: "Unauthorized" };
  }
  if (!areIds(agentUuid) || !areOptionalIds(instanceUuid)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "idea", ideaUuid, "editor");
  if (denied) return denied;

  try {
    const idea = await getIdeaByUuid(auth.companyUuid, ideaUuid);
    if (!idea) {
      return { success: false, error: "Idea not found" };
    }

    const pin = await resolveAssignmentTarget(auth, idea, agentUuid, instanceUuid);
    await assignIdea({
      ideaUuid,
      companyUuid: auth.companyUuid,
      assigneeType: "agent",
      assigneeUuid: agentUuid,
      assignedByType: "user",
      assignedByUuid: auth.actorUuid,
      ...pin,
    });

    await createActivity({
      companyUuid: auth.companyUuid,
      projectUuid: idea.projectUuid,
      targetType: "idea",
      targetUuid: ideaUuid,
      actorType: "user",
      actorUuid: auth.actorUuid,
      action: "assigned",
      value: {
        assigneeType: "agent",
        assigneeUuid: agentUuid,
        ...pinActivityValue(agentUuid, pin),
      },
    });

    revalidatePath(`/projects/${idea.projectUuid}/ideas/${ideaUuid}`);
    revalidatePath(`/projects/${idea.projectUuid}/ideas`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to claim idea to agent");
    return { success: false, error: error instanceof Error && error.name === "AssigneeAccessError" ? error.message : "Failed to claim idea" };
  }
}

// Pins the idea to a folder before a wake.
export async function reassignIdeaInstanceNoWakeAction(
  ideaUuid: string,
  agentUuid: string,
  instanceUuid: string,
) {
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user") {
    return { success: false, error: "Unauthorized" };
  }
  if (!areIds(agentUuid, instanceUuid)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "idea", ideaUuid, "editor");
  if (denied) return denied;

  try {
    const idea = await getIdeaByUuid(auth.companyUuid, ideaUuid);
    if (!idea) {
      return { success: false, error: "Idea not found" };
    }

    const pin = await resolveRepin(auth, idea, agentUuid, instanceUuid);
    if (!pin) return { success: true };
    await assignIdea({
      ideaUuid,
      companyUuid: auth.companyUuid,
      assigneeType: "agent",
      assigneeUuid: agentUuid,
      assignedByType: "user",
      assignedByUuid: auth.actorUuid,
      ...pin,
      allowElaboratedInstanceRepin: true,
    });

    // NO createActivity({action:"assigned"}) here — that activity is what wakes
    // the daemon today. This action pins only; the wake is a separate step.

    revalidatePath(`/projects/${idea.projectUuid}/ideas/${ideaUuid}`);
    revalidatePath(`/projects/${idea.projectUuid}/ideas`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to reassign idea instance (no wake)");
    return { success: false, error: error instanceof Error && error.name === "AssigneeAccessError" ? error.message : "Failed to reassign idea" };
  }
}

// Claim idea to a specific user (all their PM agents can see it)
export async function claimIdeaToUserAction(ideaUuid: string, userUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user") {
    return { success: false, error: "Unauthorized" };
  }
  if (!areIds(userUuid)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "idea", ideaUuid, "editor");
  if (denied) return denied;

  try {
    const idea = await getIdeaByUuid(auth.companyUuid, ideaUuid);
    if (!idea) {
      return { success: false, error: "Idea not found" };
    }

    await assignIdea({
      ideaUuid,
      companyUuid: auth.companyUuid,
      assigneeType: "user",
      assigneeUuid: userUuid,
      assignedByType: "user",
      assignedByUuid: auth.actorUuid,
    });

    revalidatePath(`/projects/${idea.projectUuid}/ideas/${ideaUuid}`);
    revalidatePath(`/projects/${idea.projectUuid}/ideas`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to claim idea to user");
    return { success: false, error: error instanceof Error && error.name === "AssigneeAccessError" ? error.message : "Failed to claim idea" };
  }
}

// Release idea (clear assignee; completed lifecycle state is preserved)
export async function releaseIdeaAction(ideaUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "idea", ideaUuid, "editor");
  if (denied) return denied;

  try {
    const idea = await getIdeaByUuid(auth.companyUuid, ideaUuid);
    if (!idea) {
      return { success: false, error: "Idea not found" };
    }

    await releaseIdea(idea.uuid);

    revalidatePath(`/projects/${idea.projectUuid}/ideas/${ideaUuid}`);
    revalidatePath(`/projects/${idea.projectUuid}/ideas`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to release idea");
    return { success: false, error: "Failed to release idea" };
  }
}

// Get assignable agents and users for the assign-idea modal.
// No role gating — any agent the caller owns is selectable. The agent's
// permission set still gates what it can actually do once assigned.
export async function getPmAgentsAction() {
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user") {
    return { agents: [], users: [] };
  }

  try {
    const [agents, users] = await Promise.all([
      getAssignableAgents(auth.companyUuid, "idea:write", auth.actorUuid),
      getCompanyUsers(auth.companyUuid),
    ]);
    return { agents, users };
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

/**
 * Lets a waiting set of tasks start. The service checks that the caller is a person with editor access, and the reason.
 * A refusal comes back with its code, so that the dialog can say it in the reader's language.
 */
export async function allowSetToStartAction(setUuid: string, reason: string) {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false as const, error: "Unauthorized" };
  if (!areIds(setUuid)) return INVALID_ARGS;
  try {
    return { success: true as const, set: await allowSetToStart(auth, setUuid, reason) };
  } catch (error) {
    return {
      success: false as const,
      error: actionErrorText(error, "Failed to let the set start"),
      ...(error instanceof ApiError && { code: error.code }),
    };
  }
}
