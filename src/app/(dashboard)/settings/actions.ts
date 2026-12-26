"use server";

import { redirect } from "next/navigation";
import { getServerAuthContext } from "@/lib/auth-server";
import {
  canManageAgent,
  listApiKeys,
  createAgent,
  createApiKey,
  deleteAgent,
  getApiKey,
  updateAgent,
  syncApiKeyNames,
} from "@/services/agent.service";
import {
  listAgentSessionsForUI,
  closeSession,
  getSessionOwnership,
  reopenSession,
  type SessionResponse,
} from "@/services/session.service";
import logger from "@/lib/logger";
import { manageableAgents } from "@/lib/agent-management";
import { areIds, INVALID_ARGS } from "@/lib/action-args";
import {
  computeEffectivePermissions,
  humanDesignPermissions,
  isValidPermission,
  limitDesignPermissions,
} from "@/lib/authz/permissions";
import type { Permission } from "@/lib/authz/types";

interface ApiKeyResponse {
  uuid: string;
  keyPrefix: string;
  name: string | null;
  lastUsed: string | null;
  expiresAt: string | null;
  createdAt: string;
  roles: string[];
  permissions: string[];
  agentUuid: string;
  persona: string | null;
}

// The most design access the signed-in user's agents can have, for onboarding.
export async function getOwnDesignPermissionsAction(): Promise<Permission[]> {
  const auth = await getServerAuthContext();
  if (!auth) {
    redirect("/login");
  }
  return Array.from(humanDesignPermissions(auth));
}

export async function getApiKeysAction(): Promise<{
  success: boolean;
  data?: ApiKeyResponse[];
  /** The most design access the signed-in user's agents can have. */
  ownDesignPermissions?: Permission[];
  error?: string;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    redirect("/login");
  }

  try {
    // The page renders agent cards. Keep a grace key only when the agent has no current key.
    const { apiKeys } = await listApiKeys(auth.companyUuid, 0, 100, { ownerUuid: auth.actorUuid }, { preferCurrentKeys: true });

    const data = apiKeys.map((key) => {
      const roles = key.agent?.roles || [];
      const permissions = key.agent?.permissions || [];
      return {
        uuid: key.uuid,
        keyPrefix: key.keyPrefix,
        name: key.agent?.name || key.name,
        lastUsed: null,
        expiresAt: (key.graceUntil ?? key.expiresAt)?.toISOString() ?? null,
        createdAt: key.createdAt.toISOString(),
        roles,
        permissions,
        agentUuid: key.agent?.uuid || "",
        persona: key.agent?.persona || null,
      };
    });

    return { success: true, data, ownDesignPermissions: Array.from(humanDesignPermissions(auth)) };
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch API keys");
    return { success: false, error: "Failed to fetch API keys" };
  }
}

interface CreateAgentKeyInput {
  name: string;
  roles: string[];
  persona: string | null;
  permissions?: string[];
}

export async function createAgentAndKeyAction(input: CreateAgentKeyInput): Promise<{
  success: boolean;
  key?: string;
  agentUuid?: string;
  permissions?: Permission[];
  error?: string;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    redirect("/login");
  }
  if (!input) return INVALID_ARGS;

  try {
    if (input.permissions) {
      for (const p of input.permissions) {
        if (!isValidPermission(p)) {
          return { success: false, error: `Invalid permission: ${p}` };
        }
      }
    }

    // Create agent with specified roles, persona, and permissions
    const agent = await createAgent({
      companyUuid: auth.companyUuid,
      name: input.name,
      roles: input.roles,
      ownerUuid: auth.actorUuid,
      persona: input.persona,
      permissions: input.permissions,
    });

    // Create API key for the agent
    const apiKey = await createApiKey(auth, { agentUuid: agent.uuid, name: input.name });
    if (!apiKey) return { success: false, error: "Agent not found" };

    const usable = limitDesignPermissions(computeEffectivePermissions(agent.roles, agent.permissions), humanDesignPermissions(auth));
    return { success: true, key: apiKey.key, agentUuid: agent.uuid, permissions: [...usable] };
  } catch (error) {
    logger.error({ err: error }, "Failed to create agent and API key");
    return { success: false, error: "Failed to create API key" };
  }
}

