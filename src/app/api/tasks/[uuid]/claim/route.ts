// src/app/api/tasks/[uuid]/claim/route.ts
// Tasks API - Claim Task (PRD §3.3.1 claiming rules)
// UUID-Based Architecture: All operations use UUIDs

import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, isUser, isAgent, hasPermission } from "@/lib/auth";
import { computeEffectivePermissions } from "@/lib/authz/permissions";
import { getTaskByUuid, claimTask, claimOwnTask } from "@/services/task.service";
import { resolveAssignmentTarget } from "@/services/assignment-target.service";
import { areOptionalIds, INVALID_ARGS } from "@/lib/action-args";
import { AlreadyClaimedError } from "@/lib/errors";
import { requireEntityAccess } from "@/services/project-access.service";

type RouteContext = { params: Promise<{ uuid: string }> };

// POST /api/tasks/[uuid]/claim - Claim Task
export const POST = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const { uuid } = await context.params;
    await requireEntityAccess(auth, "task", uuid, "editor");

    const task = await getTaskByUuid(auth.companyUuid, uuid);
    if (!task) {
      return errors.notFound("Task");
    }

    let assigneeType: string;
    let assigneeUuid: string;
    let assignedByType: "user" | null = null;
    let assignedByUuid: string | null = null;
    // The instance the user chose, if any. resolveAssignmentTarget decides the pin.
    let instanceUuid: string | null = null;

    if (isAgent(auth)) {
      // Agents need task:write permission to claim
      if (!hasPermission(auth, "task:write")) {
        return errors.forbidden("Missing permission: task:write");
      }
      assigneeType = "agent";
      assigneeUuid = auth.actorUuid;
    } else if (isUser(auth)) {
      // User claim - can choose to assign to self or a specific Agent
      const body = await parseBody<{
        assignToSelf?: boolean;
        agentUuid?: string;
        // Optional AgentInstance pin: the (agent, host, cwd) place the autonomous wake should target.
        // Omitted, null or empty: no pin.
        instanceUuid?: string | null;
      }>(request);
      if (!areOptionalIds(body.agentUuid, body.instanceUuid)) return errors.badRequest(INVALID_ARGS.error);

      if (body.agentUuid) {
        // Assign to any agent with task:write — matches the permission gate a
        // self-claiming agent hits above, which keeps custom-preset agents
        // (e.g. pm preset + task:admin extras) eligible.
        const agent = await prisma.agent.findFirst({
          where: {
            uuid: body.agentUuid,
            companyUuid: auth.companyUuid,
          },
          select: { uuid: true, roles: true, permissions: true },
        });

        if (!agent) {
          return errors.notFound("Agent");
        }

        const agentPerms = computeEffectivePermissions(
          agent.roles,
          agent.permissions,
        );
        if (!agentPerms.has("task:write")) {
          return errors.forbidden(
            "Selected agent does not have task:write permission",
          );
        }

        assigneeType = "agent";
        assigneeUuid = agent.uuid;
        assignedByType = "user";
        assignedByUuid = auth.actorUuid;
        // Carry the optional instance pin only when assigning to an agent.
        instanceUuid = body.instanceUuid || null;
      } else {
        // Assign to self (all owned Developer Agents can handle it)
        assigneeType = "user";
        assigneeUuid = auth.actorUuid;
        assignedByType = "user";
        assignedByUuid = auth.actorUuid;
      }
    } else {
      return errors.forbidden("Invalid authentication context");
    }

    try {
      // An agent's own claim is never pinned: the agent runs wherever it already is. A task that is already its own
      // stays as it is.
      if (isAgent(auth)) {
        const { task: claimed } = await claimOwnTask({
          taskUuid: task.uuid,
          companyUuid: auth.companyUuid,
          agentUuid: auth.actorUuid,
          viewer: auth,
        });
        return success(claimed);
      }

      // A person's claim for themselves has no pin either.
      const pin = isUser(auth) && assigneeType === "agent"
        ? await resolveAssignmentTarget(auth, task, assigneeUuid, instanceUuid, task.uuid)
        : {};
      const updated = await claimTask({
        taskUuid: task.uuid,
        companyUuid: auth.companyUuid,
        assigneeType,
        assigneeUuid,
        assignedByType,
        assignedByUuid,
        ...pin,
        viewer: auth,
      });

      return success(updated);
    } catch (e) {
      if (e instanceof AlreadyClaimedError) {
        return errors.alreadyClaimed();
      }
      // A refused or unknown instance is a plain Error; answer 400, not 500.
      if (e instanceof Error && e.message === "Agent instance not found") {
        return errors.badRequest(e.message);
      }
      throw e;
    }
  }
);
