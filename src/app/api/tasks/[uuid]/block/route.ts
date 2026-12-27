import { parseObjectBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext } from "@/lib/auth";
import { requireEntityAccess } from "@/services/project-access.service";
import { clearTaskBlock, setTaskBlock } from "@/services/task-block.service";

export const PUT = withErrorHandler<{ uuid: string }>(async (request, context) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "task:write");
  if (denied) return denied;
  const { uuid } = await context.params;
  await requireEntityAccess(auth, "task", uuid, "editor");
  return success(await setTaskBlock(auth, uuid, await parseObjectBody(request)));
});

export const DELETE = withErrorHandler<{ uuid: string }>(async (request, context) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "task:write");
  if (denied) return denied;
  const { uuid } = await context.params;
  await requireEntityAccess(auth, "task", uuid, "editor");
  return success(await clearTaskBlock(auth, uuid));
});
