// GET /api/projects/[uuid]/design-settings - the design setting, plus what the settings form offers:
// the agents that can be the designer (for a person only) and whether a design plugin is enabled.

import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, checkAgentPermission } from "@/lib/auth";
import { requireProjectAccess } from "@/services/project-access.service";
import { getProjectDesignOptions } from "@/services/design-plugins/project-design.service";

export const GET = withErrorHandler<{ uuid: string }>(async (request: NextRequest, context) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "project:read");
  if (denied) return denied;

  const { uuid } = await context.params;
  await requireProjectAccess(auth, uuid, "viewer");
  const options = await getProjectDesignOptions(auth, uuid);
  return options ? success(options) : errors.notFound("Project");
});
