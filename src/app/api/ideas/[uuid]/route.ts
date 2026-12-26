// src/app/api/ideas/[uuid]/route.ts
// Ideas API - Detail, Update, Delete (ARCHITECTURE.md §5.1)
// UUID-Based Architecture: All operations use UUIDs

import { NextRequest } from "next/server";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, isUser, isAssignee, checkAgentPermission } from "@/lib/auth";
import {
  getIdea,
  getIdeaByUuid,
  updateIdea,
  deleteIdea,
  isValidIdeaStatusTransition,
} from "@/services/idea.service";
import { requireEntityAccess } from "@/services/project-access.service";

type RouteContext = { params: Promise<{ uuid: string }> };

// GET /api/ideas/[uuid] - Idea Detail
export const GET = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }
    const denied = checkAgentPermission(auth, "idea:read");
    if (denied) return denied;

    const { uuid } = await context.params;
    await requireEntityAccess(auth, "idea", uuid, "viewer");
    const idea = await getIdea(auth.companyUuid, uuid, auth);

    if (!idea) {
      return errors.notFound("Idea");
    }

    return success(idea);
  }
);

// PATCH /api/ideas/[uuid] - Update Idea
export const PATCH = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }
    const denied = checkAgentPermission(auth, "idea:write");
    if (denied) return denied;

    const { uuid } = await context.params;
    await requireEntityAccess(auth, "idea", uuid, "editor");

    // Get original Idea data for permission check
    const idea = await getIdeaByUuid(auth.companyUuid, uuid);
    if (!idea) {
      return errors.notFound("Idea");
    }

    const body = await parseBody<{
      title?: string;
      content?: string;
      status?: string;
      isContainer?: boolean;
      includesUi?: boolean | null;
      useFeatureBranch?: boolean | null;
      featureBranchName?: string | null;
    }>(request);

    // Build update data
    const updateData: {
      title?: string;
      content?: string | null;
      status?: string;
      isContainer?: boolean;
      includesUi?: boolean | null;
      useFeatureBranch?: boolean | null;
      featureBranchName?: string | null;
    } = {};

    // Title validation
    if (body.title !== undefined) {
      if (body.title.trim() === "") {
        return errors.validationError({ title: "Title cannot be empty" });
      }
      updateData.title = body.title.trim();
    }

    // Content update
    if (body.content !== undefined) {
      updateData.content = body.content.trim() || null;
    }

    // Status update
    if (body.status !== undefined) {
      // Check if state transition is valid
      if (!isValidIdeaStatusTransition(idea.status, body.status)) {
        return errors.invalidStatusTransition(idea.status, body.status);
      }

      // Non-users can only update the status of Ideas they have claimed
      if (!isUser(auth)) {
        if (!(await isAssignee(auth, idea.assigneeType, idea.assigneeUuid))) {
          return errors.permissionDenied("Only assignee can update status");
        }
      }

      updateData.status = body.status;
    }

    // Container flag (freely reversible; reuses idea:write, no cascade).
    if (body.isContainer !== undefined) {
      updateData.isContainer = body.isContainer;
    }

    // UI mark; the service refuses an agent changing a person's choice.
    if (body.includesUi !== undefined) {
      if (body.includesUi !== null && typeof body.includesUi !== "boolean") {
        return errors.validationError({ includesUi: "includesUi must be a boolean or null" });
      }
      updateData.includesUi = body.includesUi;
    }

    // Feature branch choice; the service refuses a change after work has started, and an agent changing a person's choice.
    if (body.useFeatureBranch !== undefined) {
      if (body.useFeatureBranch !== null && typeof body.useFeatureBranch !== "boolean") {
        return errors.validationError({ useFeatureBranch: "useFeatureBranch must be a boolean or null" });
      }
      updateData.useFeatureBranch = body.useFeatureBranch;
    }

    // Name of the feature branch; the service checks it, and refuses it like the choice.
    if (body.featureBranchName !== undefined) {
      if (body.featureBranchName !== null && typeof body.featureBranchName !== "string") {
        return errors.validationError({ featureBranchName: "featureBranchName must be a string or null" });
      }
      updateData.featureBranchName = body.featureBranchName;
    }

    const updated = await updateIdea(idea.uuid, auth.companyUuid, updateData, {
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      auth,
    });
    return success(updated);
  }
);

// DELETE /api/ideas/[uuid] - Delete Idea
export const DELETE = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Only users can delete Ideas
    if (!isUser(auth)) {
      return errors.forbidden("Only users can delete ideas");
    }

    const { uuid } = await context.params;
    await requireEntityAccess(auth, "idea", uuid, "editor");

    const idea = await getIdeaByUuid(auth.companyUuid, uuid);
    if (!idea) {
      return errors.notFound("Idea");
    }

    await deleteIdea(idea.uuid);
    return success({ deleted: true });
  }
);
