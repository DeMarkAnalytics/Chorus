// src/app/api/agents/[uuid]/route.ts
// Agents API - Detail, Update, Delete (ARCHITECTURE.md §5.1)
// UUID-Based Architecture: All operations use UUIDs

import { ROLE_PRESETS } from "@/lib/authz/presets";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, isUser } from "@/lib/auth";
import { isValidPermission, reassignedPermissions, computeEffectivePermissions } from "@/lib/authz/permissions";
import { manageableAgents } from "@/lib/agent-management";
import { deleteAgent } from "@/services/agent.service";
import { publishAccountAccessChanged } from "@/lib/account-access-events";

type RouteContext = { params: Promise<{ uuid: string }> };

// GET /api/agents/[uuid] - Agent Detail
export const GET = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Only users can view Agent details
    if (!isUser(auth)) {
      return errors.forbidden("Only users can view agent details");
    }

    const { uuid } = await context.params;

    const agent = await prisma.agent.findFirst({
      where: { uuid, ...manageableAgents(auth) },
      include: {
        apiKeys: {
          where: { revokedAt: null },
          select: {
            uuid: true,
            keyPrefix: true,
            name: true,
            lastUsed: true,
            expiresAt: true,
            createdAt: true,
          },
        },
      },
    });

    if (!agent) {
      return errors.notFound("Agent");
    }

    return success({
      uuid: agent.uuid,
      name: agent.name,
      roles: agent.roles,
      permissions: agent.permissions,
      effectivePermissions: Array.from(
        computeEffectivePermissions(agent.roles, agent.permissions),
      ),
      persona: agent.persona,
      systemPrompt: agent.systemPrompt,
      ownerUuid: agent.ownerUuid,
      lastActiveAt: agent.lastActiveAt?.toISOString() || null,
      apiKeys: agent.apiKeys.map((k) => ({
        uuid: k.uuid,
        prefix: k.keyPrefix,
        name: k.name,
        lastUsed: k.lastUsed?.toISOString() || null,
        expiresAt: k.expiresAt?.toISOString() || null,
        createdAt: k.createdAt.toISOString(),
      })),
      createdAt: agent.createdAt.toISOString(),
    });
  }
);

// PATCH /api/agents/[uuid] - Update Agent
export const PATCH = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Only users can update Agents
    if (!isUser(auth)) {
      return errors.forbidden("Only users can update agents");
    }

    const { uuid } = await context.params;

    const agent = await prisma.agent.findFirst({
      where: { uuid, ...manageableAgents(auth) },
    });

    if (!agent) {
      return errors.notFound("Agent");
    }

    const body = await parseBody<{
      name?: string;
      roles?: string[];
      persona?: string | null;
      systemPrompt?: string | null;
      permissions?: string[];
    }>(request);

    const updateData: {
      name?: string;
      roles?: string[];
      persona?: string | null;
      systemPrompt?: string | null;
      permissions?: string[];
    } = {};

    if (body.name !== undefined) {
      if (body.name.trim() === "") {
        return errors.validationError({ name: "Name cannot be empty" });
      }
      updateData.name = body.name.trim();
    }

    if (body.roles !== undefined) {
      const validRoles = Object.keys(ROLE_PRESETS);
      for (const role of body.roles) {
        if (!validRoles.includes(role)) {
          return errors.validationError({
            roles: `Roles must be one of ${validRoles.join(", ")}`,
          });
        }
      }
      if (body.roles.length === 0) {
        return errors.validationError({
          roles: "At least one role is required",
        });
      }
      updateData.roles = body.roles;
    }

    if (body.permissions !== undefined) {
      for (const p of body.permissions) {
        if (!isValidPermission(p)) {
          return errors.badRequest(`Invalid permission: ${p}`);
        }
      }
      updateData.permissions = body.permissions;
    }

    if (updateData.roles !== undefined) {
      updateData.permissions = reassignedPermissions(updateData.roles, body.permissions, agent.permissions);
    }

    if (body.persona !== undefined) {
      updateData.persona = body.persona?.trim() || null;
    }

    if (body.systemPrompt !== undefined) {
      updateData.systemPrompt = body.systemPrompt?.trim() || null;
    }

    const updated = await prisma.agent.update({
      where: {
        uuid: agent.uuid,
        ...manageableAgents(auth),
        ...(body.roles !== undefined && body.permissions === undefined && {
          permissions: { equals: agent.permissions },
        }),
      },
      data: updateData,
      select: {
        uuid: true,
        name: true,
        roles: true,
        permissions: true,
        persona: true,
        systemPrompt: true,
        ownerUuid: true,
        lastActiveAt: true,
        createdAt: true,
      },
    });

    if (updateData.roles !== undefined || updateData.permissions !== undefined) {
      publishAccountAccessChanged({ companyUuid: auth.companyUuid, agentUuid: agent.uuid });
    }
    return success({
      uuid: updated.uuid,
      name: updated.name,
      roles: updated.roles,
      permissions: updated.permissions,
      effectivePermissions: Array.from(
        computeEffectivePermissions(updated.roles, updated.permissions),
      ),
      persona: updated.persona,
      systemPrompt: updated.systemPrompt,
      ownerUuid: updated.ownerUuid,
      lastActiveAt: updated.lastActiveAt?.toISOString() || null,
      createdAt: updated.createdAt.toISOString(),
    });
  }
);

// DELETE /api/agents/[uuid] - Delete Agent
export const DELETE = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Only users can delete Agents
    if (!isUser(auth)) {
      return errors.forbidden("Only users can delete agents");
    }

    const { uuid } = await context.params;

    // Releases unfinished assignments, then deletes the Agent (API Keys and
    // AgentInstances cascade) in one transaction.
    const deleted = await deleteAgent(auth, uuid);

    if (!deleted) {
      return errors.notFound("Agent");
    }

    return success({ deleted: true });
  }
);
