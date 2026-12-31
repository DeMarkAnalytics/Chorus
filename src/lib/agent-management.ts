// Who may view an agent on the dashboard, and who may manage it, its API keys, sessions, connections and own
// session limits, as Prisma filters on the agent.

import { isAgentDashboardAdmin } from "@/lib/agent-dashboard-access";
import type { AuthContext, UserAuthContext } from "@/types/auth";

type AgentFilter = {
  companyUuid: string;
  builtInKind: null;
  ownerUuid?: string;
  OR?: ({ ownerUuid: string | null } | { uuid: string })[];
};

const agentsOf = (auth: AuthContext) => ({ companyUuid: auth.companyUuid, builtInKind: null });
const owned = (auth: UserAuthContext): AgentFilter => ({ ...agentsOf(auth), ownerUuid: auth.actorUuid });
const ownedOrOwnerless = (auth: UserAuthContext): AgentFilter =>
  ({ ...agentsOf(auth), OR: [{ ownerUuid: auth.actorUuid }, { ownerUuid: null }] });

/** Agents the user may see on the dashboard. Not a right to change them: the allow-list sees all agents but does not manage all. */
export function viewableAgents(auth: UserAuthContext): AgentFilter {
  return auth.workspaceAdmin === true || isAgentDashboardAdmin(auth) ? agentsOf(auth) : owned(auth);
}

/** Agents the user may read in full, edit or delete, and whose keys, sessions and own limits they may manage. */
export function manageableAgents(auth: UserAuthContext): AgentFilter {
  if (auth.workspaceAdmin === true) return agentsOf(auth);
  // Only local accounts can be workspace admins; without them, the allow-list covers agents without an owner.
  return auth.localAuthEnabled === false && isAgentDashboardAdmin(auth) ? ownedOrOwnerless(auth) : owned(auth);
}

/**
 * Agents the user may create a key for. A key acts with its owner's access, so only the owner may;
 * a workspace admin may for an agent without one.
 */
export function keyIssuableAgents(auth: UserAuthContext): AgentFilter {
  return auth.workspaceAdmin === true ? ownedOrOwnerless(auth) : owned(auth);
}

/**
 * Agents whose connections (IDs, hosts, folders) the caller may see, and whose instances they may
 * pin work to: a user's manageable agents; for an agent, itself and agents with the same owner.
 */
export function connectionReadableAgents(auth: AuthContext): AgentFilter {
  if (auth.type === "user") return manageableAgents(auth as UserAuthContext);
  if (auth.type === "super_admin") return agentsOf(auth);
  return {
    ...agentsOf(auth),
    OR: [{ uuid: auth.actorUuid }, ...(auth.ownerUuid ? [{ ownerUuid: auth.ownerUuid }] : [])],
  };
}
