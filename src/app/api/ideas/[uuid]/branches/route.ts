// GET/POST /api/ideas/[uuid]/branches - the repositories, branches and pull requests recorded for an idea.
import { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext } from "@/lib/auth";
import { recordBranch } from "@/services/idea-branches/record.service";
import { listIdeaBranches } from "@/services/idea-branches/view.service";
import { requireEntityAccess } from "@/services/project-access.service";
import { viewIdeaReview } from "@/services/pull-request-review-view.service";

type Params = { uuid: string };

export const GET = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "idea:read");
  if (denied) return denied;
  const { uuid } = await params;
  await requireEntityAccess(auth, "idea", uuid, "viewer");
  const repositories = await listIdeaBranches(auth.companyUuid, uuid);
  return success({ repositories, review: await viewIdeaReview(auth.companyUuid, uuid, repositories) });
});

export const POST = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "task:write");
  if (denied) return denied;
  const { uuid } = await params;
  await requireEntityAccess(auth, "idea", uuid, "editor");
  return success(await recordBranch(auth, { ideaUuid: uuid }, await parseBody<unknown>(request)));
});