export async function deleteApiKeyAction(uuid: string): Promise<{
  success: boolean;
  error?: string;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    redirect("/login");
  }
  if (!areIds(uuid)) return INVALID_ARGS;

  try {
    const apiKey = await getApiKey(auth, uuid);
    if (!apiKey) {
      return { success: false, error: "API key not found" };
    }

    if (!await deleteAgent(auth, apiKey.agentUuid)) {
      return { success: false, error: "API key not found" };
    }
    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to delete API key");
    return { success: false, error: "Failed to delete API key" };
  }
}

export async function getAgentSessionsAction(agentUuid: string): Promise<{
  success: boolean;
  data?: SessionResponse[];
  error?: string;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    redirect("/login");
  }
  if (!areIds(agentUuid)) return INVALID_ARGS;

  try {
    if (!await canManageAgent(auth, agentUuid)) {
      return { success: false, error: "Agent not found" };
    }
    const sessions = await listAgentSessionsForUI(auth.companyUuid, agentUuid, manageableAgents(auth));
    return { success: true, data: sessions };
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch agent sessions");
    return { success: false, error: "Failed to fetch agent sessions" };
  }
}

export async function closeSessionAction(sessionUuid: string): Promise<{
  success: boolean;
  error?: string;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    redirect("/login");
  }
  if (!areIds(sessionUuid)) return INVALID_ARGS;

  try {
    const agents = manageableAgents(auth);
    if (!await getSessionOwnership(auth.companyUuid, sessionUuid, agents)) {
      return { success: false, error: "Session not found" };
    }
    await closeSession(auth.companyUuid, sessionUuid, agents);
    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to close session");
    return { success: false, error: "Failed to close session" };
  }
}

export async function reopenSessionAction(sessionUuid: string): Promise<{
  success: boolean;
  error?: string;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    redirect("/login");
  }
  if (!areIds(sessionUuid)) return INVALID_ARGS;

  try {
    const agents = manageableAgents(auth);
    if (!await getSessionOwnership(auth.companyUuid, sessionUuid, agents)) {
      return { success: false, error: "Session not found" };
    }
    await reopenSession(auth.companyUuid, sessionUuid, agents);
    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to reopen session");
    return { success: false, error: "Failed to reopen session" };
  }
}

interface UpdateAgentInput {
  agentUuid: string;
  name?: string;
  roles?: string[];
  persona?: string | null;
  permissions?: string[];
}

export async function updateAgentAction(input: UpdateAgentInput): Promise<{
  success: boolean;
  error?: string;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  if (!areIds(input?.agentUuid)) return INVALID_ARGS;

  try {
    if (input.permissions) {
      for (const p of input.permissions) {
        if (!isValidPermission(p)) {
          return { success: false, error: `Invalid permission: ${p}` };
        }
      }
    }

    const updateData: {
      name?: string;
      roles?: string[];
      persona?: string | null;
      permissions?: string[];
    } = {};
    if (input.name !== undefined) updateData.name = input.name;
    if (input.roles !== undefined) updateData.roles = input.roles;
    if (input.persona !== undefined) updateData.persona = input.persona;
    if (input.permissions !== undefined) updateData.permissions = input.permissions;

    if (!await updateAgent(auth, input.agentUuid, updateData)) {
      return { success: false, error: "Agent not found" };
    }

    // Sync API key names to match the updated agent name
    if (input.name !== undefined) {
      await syncApiKeyNames(auth, input.agentUuid, input.name);
    }

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to update agent");
    return { success: false, error: "Failed to update agent" };
  }
}
