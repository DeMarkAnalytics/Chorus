// src/app/api/project-groups/[uuid]/position/route.ts
// Move a project group within the company-wide group order

import { NextRequest } from "next/server";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, isUser, isAgent, hasPermission } from "@/lib/auth";
import { moveProjectGroupPosition } from "@/services/project-group.service";

// PATCH /api/project-groups/[uuid]/position  { afterGroupUuid: string | null }
export const PATCH = withErrorHandler(
  async (request: NextRequest, context: { params: Promise<{ uuid: string }> }) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    if (isAgent(auth)) {
      if (!hasPermission(auth, "project:write")) {
        return errors.forbidden("Missing permission: project:write");
      }
    } else if (!isUser(auth)) {
      return errors.forbidden("Only users or permitted agents can reorder project groups");
    }

    const { uuid } = await context.params;
    const body = await parseBody<{ afterGroupUuid?: string | null } | null>(request);
    const after = body?.afterGroupUuid;
    if (after !== null && (typeof after !== "string" || !after)) {
      return errors.validationError({ afterGroupUuid: "A group UUID or null is required" });
    }

    return success({ groups: await moveProjectGroupPosition(auth, uuid, after) });
  }
);
