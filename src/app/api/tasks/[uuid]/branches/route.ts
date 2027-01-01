// GET /api/tasks/[uuid]/branches - the branches and pull requests recorded for a task, by repository.
import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext } from "@/lib/auth";
import { listTaskRepositories } from "@/services/idea-branches/view.service";
import { requireEntityAccess } from "@/services/project-access.service";
import { withWatch } from "@/services/pull-request-watch.service";
import { viewTaskReview } from "@/services/pull-request-review-view.service";

export const GET = withErrorHandler<{ uuid: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "task:read");
  if (denied) return denied;
  const { uuid } = await params;
  await requireEntityAccess(auth, "task", uuid, "viewer");
  const recorded = await listTaskRepositories(auth.companyUuid, uuid);
  const branches = recorded.repositories.flatMap((repository) => repository.branches);
  const branchUuids = branches.map((branch) => branch.uuid);
  // The page says who is woken.
  const watched = await withWatch(branches);
  const repositories = recorded.repositories.map((repository) => ({
    ...repository, branches: watched.filter(({ uuid: branchUuid }) => repository.branches.some((branch) => branch.uuid === branchUuid)),
  }));
  return success({ ...recorded, repositories, review: recorded.ideaUuid ? await viewTaskReview(auth.companyUuid, recorded.ideaUuid, branchUuids) : null });
});
