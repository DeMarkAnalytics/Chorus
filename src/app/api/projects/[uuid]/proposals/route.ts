// src/app/api/projects/[uuid]/proposals/route.ts
// Proposals API - List and Create (ARCHITECTURE.md §5.1, PRD §4.1 F5)
// UUID-Based Architecture: All operations use UUIDs
// Container Model: Proposal contains documentDrafts and taskDrafts

import { NextRequest } from "next/server";
import { withErrorHandler, parseObjectBody, parsePagination } from "@/lib/api-handler";
import { success, paginated, errors } from "@/lib/api-response";
import { getAuthContext, isAgent, isUser, checkAgentPermission, hasPermission } from "@/lib/auth";
import { requireEntityAccess, requireProjectAccess } from "@/services/project-access.service";
import { listProposals, createProposal, type DocumentDraft, type TaskDraft } from "@/services/proposal.service";

type RouteContext = { params: Promise<{ uuid: string }> };

// GET /api/projects/[uuid]/proposals - List Proposals
export const GET = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }
    const denied = checkAgentPermission(auth, "proposal:read");
    if (denied) return denied;

    const { uuid: projectUuid } = await context.params;
    const { page, pageSize, skip, take } = parsePagination(request);

    // Parse filter parameters
    const url = new URL(request.url);
    const statusFilter = url.searchParams.get("status") || undefined;

    // Project access (404 when not visible, 403 below required level)
    await requireProjectAccess(auth, projectUuid, "viewer");

    const { proposals, total } = await listProposals({
      companyUuid: auth.companyUuid,
      projectUuid,
      skip,
      take,
      status: statusFilter,
    });

    return paginated(proposals, page, pageSize, total);
  }
);

// POST /api/projects/[uuid]/proposals - Create Proposal (container model)
export const POST = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Creating a proposal requires proposal:write for agents, or a human user
    if (isAgent(auth)) {
      if (!hasPermission(auth, "proposal:write")) {
        return errors.forbidden("Missing permission: proposal:write");
      }
    } else if (!isUser(auth)) {
      return errors.forbidden("Only users or permitted agents can create proposals");
    }

    const { uuid: projectUuid } = await context.params;

    // Project access (404 when not visible, 403 below required level)
    await requireProjectAccess(auth, projectUuid, "editor");

    const body = await parseObjectBody<{
      title?: unknown;
      description?: unknown;
      inputType: "idea" | "document";
      inputUuids: string[];
      documentDrafts?: DocumentDraft[];
      taskDrafts?: TaskDraft[];
    }>(request);

    // Validate required fields
    const title = body.title ?? "";
    if (typeof title !== "string") {
      return errors.validationError({ title: "Title must be a string" });
    }
    if (title.trim() === "") {
      return errors.validationError({ title: "Title is required" });
    }
    const description = body.description ?? null;
    if (description !== null && typeof description !== "string") {
      return errors.validationError({ description: "Description must be a string" });
    }
    if (!body.inputType || !["idea", "document"].includes(body.inputType)) {
      return errors.validationError({ inputType: "Invalid input type" });
    }
    if (!body.inputUuids || !Array.isArray(body.inputUuids) || body.inputUuids.length === 0) {
      return errors.validationError({ inputUuids: "Input UUIDs are required" });
    }
    if (!body.inputUuids.every((inputUuid) => typeof inputUuid === "string")) {
      return errors.validationError({ inputUuids: "Input UUIDs must be strings" });
    }

    if (Array.isArray(body.taskDrafts) && body.taskDrafts.some((draft) => draft?.isDeploy !== undefined && typeof draft.isDeploy !== "boolean")) {
      return errors.validationError({ taskDrafts: "Task draft isDeploy must be a boolean" });
    }

    // Inputs are client-supplied references: each must be readable by the caller
    // (a hidden private idea/document 404s exactly like a missing one).
    for (const inputUuid of body.inputUuids) {
      await requireEntityAccess(auth, body.inputType, inputUuid, "viewer");
    }

    // Determine creator type
    const createdByType = isUser(auth) ? "user" : "agent";

    const proposal = await createProposal({
      companyUuid: auth.companyUuid,
      projectUuid,
      title: title.trim(),
      description: description?.trim() || null,
      inputType: body.inputType,
      inputUuids: body.inputUuids,
      documentDrafts: body.documentDrafts,
      taskDrafts: body.taskDrafts,
      createdByUuid: auth.actorUuid,
      createdByType,
    });

    return success(proposal);
  }
);
