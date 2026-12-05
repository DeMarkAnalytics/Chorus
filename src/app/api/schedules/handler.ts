import type { NextRequest } from "next/server";
import { canViewAgentDashboard } from "@/lib/agent-dashboard-access";
import { type ApiHandler, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import type { ScheduleActor } from "@/services/schedule.service";

export function withScheduleAccess<T = Record<string, string>>(
  work: (companyUuid: string, actor: ScheduleActor, request: NextRequest, params: T) => unknown,
): ApiHandler<T> {
  return withErrorHandler(async (request, context) => {
    const auth = await getAuthContext(request);
    if (!auth) return errors.unauthorized();
    if (!(await canViewAgentDashboard(auth))) {
      return errors.forbidden("Schedules access requires an allow-listed user");
    }
    const origin = request.headers.get("origin");
    if (request.method !== "GET" && (!origin || !trustedOrigin(request, origin))) {
      return errors.forbidden("A trusted Origin is required");
    }
    return success(await work(auth.companyUuid, { type: "user", uuid: auth.actorUuid }, request, await context.params));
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
