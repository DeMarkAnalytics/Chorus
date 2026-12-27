// src/app/api/tasks/[uuid]/route.ts
// Tasks API - Detail, Update, Delete (ARCHITECTURE.md §5.1, §7.2)
// UUID-Based Architecture: All operations use UUIDs

import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler, parseObjectBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { isValidTaskStoryPoints, TASK_STORY_POINTS_ERROR } from "@/lib/task-story-points";
import { getAuthContext, isUser, isAssignee, isAgent, hasPermission, checkAgentPermission } from "@/lib/auth";
import {
  getTask,
  getTaskByUuid,
  updateTask,
  forceUpdateTask,
  deleteTask,
  isValidTaskStatusTransition,
} from "@/services/task.service";
import { FINISHED_TASK_STATUSES, taskReopenMessage } from "@/services/task-completion";
import { requireEntityAccess } from "@/services/project-access.service";
import { TaskStartBlockedError } from "@/services/unresolved-dependencies-error";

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

    const body = await parseObjectBody<{
      title?: unknown;
      description?: unknown;
      status?: string;
      priority?: string;
      storyPoints?: unknown;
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
      if (typeof body.title !== "string") {
        return errors.validationError({ title: "Title must be a string" });
      }
      if (body.title.trim() === "") {
        return errors.validationError({ title: "Title cannot be empty" });
      }
      updateData.title = body.title.trim();
    }

    // Description update
    if (body.description !== undefined) {
      if (typeof body.description !== "string") {
        return errors.validationError({ description: "Description must be a string" });
      }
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
    const storyPoints = body.storyPoints;
    if (storyPoints !== undefined) {
      if (!isValidTaskStoryPoints(storyPoints)) {
        return errors.validationError({
          storyPoints: TASK_STORY_POINTS_ERROR,
        });
      }
      updateData.storyPoints = storyPoints;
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
    if (body.status !== undefined) {
      // Check if state transition is valid
      const startsBlockedOpenTask = isUser(auth) && task.status === "open" && task.blockedAt && body.status === "in_progress";
      if (!startsBlockedOpenTask && !isValidTaskStatusTransition(task.status, body.status)) {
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

      updateData.status = body.status;
    }

    const actor = { actorType: auth.type, actorUuid: auth.actorUuid, auth };
    // force is only accepted from user or super_admin
    const force = body.status === "in_progress" && body.force && (auth.type === "user" || auth.type === "super_admin");
    try {
      const release = task.status === "assigned" && updateData.status === "open";
      const updated = force ? await forceUpdateTask(task.uuid, updateData, actor, task.status)
        : release ? await updateTask(task.uuid, updateData, actor, task.status, {
          releaseAssignee: { assigneeType: task.assigneeType, assigneeUuid: task.assigneeUuid },
        }) : await updateTask(task.uuid, updateData, actor, task.status);
      return success(updated?.needsAssignee ? { ...updated, message: taskReopenMessage(updated.openItemsPreserved) } : updated);
    } catch (error) {
      if (!(error instanceof TaskStartBlockedError)) throw error;
      return NextResponse.json(
        { success: false, error: error.message, blocked: true, blockers: error.blockers, ...(error.block && { block: error.block }) },
        { status: error.status }
      );
    }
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
