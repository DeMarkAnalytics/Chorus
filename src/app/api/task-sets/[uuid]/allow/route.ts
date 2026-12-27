// POST /api/task-sets/[uuid]/allow - a person lets a waiting set of tasks start, with a reason.
import { NextRequest } from "next/server";
import { parseObjectBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { allowSetToStart } from "@/services/task-set.service";

export const POST = withErrorHandler<{ uuid: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const { uuid } = await params;
  const { reason } = await parseObjectBody<{ reason?: unknown }>(request);
  return success(await allowSetToStart(auth, uuid, reason));
});
