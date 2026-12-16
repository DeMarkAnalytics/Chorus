// src/app/api/projects/[uuid]/position/route.ts
// Move a project within the shared order of its group (or of Ungrouped)

import { NextRequest } from "next/server";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, isUser, isAgent, hasPermission } from "@/lib/auth";
import { moveProjectPosition } from "@/services/project-group.service";

// PATCH /api/projects/[uuid]/position  { afterProjectUuid: string | null }
export const PATCH = withErrorHandler(
  async (request: NextRequest, context: { params: Promise<{ uuid: string }> }) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    if (isAgent(auth)) {
      if (!hasPermission(auth, "project:write")) {
        return errors.forbidden("Missing permission: project:write");
      }
    } else if (!isUser(auth)) {
      return errors.forbidden("Only users or permitted agents can reorder projects");
    }

    const { uuid } = await context.params;
    const body = await parseBody<{ afterProjectUuid?: string | null } | null>(request);
    const after = body?.afterProjectUuid;
    if (after !== null && (typeof after !== "string" || !after)) {
      return errors.validationError({ afterProjectUuid: "A project UUID or null is required" });
    }

    return success({ projects: await moveProjectPosition(auth, uuid, after) });
  }
);
