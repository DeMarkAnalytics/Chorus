// src/app/api/tasks/[uuid]/route.ts
// Tasks API - Detail, Update, Delete (ARCHITECTURE.md §5.1, §7.2)
// UUID-Based Architecture: All operations use UUIDs

import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, isUser, isAssignee, isAgent, hasPermission, checkAgentPermission } from "@/lib/auth";
import {
  getTask,
  getTaskByUuid,
  updateTask,
  deleteTask,
  isValidTaskStatusTransition,
  checkDependenciesResolved,
  checkAcceptanceCriteriaGate,
  getBlockersForRecord,
} from "@/services/task.service";
import { FINISHED_TASK_STATUSES } from "@/services/task-completion";
import { createActivity } from "@/services/activity.service";
import { requireEntityAccess } from "@/services/project-access.service";

type RouteContext = { params: Promise<{ uuid: string }> };

// GET /api/tasks/[uuid] - Task Detail
export const GET = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }
    const denied = checkAgentPermission(auth, "task:read");
    if (denied) return denied;

    const { uuid } = await context.params;
    await requireEntityAccess(auth, "task", uuid, "viewer");
    const task = await getTask(auth.companyUuid, uuid, auth);

    if (!task) {
      return errors.notFound("Task");
    }

    return success(task);
  }
);

// PATCH /api/tasks/[uuid] - Update Task
export const PATCH = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }
    const denied = checkAgentPermission(auth, "task:write");
    if (denied) return denied;

    const { uuid } = await context.params;
    await requireEntityAccess(auth, "task", uuid, "editor");

    // Get original Task data for permission check
    const task = await getTaskByUuid(auth.companyUuid, uuid);
    if (!task) {
      return errors.notFound("Task");
    }

    const body = await parseBody<{
      title?: string;
      description?: string;
      status?: string;
      priority?: string;
      storyPoints?: number | null;
      ideaUuid?: string | null;
      isDeploy?: boolean;
      force?: boolean;
    }>(request);

    // Build update data
    const updateData: {
      title?: string;
      description?: string | null;
      status?: string;
      priority?: string;
      storyPoints?: number | null;
      ideaUuid?: string | null;
      isDeploy?: boolean;
    } = {};

    // Title validation
    if (body.title !== undefined) {
      if (body.title.trim() === "") {
        return errors.validationError({ title: "Title cannot be empty" });
      }
      updateData.title = body.title.trim();
    }

    // Description update
    if (body.description !== undefined) {
      updateData.description = body.description.trim() || null;
    }

    // Priority validation
    if (body.priority !== undefined) {
      const validPriorities = ["low", "medium", "high"];
      if (!validPriorities.includes(body.priority)) {
        return errors.validationError({
          priority: "Priority must be low, medium, or high",
        });
      }
      updateData.priority = body.priority;
    }

    // Story Points validation (unit: agent hours)
    if (body.storyPoints !== undefined) {
      if (body.storyPoints !== null && (body.storyPoints < 0 || body.storyPoints > 1000)) {
        return errors.validationError({
          storyPoints: "Story points must be between 0 and 1000 agent hours",
        });
      }
      updateData.storyPoints = body.storyPoints;
    }

    // Direct Idea link (Quick Tasks): string sets/changes, null (or "") clears.
    // The service enforces the link invariants and throws 400/404 ApiErrors.
    if (body.ideaUuid !== undefined) {
      if (body.ideaUuid !== null && typeof body.ideaUuid !== "string") {
        return errors.badRequest("ideaUuid must be a string or null");
      }
      updateData.ideaUuid = body.ideaUuid || null;
    }

    if (body.isDeploy !== undefined) {
      if (typeof body.isDeploy !== "boolean") {
        return errors.validationError({ isDeploy: "isDeploy must be a boolean" });
      }
      updateData.isDeploy = body.isDeploy;
    }

    // Status update
    let forcedPast: unknown[] | undefined;
    if (body.status !== undefined) {
      // Check if state transition is valid
      if (!isValidTaskStatusTransition(task.status, body.status)) {
        return errors.invalidStatusTransition(task.status, body.status);
      }

      // Same permission as chorus_admin_verify_task and chorus_admin_close_task
      if (FINISHED_TASK_STATUSES.includes(body.status)) {
        const adminDenied = checkAgentPermission(auth, "task:admin");
        if (adminDenied) return adminDenied;
      }

      // Non-users can only update the status of Tasks they have claimed
      if (!isUser(auth)) {
        if (!(await isAssignee(auth, task.assigneeType, task.assigneeUuid))) {
          return errors.permissionDenied("Only assignee can update status");
        }
      }

      if (body.status === "done") {
        const gate = await checkAcceptanceCriteriaGate(auth.companyUuid, task.uuid);
        if (!gate.allowed) {
          return errors.badRequest(
            gate.reason || "Not all required acceptance criteria are passed",
            { unresolvedCriteria: gate.unresolvedCriteria ?? [] },
          );
        }
      }

      // Dependency check when moving to in_progress
      if (body.status === "in_progress") {
        // force is only accepted from user or super_admin
        if (body.force && (auth.type === "user" || auth.type === "super_admin")) {
          const skipped = await getBlockersForRecord(auth.companyUuid, task.uuid);
          if (skipped.length > 0) forcedPast = skipped;
        } else {
          const depResult = await checkDependenciesResolved(auth.companyUuid, task.uuid, auth);
          if (!depResult.resolved) {
            return NextResponse.json(
              {
                success: false,
                error: "Dependencies not resolved",
                blocked: true,
                blockers: depResult.blockers,
              },
              { status: 409 }
            );
          }
        }
      }

      updateData.status = body.status;
    }

    const updated = await updateTask(task.uuid, updateData, {
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      auth,
    }, task.status);
    // Logged only once the change is made, so a refused update leaves no entry.
    if (forcedPast) {
      await createActivity({
        companyUuid: auth.companyUuid,
        projectUuid: task.projectUuid,
        targetType: "task",
        targetUuid: task.uuid,
        actorType: auth.type,
        actorUuid: auth.actorUuid,
        action: "force_status_change",
        value: JSON.stringify({ from: task.status, to: body.status, blockers: forcedPast }),
      });
    }
    return success(updated);
  }
);

// DELETE /api/tasks/[uuid] - Delete Task
export const DELETE = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Only users can delete Tasks
    if (!isUser(auth)) {
      return errors.forbidden("Only users can delete tasks");
    }

    const { uuid } = await context.params;
    await requireEntityAccess(auth, "task", uuid, "editor");

    const task = await getTaskByUuid(auth.companyUuid, uuid);
    if (!task) {
      return errors.notFound("Task");
    }

    await deleteTask(task.uuid);
    return success({ deleted: true });
  }
);
