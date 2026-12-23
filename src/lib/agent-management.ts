// Who may manage an agent, its API keys and its sessions, as Prisma filters on the agent.

import { isAgentDashboardAdmin } from "@/lib/agent-dashboard-access";
import type { UserAuthContext } from "@/types/auth";

type AgentFilter = {
  companyUuid: string;
  builtInKind: null;
  ownerUuid?: string;
  OR?: { ownerUuid: string | null }[];
};

/** Agents the user may read in full, edit or delete, and whose keys and sessions they may manage. */
export function manageableAgents(auth: UserAuthContext): AgentFilter {
  const agents = { companyUuid: auth.companyUuid, builtInKind: null };
  if (auth.workspaceAdmin === true) return agents;
  // Only local accounts can be workspace admins; without them, the allow-list covers agents without an owner.
  return auth.localAuthEnabled === false && isAgentDashboardAdmin(auth)
    ? { ...agents, OR: [{ ownerUuid: auth.actorUuid }, { ownerUuid: null }] }
    : { ...agents, ownerUuid: auth.actorUuid };
}

/**
 * Agents the user may create a key for. A key acts with its owner's access, so only the owner may;
 * a workspace admin may for an agent without one.
 */
export function keyIssuableAgents(auth: UserAuthContext): AgentFilter {
  const agents = { companyUuid: auth.companyUuid, builtInKind: null };
  return auth.workspaceAdmin === true
    ? { ...agents, OR: [{ ownerUuid: auth.actorUuid }, { ownerUuid: null }] }
    : { ...agents, ownerUuid: auth.actorUuid };
}
