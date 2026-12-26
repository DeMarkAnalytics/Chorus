// PATCH/DELETE /api/ideas/[uuid]/branches/[branchUuid] - corrects or removes one record.
import { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext } from "@/lib/auth";
import { removeBranchRecord, updateBranchRecord } from "@/services/idea-branches/record.service";
import { requireEntityAccess } from "@/services/project-access.service";

type Params = { uuid: string; branchUuid: string };

export const PATCH = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "task:write");
  if (denied) return denied;
  const { uuid, branchUuid } = await params;
  await requireEntityAccess(auth, "idea", uuid, "editor");
  return success(await updateBranchRecord(auth, uuid, branchUuid, await parseBody<unknown>(request)));
});

export const DELETE = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "task:write");
  if (denied) return denied;
  const { uuid, branchUuid } = await params;
  await requireEntityAccess(auth, "idea", uuid, "editor");
  await removeBranchRecord(auth, uuid, branchUuid);
  return success({ removed: branchUuid });
});
