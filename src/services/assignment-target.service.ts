// Decides which folder an assignment to an agent is pinned to, for the actions, routes and tools that assign or
// re-pin a task or idea. Team handoff and research choose their folder in their own services.

import { resolveAssigneeAgentUuid } from "@/lib/uuid-resolver";
import { mayReadConnections, requirePinnableInstance } from "@/services/daemon-connection.service";
import { getIdeaByUuid } from "@/services/idea.service";
import { resolveRootIdea } from "@/services/lineage.service";
import { membershipPrincipal } from "@/services/project-access.service";
import { resolveProjectAgentCwdTarget, type ResolvedProjectAgentCwdTarget } from "@/services/project-agent-cwd.service";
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

async function isPinnedToAgent(auth: AuthContext, work: Pick<AssignableWork, "assigneeType" | "assigneeUuid">, agentUuid: string): Promise<boolean> {
  return work.assigneeType === "agent_instance"
    && (await resolveAssigneeAgentUuid(auth.companyUuid, work.assigneeType, work.assigneeUuid)) === agentUuid;
}

type Idea = NonNullable<Awaited<ReturnType<typeof getIdeaByUuid>>>;

/** The idea that the task's wakes follow for the agent: its root idea or its own idea, if that is pinned to the agent. */
async function findPinnedIdea(auth: AuthContext, taskUuid: string, agentUuid: string): Promise<Idea | null> {
  const { directIdeaUuid, rootIdeaUuid } = await resolveRootIdea(auth.companyUuid, "task", taskUuid);
  // The root idea first: a task's wake takes its pin before it looks at the task's own idea.
  for (const ideaUuid of new Set([rootIdeaUuid, directIdeaUuid])) {
    const idea = ideaUuid ? await getIdeaByUuid(auth.companyUuid, ideaUuid) : null;
    if (idea && (await isPinnedToAgent(auth, idea, agentUuid))) return idea;
  }
  return null;
}

/**
 * The project's folder target for the agent: the user's own, or the owner's when an agent assigns. `pinnedIdea` is
 * the idea that `followingTaskUuid` follows instead of a saved fixed folder. Doesn't check access to that idea.
 */
export async function resolveFolderTarget(
  auth: AuthContext,
  projectUuid: string,
  agentUuid: string,
  followingTaskUuid?: string,
): Promise<{ target: ResolvedProjectAgentCwdTarget | null; pinnedIdea: Idea | null }> {
  const actorUserUuid = membershipPrincipal(auth);
  if (!actorUserUuid) return { target: null, pinnedIdea: null };
  const params = { companyUuid: auth.companyUuid, actorUserUuid, projectUuid, agentUuid };
  const target = await resolveProjectAgentCwdTarget(params);
  const pinnedIdea = target.source === "project_fixed" && followingTaskUuid
    ? await findPinnedIdea(auth, followingTaskUuid, agentUuid) : null;
  if (!pinnedIdea) return { target, pinnedIdea };
  return {
    target: await resolveProjectAgentCwdTarget({
      ...params,
      registeredInstanceUuid: pinnedIdea.assigneeUuid,
      registeredHost: pinnedIdea.cwdHost,
      registeredRuntimeCwd: pinnedIdea.runtimeCwd,
    }),
    pinnedIdea,
  };
}

/**
 * The target of an assignment to `agentUuid`: the project's fixed folder, else the instance the caller chose, else
 * none. Throws "Agent instance not found" for an instance the caller may not pin to. The pin may be one the caller
 * can't see, so take what you answer from the updated work.
 *
 * With `followingTaskUuid`, the fixed folder doesn't apply to a task whose own idea or root idea is already pinned
 * to the agent.
 */
export async function resolveAssignmentTarget(
  auth: AuthContext,
  work: AssignableWork,
  agentUuid: string,
  instanceUuid?: string | null,
  followingTaskUuid?: string,
): Promise<AssignmentPin> {
  // The caller sees a plain assignment here, so assigning the same agent again must not clear the pin.
  if (!instanceUuid && (await isPinnedToAgent(auth, work, agentUuid)) && !(await mayReadConnections(auth, agentUuid))) {
    const { assigneeUuid, cwdSource, cwdHost, runtimeCwd } = work;
    return { instanceUuid: assigneeUuid!, cwdSource, cwdHost, runtimeCwd };
  }
  const { target } = await resolveFolderTarget(auth, work.projectUuid, agentUuid, followingTaskUuid);
  if (target?.source === "project_fixed") {
    return {
      ...(target.agentInstanceUuid ? { instanceUuid: target.agentInstanceUuid } : {}),
      cwdSource: target.source,
      cwdHost: target.host,
      runtimeCwd: target.cwd,
    };
  }
  if (!instanceUuid) return {};
  await requirePinnableInstance(auth, agentUuid, instanceUuid);
  return { instanceUuid };
}

/**
 * The pin for a re-pin before a wake, or null when the work must stay as it is: when the fixed folder applies, work
 * that is already pinned to the agent keeps its own folder. Throws like `resolveAssignmentTarget`.
 */
export async function resolveRepin(
  auth: AuthContext,
  work: AssignableWork,
  agentUuid: string,
  instanceUuid: string,
  followingTaskUuid?: string,
): Promise<AssignmentPin | null> {
  const pin = await resolveAssignmentTarget(auth, work, agentUuid, instanceUuid, followingTaskUuid);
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
