// src/lib/agent-dashboard-access.ts
// Who is on the dashboard allow-list, and who may view and change schedules.

import { isUser } from "@/lib/auth";
import type { AgentAuthContext, AuthContext, UserAuthContext } from "@/types/auth";

export const AGENT_DASHBOARD_ADMINS_ENV = "CHORUS_AGENT_DASHBOARD_ADMINS";

function allowListedUserUuids(): Set<string> {
  const raw = process.env[AGENT_DASHBOARD_ADMINS_ENV] ?? "";
  return new Set(
    raw
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * True only for a user whose UUID is in CHORUS_AGENT_DASHBOARD_ADMINS; unset → nobody.
 * Matches the server-assigned actorUuid, never the email (users can rewrite it via /api/auth/callback).
 */
export function isAgentDashboardAdmin(auth: AuthContext): boolean {
  if (!isUser(auth)) return false;
  return allowListedUserUuids().has(auth.actorUuid.trim().toLowerCase());
}

/** Every signed-in user may view schedules and at jobs, in the projects they can see. */
export function canViewSchedules(auth: AuthContext): auth is UserAuthContext {
  return isUser(auth);
}

/** Who may create, change, run or delete schedules and at jobs. The services also need edit access to the project. */
export function canManageSchedules(auth: AuthContext): boolean {
  return isAgentDashboardAdmin(auth);
}

/** The PM or admin preset. Custom permissions never count. */
export function hasPmOrAdminPreset(auth: AgentAuthContext): boolean {
  return auth.roles.some((role) => {
    const preset = role.endsWith("_agent") ? role : `${role}_agent`;
    return preset === "admin_agent" || preset === "pm_agent";
  });
}
