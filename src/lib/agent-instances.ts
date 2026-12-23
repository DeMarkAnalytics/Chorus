import type { InstanceCandidate } from "@/components/agent-presence/instance-picker";
import logger from "@/lib/logger";
import { resolveProjectFolder } from "@/services/assignment-target.service";
import { listConnectionsForAgent, mayReadConnections } from "@/services/daemon-connection.service";
import { getProjectAccess } from "@/services/project-access.service";
import { resolveProjectAgentCwdTarget, type ResolvedProjectAgentCwdTarget } from "@/services/project-agent-cwd.service";
import type { UserAuthContext } from "@/types/auth";

/** The pinned idea that a task follows. */
export interface FollowedIdea {
  /** False for an idea below the root: the task runs where its session is online, else in the owner's fixed folder. */
  isRoot: boolean;
  /** Null when the user can't open the idea. */
  link: { uuid: string; title: string; projectUuid: string } | null;
}

export interface AgentInstances {
  canPin: boolean;
  instances: InstanceCandidate[];
  resolvedTarget: ResolvedProjectAgentCwdTarget | null;
  /** Set when `resolvedTarget` is the folder of the task's idea. */
  followedIdea?: FollowedIdea;
}

export const NO_AGENT_INSTANCES: AgentInstances = { canPin: false, instances: [], resolvedTarget: null };

async function ideaLink(
  auth: UserAuthContext,
  { uuid, title, projectUuid }: NonNullable<FollowedIdea["link"]>,
): Promise<FollowedIdea["link"]> {
  const { level } = await getProjectAccess(auth, projectUuid);
  return level === "none" ? null : { uuid, title, projectUuid };
}

/**
 * An agent's instances for the assign dialogs; `canPin` is false when the user may not manage the
 * agent. With `taskUuid`, the target is the folder to show for that task. The caller checks access to
 * the project and the task first.
 */
export async function getAgentInstances(
  auth: UserAuthContext,
  agentUuid: string,
  projectUuid?: string,
  taskUuid?: string,
): Promise<AgentInstances> {
  try {
    if (!(await mayReadConnections(auth, agentUuid))) return NO_AGENT_INSTANCES;
    const [connections, folder] = await Promise.all([
      listConnectionsForAgent(auth.companyUuid, agentUuid),
      projectUuid ? resolveProjectFolder(auth, projectUuid, agentUuid, taskUuid) : null,
    ]);
    const pinned = folder?.pinnedIdea;
    const idea = pinned?.idea;
    const ideaTarget = idea && await resolveProjectAgentCwdTarget({
      companyUuid: auth.companyUuid,
      actorUserUuid: auth.actorUuid,
      projectUuid: idea.projectUuid,
      agentUuid,
      registeredInstanceUuid: idea.assigneeUuid,
      registeredHost: idea.cwdHost,
      registeredRuntimeCwd: idea.runtimeCwd,
    });
    return {
      canPin: true,
      instances: connections.map((c) => ({
        connectionUuid: c.uuid,
        agentInstanceUuid: c.agentInstanceUuid,
        host: c.host,
        cwd: c.cwd,
        effectiveStatus: c.effectiveStatus,
      })),
      resolvedTarget: ideaTarget ?? folder?.target ?? null,
      ...(pinned ? { followedIdea: { isRoot: pinned.isRoot, link: await ideaLink(auth, pinned.idea) } } : {}),
    };
  } catch (error) {
    logger.error({ err: error }, "Failed to get agent instances");
    return { ...NO_AGENT_INSTANCES, canPin: true };
  }
}
