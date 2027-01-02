// src/app/api/proposals/[uuid]/design-check/route.ts
// Proposals API - which linked designs changed since the proposal was submitted

import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { checkDesigns } from "@/services/design-plugins/design-check.service";
import { requireEntityAccess } from "@/services/project-access.service";

type RouteContext = { params: Promise<{ uuid: string }> };

// POST /api/proposals/[uuid]/design-check - Compare the designs of a pending Proposal with their submitted pictures.
// POST because it can draw and store new pictures. It needs the right to approve the Proposal, and design:read.
export const POST = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }
    const { uuid } = await context.params;
    await requireEntityAccess(auth, "proposal", uuid, "editor");
    return success(await checkDesigns(auth, uuid));
  }
);
