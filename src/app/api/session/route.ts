// src/app/api/session/route.ts
// Session probe and logout. Outside /api/auth because the middleware matcher skips that path,
// and the probe needs the middleware to refresh an expiring access cookie first.

import { NextRequest, NextResponse } from "next/server";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, isUser } from "@/lib/auth";
import { swarmWorkerForbiddenResponse } from "@/lib/swarm-worker-guard";
import { clearUserSessionCookies } from "@/lib/user-session";
import { getUserByUuid } from "@/services/user.service";
import { httpOrigin } from "@/lib/chorus-link";

// GET /api/session - Get current user session
export async function GET(request: NextRequest) {
  let auth;
  try {
    auth = await getAuthContext(request);
  } catch (error) {
    // Not wrapped by withErrorHandler: map the swarm-worker denial to its 403 here.
    const denied = swarmWorkerForbiddenResponse(error);
    if (denied) return denied;
    throw error;
  }

  if (!auth || !isUser(auth)) {
    return errors.unauthorized("No active session");
  }

  // Get fresh user data from database (UUID-based)
  const user = await getUserByUuid(auth.actorUuid);
  if (!user) {
    const response = NextResponse.json(
      { success: false, error: { message: "User not found" } },
      { status: 401 }
    );
    clearUserSessionCookies(response);
    return response;
  }

  const response = success({
    user: {
      uuid: user.uuid,
      email: user.email,
      name: user.name,
      avatarSeed: user.avatarSeed,
    },
    company: {
      uuid: user.company.uuid,
      name: user.company.name,
    },
    // Lets the browser recognize links that use the configured address. Omitted when unset or invalid.
    publicOrigin: httpOrigin(process.env.NEXTAUTH_URL),
  });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

// DELETE /api/session - Logout (clears superadmin cookies if present)
export async function DELETE() {
  // NOTE: the old /api/auth/session route wrapped success() (already a NextResponse)
  // in another NextResponse.json, serializing an empty body. Callers only rely on
  // the cookie clearing, but return a real envelope anyway.
  const response = NextResponse.json({ success: true, data: { message: "Logged out" } });
  clearUserSessionCookies(response);
  return response;
}
