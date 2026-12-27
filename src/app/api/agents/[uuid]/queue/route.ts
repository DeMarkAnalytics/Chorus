import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { canViewAgentDashboard } from "@/lib/agent-dashboard-access";
import { getAuthContext } from "@/lib/auth";
import { getAgentQueue } from "@/services/agent-queue.service";

export const GET = withErrorHandler<{ uuid: string }>(async (request, context) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  if (!(await canViewAgentDashboard(auth))) return errors.forbidden("Agent dashboard access requires an allow-listed user");
  const { uuid } = await context.params;
  const queue = await getAgentQueue(auth, uuid);
  return queue ? success(queue) : errors.notFound("Agent");
});
