// Decides which folder an assignment to an agent is pinned to. Every action, route and tool that lets a caller
// assign or re-pin work goes through here.

import { resolveAssigneeAgentUuid } from "@/lib/uuid-resolver";
import { mayReadConnections, requirePinnableInstance } from "@/services/daemon-connection.service";
import { resolveProjectAgentCwdTarget } from "@/services/project-agent-cwd.service";
import type { AuthContext } from "@/types/auth";

/** The task or idea as it is stored before the assignment. */
export interface AssignableWork {
  projectUuid: string;
  assigneeType: string | null;
  assigneeUuid: string | null;
  cwdSource: string | null;
  cwdHost: string | null;
  runtimeCwd: string | null;
}

/** What `claimTask`, `claimIdea` and `assignIdea` store. Empty for a plain assignment to the agent. */
export interface AssignmentPin {
  instanceUuid?: string;
  cwdSource?: string | null;
  cwdHost?: string | null;
  runtimeCwd?: string | null;
}

export interface AssignmentTarget {
  pin: AssignmentPin;
  /** The part of `pin` that an answer to the caller may name. */
  shownPin: AssignmentPin;
}

async function isPinnedToAgent(auth: AuthContext, work: AssignableWork, agentUuid: string): Promise<boolean> {
  return work.assigneeType === "agent_instance"
    && (await resolveAssigneeAgentUuid(auth.companyUuid, work.assigneeType, work.assigneeUuid)) === agentUuid;
}

/** The project's fixed folder for the agent: the user's own, or the owner's when an agent assigns. */
async function fixedFolderPin(auth: AuthContext, projectUuid: string, agentUuid: string): Promise<AssignmentPin | null> {
  const actorUserUuid = auth.type === "agent" ? auth.ownerUuid : auth.actorUuid;
  if (!actorUserUuid) return null;
  const target = await resolveProjectAgentCwdTarget({ companyUuid: auth.companyUuid, actorUserUuid, projectUuid, agentUuid });
  if (target.source !== "project_fixed") return null;
  return {
    ...(target.agentInstanceUuid ? { instanceUuid: target.agentInstanceUuid } : {}),
    cwdSource: target.source,
    cwdHost: target.host,
    runtimeCwd: target.cwd,
  };
}

/**
 * The target of an assignment to `agentUuid`: the project's fixed folder, else the instance the caller chose, else
 * none. Throws "Agent instance not found" for an instance the caller may not pin to.
 */
export async function resolveAssignmentTarget(
  auth: AuthContext,
  work: AssignableWork,
  agentUuid: string,
  instanceUuid?: string | null,
): Promise<AssignmentTarget> {
  // The caller sees a plain assignment here, so assigning the same agent again must not clear the pin.
  if (!instanceUuid && (await isPinnedToAgent(auth, work, agentUuid)) && !(await mayReadConnections(auth, agentUuid))) {
    const { assigneeUuid, cwdSource, cwdHost, runtimeCwd } = work;
    return { pin: { instanceUuid: assigneeUuid!, cwdSource, cwdHost, runtimeCwd }, shownPin: {} };
  }
  let pin = await fixedFolderPin(auth, work.projectUuid, agentUuid);
  if (!pin && instanceUuid) await requirePinnableInstance(auth, agentUuid, instanceUuid);
  pin ??= instanceUuid ? { instanceUuid } : {};
  return { pin, shownPin: pin };
}

/**
 * The pin for a re-pin before a wake, or null when the work must stay as it is: with a fixed folder saved, work
 * that is already pinned to the agent keeps its folder. Throws like `resolveAssignmentTarget`.
 */
export async function resolveRepin(
  auth: AuthContext,
  work: AssignableWork,
  agentUuid: string,
  instanceUuid: string,
): Promise<AssignmentPin | null> {
  const { pin } = await resolveAssignmentTarget(auth, work, agentUuid, instanceUuid);
  return pin.cwdSource && (await isPinnedToAgent(auth, work, agentUuid)) ? null : pin;
}

/** The pin as the `assigned` activity stores it. Readers get it through `activitiesForViewer`. */
export function pinActivityValue(agentUuid: string, { instanceUuid, cwdSource, cwdHost, runtimeCwd }: AssignmentPin) {
  return {
    ...(instanceUuid ? { instanceUuid } : {}),
    ...(cwdSource
      ? {
          resolvedCwdAgentUuid: agentUuid,
          resolvedCwdSource: cwdSource,
          resolvedCwdHost: cwdHost ?? null,
          resolvedRuntimeCwd: runtimeCwd ?? null,
        }
      : {}),
  };
}
