import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { canManageSchedules, canViewAgentDashboard, isAgentDashboardAdmin } from "@/lib/agent-dashboard-access";
import type { AuthContext } from "@/types/auth";

const companyUuid = "company-1";
const ADMIN = "2edc1c42-0ec8-4952-9cca-ff5db4010a41";
const OPS = "6a1f0d3e-7b2c-4c55-9e10-3f4a5b6c7d8e";
const OTHER = "9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e";
const user = (actorUuid: string, email?: string): AuthContext =>
  ({ type: "user", companyUuid, actorUuid, ...(email ? { email } : {}) }) as AuthContext;

beforeEach(() => {
  vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", `${ADMIN}, ${OPS.toUpperCase()} ,`);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("canViewAgentDashboard", () => {
  it("allows every signed-in user, also without an allow-list", () => {
    expect(canViewAgentDashboard(user(ADMIN))).toBe(true);
    expect(canViewAgentDashboard(user(OTHER))).toBe(true);
    delete process.env.CHORUS_AGENT_DASHBOARD_ADMINS;
    expect(canViewAgentDashboard(user(OTHER))).toBe(true);
  });

  it("denies agents and super admins, also with an allow-listed UUID", () => {
    expect(canViewAgentDashboard({ type: "agent", companyUuid, actorUuid: ADMIN })).toBe(false);
    expect(canViewAgentDashboard({ type: "super_admin", companyUuid, actorUuid: ADMIN })).toBe(false);
  });
});

describe.each([
  ["isAgentDashboardAdmin", isAgentDashboardAdmin],
  ["canManageSchedules", canManageSchedules],
])("%s", (_name, allowed) => {
  it("allows an allow-listed user UUID, trimmed and case-insensitively", () => {
    expect(allowed(user(ADMIN))).toBe(true);
    expect(allowed(user(OPS))).toBe(true);
  });

  it("denies a user who is not on the list, also a workspace admin", () => {
    expect(allowed(user(OTHER))).toBe(false);
    expect(allowed({ ...user(OTHER), workspaceAdmin: true } as AuthContext)).toBe(false);
  });

  it("ignores email: an unlisted user carrying an admin's email is denied", () => {
    vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", `${ADMIN},admin@chorus.local`);
    expect(allowed(user(OTHER, "admin@chorus.local"))).toBe(false);
  });

  it("denies agents and super admins", () => {
    expect(allowed({ type: "agent", companyUuid, actorUuid: ADMIN })).toBe(false);
    expect(allowed({ type: "super_admin", companyUuid, actorUuid: ADMIN })).toBe(false);
  });

  it("denies everyone when the env var is unset or blank", () => {
    for (const blank of ["", "   ", " , "]) {
      vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", blank);
      expect(allowed(user(ADMIN))).toBe(false);
    }
    delete process.env.CHORUS_AGENT_DASHBOARD_ADMINS;
    expect(allowed(user(ADMIN))).toBe(false);
  });
});
