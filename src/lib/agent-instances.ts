import type { InstanceCandidate } from "@/components/agent-presence/instance-picker";
import logger from "@/lib/logger";
import { listConnectionsForAgent, mayReadConnections } from "@/services/daemon-connection.service";
import { resolveProjectAgentCwdTarget, type ResolvedProjectAgentCwdTarget } from "@/services/project-agent-cwd.service";
import type { UserAuthContext } from "@/types/auth";

export interface AgentInstances {
  canPin: boolean;
  instances: InstanceCandidate[];
  resolvedTarget: ResolvedProjectAgentCwdTarget | null;
}

export const NO_AGENT_INSTANCES: AgentInstances = { canPin: false, instances: [], resolvedTarget: null };

/**
 * The agent's instances (online and offline) for the task and idea assign dialogs. `canPin` is
 * false, with nothing about where the agent runs, unless the user may manage the agent.
 * The caller checks access to the project first.
 */
export async function getAgentInstances(
  auth: UserAuthContext,
  agentUuid: string,
  projectUuid?: string,
): Promise<AgentInstances> {
  try {
    if (!(await mayReadConnections(auth, agentUuid))) return NO_AGENT_INSTANCES;
    const [connections, resolvedTarget] = await Promise.all([
      listConnectionsForAgent(auth.companyUuid, agentUuid),
      projectUuid
        ? resolveProjectAgentCwdTarget({
            companyUuid: auth.companyUuid,
            actorUserUuid: auth.actorUuid,
            projectUuid,
            agentUuid,
          })
        : null,
    ]);
    return {
      canPin: true,
      instances: connections.map((c) => ({
        connectionUuid: c.uuid,
        agentInstanceUuid: c.agentInstanceUuid,
        host: c.host,
        cwd: c.cwd,
        effectiveStatus: c.effectiveStatus,
      })),
      resolvedTarget,
    };
  } catch (error) {
    logger.error({ err: error }, "Failed to get agent instances");
    return NO_AGENT_INSTANCES;
  }
}
