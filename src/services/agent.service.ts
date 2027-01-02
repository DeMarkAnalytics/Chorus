// src/services/agent.service.ts
// Agent Service Layer (ARCHITECTURE.md §3.1 Service Layer)
// UUID-Based Architecture: All operations use UUIDs

import { prisma } from "@/lib/prisma";
import { generateApiKey } from "@/lib/api-key";
import { assignedPermissions, reassignedPermissions, AGENT_OWNER_ACCESS, computeAgentPermissions } from "@/lib/authz/permissions";
import type { Permission } from "@/lib/authz/types";
import type { Prisma } from "@/generated/prisma/client";
import type { UserAuthContext } from "@/types/auth";
import { keyIssuableAgents, manageableAgents, viewableAgents } from "@/lib/agent-management";
import { releaseAgentAssignments } from "@/services/agent-assignment-release.service";
import { publishAccountAccessChanged } from "@/lib/account-access-events";
import { deleteActorCredentials } from "@/services/design-plugins/credential-cleanup";
import { eventBus } from "@/lib/event-bus";
import { approvalTargetKey, loadApprovalTargets } from "@/services/approval-request-target";
import { withdrawRequestsOfAgent } from "@/services/task-owner-change";
import { revokeForExecutor } from "@/services/swarm-revocation.service";
import type { ApprovalTargetType } from "@/types/approval-request";

export interface AgentListParams {
  companyUuid: string;
  skip: number;
  take: number;
}

export interface AgentCreateParams {
  companyUuid: string;
  name: string;
  roles: string[];
  ownerUuid: string;
  persona?: string | null;
  systemPrompt?: string | null;
  permissions?: string[];
}

export interface AgentUpdateParams {
  name?: string;
  roles?: string[];
  persona?: string | null;
  systemPrompt?: string | null;
  permissions?: string[];
}

export interface ApiKeyCreateParams {
  agentUuid: string;
  name?: string | null;
  expiresAt?: Date | null;
}

// List agents query
export async function listAgents({ companyUuid, skip, take }: AgentListParams) {
  const [agents, total] = await Promise.all([
    prisma.agent.findMany({
      where: { companyUuid, builtInKind: null },
      skip,
      take,
      orderBy: { createdAt: "desc" },
      select: {
        uuid: true,
        name: true,
        roles: true,
        permissions: true,
        persona: true,
        ownerUuid: true,
        lastActiveAt: true,
        createdAt: true,
        _count: { select: { apiKeys: true } },
      },
    }),
    prisma.agent.count({ where: { companyUuid, builtInKind: null } }),
  ]);

  return { agents, total };
}

function visibleApiKeys(preferCurrentKeys = false): Prisma.ApiKeyWhereInput {
  const inGrace: Prisma.ApiKeyWhereInput = { graceUntil: { gt: new Date() } };
  if (preferCurrentKeys) {
    inGrace.agent = { apiKeys: { none: { revokedAt: null, graceUntil: null } } };
  }
  return { revokedAt: null, OR: [{ graceUntil: null }, inGrace] };
}

// Get full details of an agent the user may manage
export async function getAgent(auth: UserAuthContext, uuid: string) {
  return prisma.agent.findFirst({
    where: { uuid, ...manageableAgents(auth) },
    include: {
      owner: AGENT_OWNER_ACCESS,
      apiKeys: {
        where: visibleApiKeys(),
        select: {
          uuid: true,
          keyPrefix: true,
          name: true,
          lastUsed: true,
          expiresAt: true,
          graceUntil: true,
          createdAt: true,
        },
      },
    },
  });
}

// Get Agent by UUID (for validation)
export async function getAgentByUuid(companyUuid: string, uuid: string) {
  return prisma.agent.findFirst({
    where: { uuid, companyUuid, builtInKind: null },
    select: { uuid: true, name: true, roles: true, permissions: true },
  });
}

// Whether the user may see this agent on the dashboard. False for an unknown agent too, so callers answer both alike.
export async function canViewAgent(auth: UserAuthContext, uuid: string) {
  return !!await prisma.agent.findFirst({
    where: { uuid, ...viewableAgents(auth) },
    select: { uuid: true },
  });
}

// Whether the user may manage this agent, its keys, its sessions and its own limits
export async function canManageAgent(
  auth: UserAuthContext, uuid: string, db: Pick<typeof prisma, "agent"> = prisma,
) {
  return !!await db.agent.findFirst({
    where: { uuid, ...manageableAgents(auth) },
    select: { uuid: true },
  });
}

