// GET /api/tasks/[uuid]/branches - the branches and pull requests recorded for a task, by repository.
import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext } from "@/lib/auth";
import { listTaskRepositories } from "@/services/idea-branches/view.service";
import { requireEntityAccess } from "@/services/project-access.service";

export const GET = withErrorHandler<{ uuid: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "task:read");
  if (denied) return denied;
  const { uuid } = await params;
  await requireEntityAccess(auth, "task", uuid, "viewer");
  return success(await listTaskRepositories(auth.companyUuid, uuid));
});
