import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext, isUser } from "@/lib/auth";
import { readCapabilities } from "@/services/agent-capabilities.service";

export const GET = withErrorHandler<{ uuid: string }>(async (request, context) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  if (!isUser(auth)) return errors.forbidden("Only users can view agent details");
  const { uuid } = await context.params;
  const snapshot = await readCapabilities(auth.companyUuid, uuid);
  return snapshot ? success(snapshot) : errors.notFound("Agent");
});
