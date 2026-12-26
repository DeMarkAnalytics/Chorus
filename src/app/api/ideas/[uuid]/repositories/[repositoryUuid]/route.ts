// DELETE /api/ideas/[uuid]/repositories/[repositoryUuid] - removes a repository that has no records.
import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext } from "@/lib/auth";
import { removeIdeaRepository } from "@/services/idea-branches/record.service";
import { requireEntityAccess } from "@/services/project-access.service";

export const DELETE = withErrorHandler<{ uuid: string; repositoryUuid: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "task:write");
  if (denied) return denied;
  const { uuid, repositoryUuid } = await params;
  await requireEntityAccess(auth, "idea", uuid, "editor");
  await removeIdeaRepository(auth, uuid, repositoryUuid);
  return success({ removed: repositoryUuid });
});
