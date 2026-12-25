// src/app/api/agents/route.ts
// Agents API - List and Create (ARCHITECTURE.md §5.1)
// UUID-Based Architecture: All operations use UUIDs

import { ROLE_PRESETS } from "@/lib/authz/presets";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { withErrorHandler, parseBody, parsePagination } from "@/lib/api-handler";
import { success, paginated, errors } from "@/lib/api-response";
import { getAuthContext, isUser } from "@/lib/auth";
import { isValidPermission, assignedPermissions, AGENT_OWNER_ACCESS, computeAgentPermissions } from "@/lib/authz/permissions";

// GET /api/agents - List Agents
export const GET = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) {
    return errors.unauthorized();
  }

  // Only users can view the Agent list
  if (!isUser(auth)) {
    return errors.forbidden("Only users can view agents");
  }

  const { page, pageSize, skip, take } = parsePagination(request);

  const where = {
    companyUuid: auth.companyUuid,
    builtInKind: null,
  };

  const [agents, total] = await Promise.all([
    prisma.agent.findMany({
      where,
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
        owner: AGENT_OWNER_ACCESS,
        lastActiveAt: true,
        createdAt: true,
        _count: {
          select: { apiKeys: true },
        },
      },
    }),
    prisma.agent.count({ where }),
  ]);

  const data = agents.map((a) => ({
    uuid: a.uuid,
    name: a.name,
    roles: a.roles,
    permissions: a.permissions,
    effectivePermissions: Array.from(computeAgentPermissions(a)),
    persona: a.persona,
    ownerUuid: a.ownerUuid,
    lastActiveAt: a.lastActiveAt?.toISOString() || null,
    apiKeyCount: a._count.apiKeys,
    createdAt: a.createdAt.toISOString(),
  }));

  return paginated(data, page, pageSize, total);
});

// POST /api/agents - Create Agent
export const POST = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) {
    return errors.unauthorized();
  }

  // Only users can create Agents
  if (!isUser(auth)) {
    return errors.forbidden("Only users can create agents");
  }

  const body = await parseBody<{
    name: string;
    roles?: string[];
    persona?: string | null;
    systemPrompt?: string | null;
    permissions?: string[];
  }>(request);

  // Validate required fields
  if (!body.name || body.name.trim() === "") {
    return errors.validationError({ name: "Name is required" });
  }

  const validRoles = Object.keys(ROLE_PRESETS);
  const roles = body.roles || ["developer_agent"];
  for (const role of roles) {
    if (!validRoles.includes(role)) {
      return errors.validationError({
        roles: `Roles must be one of ${validRoles.join(", ")}`,
      });
    }
  }

  // Validate permissions
  const permissions = body.permissions ?? [];
  for (const p of permissions) {
    if (!isValidPermission(p)) {
      return errors.badRequest(`Invalid permission: ${p}`);
    }
  }

  const agent = await prisma.agent.create({
    data: {
      companyUuid: auth.companyUuid,
      name: body.name.trim(),
      roles,
      permissions: assignedPermissions(roles, permissions),
      persona: body.persona?.trim() || null,
      systemPrompt: body.systemPrompt?.trim() || null,
      ownerUuid: auth.actorUuid,
    },
    select: {
      uuid: true,
      name: true,
      roles: true,
      permissions: true,
      persona: true,
      systemPrompt: true,
      ownerUuid: true,
      owner: AGENT_OWNER_ACCESS,
      createdAt: true,
    },
  });

  return success({
    uuid: agent.uuid,
    name: agent.name,
    roles: agent.roles,
    permissions: agent.permissions,
    effectivePermissions: Array.from(computeAgentPermissions(agent)),
    persona: agent.persona,
    systemPrompt: agent.systemPrompt,
    ownerUuid: agent.ownerUuid,
    lastActiveAt: null,
    apiKeyCount: 0,
    createdAt: agent.createdAt.toISOString(),
  });
});
