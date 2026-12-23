// Who may manage an agent, its API keys and its sessions, as Prisma filters on the agent.

import type { UserAuthContext } from "@/types/auth";

type Manager = Pick<UserAuthContext, "companyUuid" | "actorUuid" | "workspaceAdmin" | "localAuthEnabled">;
type AgentFilter = {
  companyUuid: string;
  builtInKind: null;
  ownerUuid?: string;
  OR?: { ownerUuid: string | null }[];
};

// Agents the user owns, plus agents without an owner for a workspace admin. Only local accounts can be
// workspace admins, so installs without them leave agents without an owner as they were.
function ownAgents(auth: Manager): AgentFilter {
  const scope = { companyUuid: auth.companyUuid, builtInKind: null };
  return auth.workspaceAdmin === true || auth.localAuthEnabled !== true
    ? { ...scope, OR: [{ ownerUuid: auth.actorUuid }, { ownerUuid: null }] }
    : { ...scope, ownerUuid: auth.actorUuid };
}

/** Agents the user may read in full, edit or delete, and whose keys and sessions they may manage. */
export function manageableAgents(auth: Manager): AgentFilter {
  return auth.workspaceAdmin === true ? { companyUuid: auth.companyUuid, builtInKind: null } : ownAgents(auth);
}

/** Agents the user may create a key for. A key acts with its owner's access, so admins get no exception. */
export function keyIssuableAgents(auth: Manager): AgentFilter {
  return ownAgents(auth);
}
