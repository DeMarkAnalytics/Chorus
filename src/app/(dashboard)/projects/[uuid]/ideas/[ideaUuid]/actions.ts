"use server";

import { revalidatePath } from "next/cache";
import { getServerAuthContext } from "@/lib/auth-server";
import { assignIdea, releaseIdea, getIdeaByUuid } from "@/services/idea.service";
import { getAssignableAgents, getCompanyUsers } from "@/services/agent.service";
import { requirePinnableInstance } from "@/services/daemon-connection.service";
import { resolveProjectAgentCwdTarget } from "@/services/project-agent-cwd.service";
import { createActivity } from "@/services/activity.service";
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

// Claim idea to a specific agent, optionally pinning a DURABLE AgentInstance (the
// (agent, host, cwd) place). The idea is the authoritative pin ROOT: when
// `instanceUuid` is given the row is persisted as
// assigneeType="agent_instance"/assigneeUuid=<that uuid> (checked by
// requirePinnableInstance), and proposals/tasks/wakes for the same agent inherit it.
// Omitting it assigns the plain agent — which is also the path that REVERTS a
// prior instance pin back to the plain agent on re-assignment. The InstancePicker
// only offers ONLINE instances, so a pin is always to a reachable place.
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

    const target = await resolveProjectAgentCwdTarget({
      companyUuid: auth.companyUuid,
      actorUserUuid: auth.actorUuid,
      projectUuid: idea.projectUuid,
      agentUuid,
    });
    let resolvedInstanceUuid = instanceUuid;
    if (target.source === "project_fixed") {
      resolvedInstanceUuid = target.agentInstanceUuid;
    } else if (instanceUuid) {
      await requirePinnableInstance(auth, agentUuid, instanceUuid);
    }

    await assignIdea({
      ideaUuid,
      companyUuid: auth.companyUuid,
      assigneeType: "agent",
      assigneeUuid: agentUuid,
      assignedByType: "user",
      assignedByUuid: auth.actorUuid,
      instanceUuid: resolvedInstanceUuid ?? undefined,
      cwdSource: target.source === "project_fixed" ? target.source : null,
      cwdHost: target.source === "project_fixed" ? target.host : null,
      runtimeCwd: target.source === "project_fixed" ? target.cwd : null,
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

    revalidatePath(`/projects/${idea.projectUuid}/ideas/${ideaUuid}`);
    revalidatePath(`/projects/${idea.projectUuid}/ideas`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to claim idea to agent");
    return { success: false, error: error instanceof Error && error.name === "AssigneeAccessError" ? error.message : "Failed to claim idea" };
  }
}

// Pin an idea's assignee to a specific DURABLE AgentInstance WITHOUT waking the
// agent (pin-cwd-before-wake, D2). This is the non-waking sibling of
// `claimIdeaToAgentAction`: it calls the same non-waking `assignIdea` service
// (which promotes the row to assigneeType="agent_instance" via
// resolveAssigneeFields and emits only emitChange('updated')) but DELIBERATELY
// omits the `createActivity({action:"assigned"})` call — that activity is what
// triggers the wake today. The result is a durably-pinned idea that has NOT been
// woken; the caller (the pin-then-wake button flow) fires the wake as a separate
// step. `requirePinnableInstance` checks `instanceUuid` before any write.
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

    await requirePinnableInstance(auth, agentUuid, instanceUuid);
    await assignIdea({
      ideaUuid,
      companyUuid: auth.companyUuid,
      assigneeType: "agent",
      assigneeUuid: agentUuid,
      assignedByType: "user",
      assignedByUuid: auth.actorUuid,
      instanceUuid,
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