// Create Agent
export async function createAgent({
  companyUuid,
  name,
  roles,
  ownerUuid,
  persona,
  systemPrompt,
  permissions,
}: AgentCreateParams) {
  const grants = assignedPermissions(roles, permissions);
  return prisma.agent.create({
    data: {
      companyUuid,
      name,
      roles,
      ownerUuid,
      persona,
      systemPrompt,
      ...((permissions !== undefined || grants.length > 0) && { permissions: grants }),
    },
    select: {
      uuid: true,
      name: true,
      roles: true,
      permissions: true,
      persona: true,
      systemPrompt: true,
      ownerUuid: true,
      createdAt: true,
    },
  });
}

// Update Agent. Returns null when the user may not manage it.
export async function updateAgent(auth: UserAuthContext, uuid: string, data: AgentUpdateParams) {
  const preserveCustom = data.roles !== undefined && data.permissions === undefined;
  const current = await prisma.agent.findFirst({
    where: { uuid, ...manageableAgents(auth) },
    select: { permissions: true },
  });
  if (!current) return null;
  const previous = current.permissions;

  const { companyUuid: tenant, ...agent } = await prisma.agent.update({
    // A concurrent permission edit must not be overwritten by the earlier read.
    where: { uuid, ...manageableAgents(auth), ...(preserveCustom && { permissions: { equals: previous } }) },
    data: data.roles === undefined ? data : {
      ...data,
      permissions: reassignedPermissions(data.roles, data.permissions, previous),
    },
    select: {
      companyUuid: true,
      uuid: true,
      name: true,
      roles: true,
      permissions: true,
      persona: true,
      systemPrompt: true,
      ownerUuid: true,
      owner: AGENT_OWNER_ACCESS,
      lastActiveAt: true,
      createdAt: true,
    },
  });
  if (tenant && (data.roles !== undefined || data.permissions !== undefined)) {
    publishAccountAccessChanged({ companyUuid: tenant, agentUuid: uuid });
  }
  return agent;
}

// Sync API key names when agent name changes
export async function syncApiKeyNames(auth: UserAuthContext, agentUuid: string, name: string) {
  return prisma.$transaction(async tx => {
    // Wait for any rotation before taking the update statement's snapshot of the key rows.
    await tx.$queryRaw`
      SELECT "uuid" FROM "Agent"
      WHERE "uuid" = ${agentUuid} AND "companyUuid" = ${auth.companyUuid} AND "builtInKind" IS NULL
      FOR NO KEY UPDATE
    `;
    return tx.apiKey.updateMany({
      where: { agentUuid, revokedAt: null, agent: manageableAgents(auth) },
      data: { name },
    });
  });
}

// Releases the agent's unfinished assignments, deletes it with its keys and instances, and withdraws its open
// approval requests, in one transaction. Returns null when the user may not manage the agent.
export async function deleteAgent(auth: UserAuthContext, agentUuid: string) {
  const { companyUuid, actorUuid } = auth;
  const result = await prisma.$transaction(async (tx) => {
    // Take the agent lock before reading assignments: whoever gives the agent a task holds a shared lock on it
    // until that commits. Lock order: agent, its ideas by uuid, its tasks by uuid, what it has open on them, its other requests.
    await tx.$queryRaw`
      SELECT uuid FROM "Agent"
      WHERE uuid = ${agentUuid} AND "companyUuid" = ${companyUuid} AND "builtInKind" IS NULL
      FOR UPDATE
    `;
    const agent = await tx.agent.findFirst({
      where: { uuid: agentUuid, ...manageableAgents(auth) },
      select: { uuid: true },
    });
    if (!agent) return null;

    const release = await releaseAgentAssignments(companyUuid, agent.uuid, actorUuid, tx);
    await tx.agentPlanLimitSample.deleteMany({ where: { companyUuid, agentUuid: agent.uuid } });
    await deleteActorCredentials(tx, companyUuid, { actorType: "agent", actorUuid: agent.uuid });
    // Stop the agent's running swarm workers (it may be the executor of another agent's run).
    const revocation = await revokeForExecutor(tx, { companyUuid, agentUuid: agent.uuid, source: "agent_deleted" });
    const deleted = await tx.agent.delete({ where: { uuid: agent.uuid } });
    const requests = await withdrawRequestsOfAgent(tx, companyUuid, agent.uuid);
    const targets = await loadApprovalTargets(companyUuid, requests, tx);
    return { deleted, release, requests, targets, revocation };
  });

  if (!result) return null;
  publishAccountAccessChanged({ companyUuid, agentUuid });
  result.release.publish();
  for (const request of result.requests) {
    const target = result.targets.get(approvalTargetKey(request));
    if (target) eventBus.emitChange({
      companyUuid, projectUuid: target.projectUuid, entityType: request.targetType as ApprovalTargetType, entityUuid: request.targetUuid,
      action: "updated", actorUuid,
    });
  }
  await result.revocation.afterCommit();
  return result.deleted;
}

