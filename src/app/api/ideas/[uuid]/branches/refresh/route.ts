// POST /api/ideas/[uuid]/branches/refresh - starts a read of the idea's pull requests. A changed status reaches the open pages as an event.
import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext } from "@/lib/auth";
import { startIdeaRefresh } from "@/services/idea-branches/refresh";
import { requireEntityAccess } from "@/services/project-access.service";

export const POST = withErrorHandler<{ uuid: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "idea:read");
  if (denied) return denied;
  const { uuid } = await params;
  await requireEntityAccess(auth, "idea", uuid, "viewer");
  startIdeaRefresh(auth.companyUuid, uuid);
  return success({ started: true });
});
