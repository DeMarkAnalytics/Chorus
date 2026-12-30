// GET /api/ideas/[uuid]/task-sets - the sets of an idea's tasks, in order, with their state and what a waiting set waits for.
import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext } from "@/lib/auth";
import { requireEntityAccess } from "@/services/project-access.service";
import { listIdeaTaskSets } from "@/services/task-set-view.service";

export const GET = withErrorHandler<{ uuid: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "idea:read");
  if (denied) return denied;
  const { uuid } = await params;
  await requireEntityAccess(auth, "idea", uuid, "viewer");
  return success(await listIdeaTaskSets(auth, uuid));
});