// List API keys of the matching agents
export async function listApiKeys(
  companyUuid: string,
  skip: number,
  take: number,
  agent: Prisma.AgentWhereInput,
  { preferCurrentKeys = false }: { preferCurrentKeys?: boolean } = {},
) {
  const where = { companyUuid, ...visibleApiKeys(preferCurrentKeys), agent };

  const [apiKeys, total] = await Promise.all([
    prisma.apiKey.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
      include: {
        agent: { select: { uuid: true, name: true, roles: true, permissions: true, persona: true } },
      },
    }),
    prisma.apiKey.count({ where }),
  ]);

  return { apiKeys, total };
}

// Create API Key. Returns null when the user may not create one for this agent.
export async function createApiKey(auth: UserAuthContext, { agentUuid, name, expiresAt }: ApiKeyCreateParams) {
  const agent = await prisma.agent.findFirst({
    where: { uuid: agentUuid, ...keyIssuableAgents(auth) },
    select: { uuid: true, name: true, roles: true },
  });
  if (!agent) return null;
  const { key, hash, prefix } = generateApiKey();

  const apiKey = await prisma.apiKey.create({
    data: {
      company: { connect: { uuid: auth.companyUuid } },
      agent: { connect: { uuid: agent.uuid, ...keyIssuableAgents(auth) } },
      keyHash: hash,
      keyPrefix: prefix,
      name,
      expiresAt,
    },
    select: {
      uuid: true,
      keyPrefix: true,
      name: true,
      expiresAt: true,
      createdAt: true,
    },
  });

  // Return plaintext key (only visible at creation time)
  return { ...apiKey, key, agent };
}

// Get a key the user may manage
export async function getApiKey(auth: UserAuthContext, uuid: string) {
  return prisma.apiKey.findFirst({
    where: { uuid, companyUuid: auth.companyUuid, agent: manageableAgents(auth) },
    select: { uuid: true, agentUuid: true, revokedAt: true },
  });
}

// Revoke API Key (by UUID). Also stops the swarm workers that its agent runs, in the same transaction.
export async function revokeApiKey(auth: UserAuthContext, uuid: string) {
  const { key, revocation } = await prisma.$transaction(async (tx) => {
    const key = await tx.apiKey.update({
      where: { uuid, agent: manageableAgents(auth) },
      data: { revokedAt: new Date() },
    });
    const revocation = await revokeForExecutor(tx, {
      companyUuid: key.companyUuid, agentUuid: key.agentUuid, source: "api_key_revoked",
    });
    return { key, revocation };
  });
  publishAccountAccessChanged({ companyUuid: key.companyUuid, keyUuid: key.uuid });
  await revocation.afterCommit();
  return key;
}

// Get Agents owned by user (for claim modal)
export async function getAgentsByOwner(companyUuid: string, ownerUuid: string) {
  return prisma.agent.findMany({
    where: { companyUuid, ownerUuid },
    select: {
      uuid: true,
      name: true,
      roles: true,
    },
    orderBy: { name: "asc" },
  });
}

// Get Agents by role (for assignment)
// Supports two role formats: "developer" and "developer_agent"
// ownerUuid: when provided, only returns Agents created by this user
export async function getAgentsByRole(companyUuid: string, role: string, ownerUuid?: string) {
  return prisma.agent.findMany({
    where: {
      companyUuid,
      ...(ownerUuid && { ownerUuid }),
      OR: [
        { roles: { has: role } },
        { roles: { has: `${role}_agent` } },
      ],
    },
    select: {
      uuid: true,
      name: true,
      roles: true,
      ownerUuid: true,
    },
    orderBy: { name: "asc" },
  });
}

// Get assignable agents (for assignment modals).
// Filters by *effective* permission (preset + custom), not by legacy
// `roles[]` preset name — so e.g. a custom agent that was granted
// `task:write` directly still shows up in the task picker.
// `ownerUuid` scopes to agents the caller created.
export async function getAssignableAgents(
  companyUuid: string,
  permission: Permission,
  ownerUuid?: string,
) {
  const agents = await prisma.agent.findMany({
    where: {
      companyUuid,
      ...(ownerUuid && { ownerUuid }),
    },
    select: {
      uuid: true,
      name: true,
      roles: true,
      permissions: true,
      ownerUuid: true,
      owner: AGENT_OWNER_ACCESS,
    },
    orderBy: { name: "asc" },
  });

  return agents
    .filter((a) =>
      computeAgentPermissions(a).has(permission),
    )
    .map(({ uuid, name, roles, ownerUuid }) => ({
      uuid,
      name,
      roles,
      ownerUuid,
    }));
}

// Get active users in company (for new assignment, not historical attribution).
export async function getCompanyUsers(companyUuid: string) {
  return prisma.user.findMany({
    where: { companyUuid, status: "active", deletedAt: null },
    select: {
      uuid: true,
      name: true,
      email: true,
      avatarSeed: true,
    },
    orderBy: { name: "asc" },
  });
}
