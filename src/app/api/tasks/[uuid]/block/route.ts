import { parseObjectBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { clearTaskBlock, setTaskBlock } from "@/services/task-block.service";

export const PUT = withErrorHandler<{ uuid: string }>(async (request, context) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const { uuid } = await context.params;
  return success(await setTaskBlock(auth, uuid, await parseObjectBody(request)));
});

export const DELETE = withErrorHandler<{ uuid: string }>(async (request, context) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const { uuid } = await context.params;
  return success(await clearTaskBlock(auth, uuid));
});
