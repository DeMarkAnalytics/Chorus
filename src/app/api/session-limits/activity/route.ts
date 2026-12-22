// GET /api/session-limits/activity — company-level audit entries for session limit changes.

import { NextRequest } from "next/server";
import { parsePagination, parseQuery, withErrorHandler } from "@/lib/api-handler";
import { errors, paginated } from "@/lib/api-response";
import { canViewAgentDashboard } from "@/lib/agent-dashboard-access";
import { getAuthContext, isUser } from "@/lib/auth";
import { listSessionLimitActivity, SESSION_LIMIT_ACTIONS, type SessionLimitAction } from "@/services/session-limit.service";

export const GET = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  if (!isUser(auth) || !(auth.workspaceAdmin || await canViewAgentDashboard(auth))) {
    return errors.forbidden("Admin required");
  }
  const { action } = parseQuery(request);
  if (action && !SESSION_LIMIT_ACTIONS.includes(action as SessionLimitAction)) {
    return errors.validationError({ action: `Must be one of ${SESSION_LIMIT_ACTIONS.join(", ")}` });
  }
  const { page, pageSize, skip, take } = parsePagination(request);
  const { activities, total } = await listSessionLimitActivity(auth.companyUuid, {
    skip, take, action: action as SessionLimitAction | undefined,
  });
  return paginated(activities.map(a => ({
    uuid: a.uuid, targetType: a.targetType, targetUuid: a.targetUuid,
    actor: { type: a.actorType, uuid: a.actorUuid },
    action: a.action, value: a.value, createdAt: a.createdAt.toISOString(),
  })), page, pageSize, total);
});
