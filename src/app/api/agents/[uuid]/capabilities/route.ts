import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext, isUser } from "@/lib/auth";
import { readCapabilities } from "@/services/agent-capabilities.service";
import { canViewAgent } from "@/services/agent.service";

export const GET = withErrorHandler<{ uuid: string }>(async (request, context) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  if (!isUser(auth)) return errors.forbidden("Agent dashboard access requires a signed-in user");
  const { uuid } = await context.params;
  if (!await canViewAgent(auth, uuid)) return errors.notFound("Agent");
  const snapshot = await readCapabilities(auth.companyUuid, uuid);
  return snapshot ? success(snapshot) : errors.notFound("Agent");
});
