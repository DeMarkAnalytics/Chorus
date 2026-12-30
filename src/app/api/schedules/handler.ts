import type { NextRequest } from "next/server";
import { canManageSchedules, canViewAgentDashboard } from "@/lib/agent-dashboard-access";
import { type ApiHandler, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import type { ScheduleActor } from "@/services/schedule.service";

/** "view": every signed-in user. "manage": only people who may change schedules, whatever the HTTP method. */
export type ScheduleAccessLevel = "view" | "manage";

/** Each route names its level. `work` also gets whether the caller may change schedules. */
export function withScheduleAccess<T = Record<string, string>>(
  level: ScheduleAccessLevel | ((request: NextRequest) => ScheduleAccessLevel),
  work: (companyUuid: string, actor: ScheduleActor, request: NextRequest, params: T, canManage: boolean) => unknown,
): ApiHandler<T> {
  return withErrorHandler(async (request, context) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    if (!canViewAgentDashboard(auth)) return errors.forbidden("Schedules access requires a signed-in user");
    const canManage = canManageSchedules(auth);
    if (!canManage && (typeof level === "function" ? level(request) : level) !== "view") {
      return errors.forbidden("Changing schedules requires an allow-listed user");
    }
    const origin = request.headers.get("origin");
    if (request.method !== "GET" && (!origin || !trustedOrigin(request, origin))) {
      return errors.forbidden("A trusted Origin is required");
    }
    return success(await work(auth.companyUuid, { type: "user", uuid: auth.actorUuid }, request, await context.params, canManage));
  });
}

function trustedOrigin(request: NextRequest, origin: string): boolean {
  const configuredUrl = process.env.NEXTAUTH_URL;
  if (configuredUrl && URL.canParse(configuredUrl) && origin === new URL(configuredUrl).origin) return true;
  const host = request.headers.get("host");
  if (host === null) return origin === request.nextUrl.origin;
  try {
    const url = new URL(request.nextUrl.protocol + "//" + host);
    return !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash && origin === url.origin;
  } catch {
    return false;
  }
}
