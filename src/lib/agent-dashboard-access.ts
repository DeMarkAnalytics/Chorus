// src/lib/agent-dashboard-access.ts
// Who may read the company-wide agent dashboard.

import { isUser } from "@/lib/auth";
import type { AgentAuthContext, AuthContext } from "@/types/auth";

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
export async function canViewAgentDashboard(auth: AuthContext): Promise<boolean> {
  if (!isUser(auth)) return false;
  return allowListedUserUuids().has(auth.actorUuid.trim().toLowerCase());
}

/**
 * True when any role normalizes to pm_agent or admin_agent. Custom permission bits never grant it,
 * so a developer agent holding proposal:write stays out.
 */
export function hasPlanLimitAccess(auth: Pick<AgentAuthContext, "roles">): boolean {
  return (auth.roles ?? []).some((role) => {
    const normalized = role.endsWith("_agent") ? role : `${role}_agent`;
    return normalized === "pm_agent" || normalized === "admin_agent";
  });
}
