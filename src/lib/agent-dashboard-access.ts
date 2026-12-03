// src/lib/agent-dashboard-access.ts
// Who may read the company-wide agent dashboard.

import { prisma } from "@/lib/prisma";
import { isUser } from "@/lib/auth";
import type { AuthContext } from "@/types/auth";

export const AGENT_DASHBOARD_ADMINS_ENV = "CHORUS_AGENT_DASHBOARD_ADMINS";

function allowListedEmails(): Set<string> {
  const raw = process.env[AGENT_DASHBOARD_ADMINS_ENV] ?? "";
  return new Set(
    raw
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
}

/** True only for a user whose email is in CHORUS_AGENT_DASHBOARD_ADMINS; unset → nobody. */
export async function canViewAgentDashboard(auth: AuthContext): Promise<boolean> {
  if (!isUser(auth)) return false;
  const allowed = allowListedEmails();
  if (allowed.size === 0) return false;

  let email = auth.email;
  if (!email) {
    const user = await prisma.user.findFirst({
      where: { uuid: auth.actorUuid, companyUuid: auth.companyUuid },
      select: { email: true },
    });
    email = user?.email ?? undefined;
  }
  return !!email && allowed.has(email.trim().toLowerCase());
}
