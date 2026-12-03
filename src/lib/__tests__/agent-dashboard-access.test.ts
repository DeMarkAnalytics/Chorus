import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({ user: { findFirst: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { canViewAgentDashboard } from "@/lib/agent-dashboard-access";
import type { AuthContext } from "@/types/auth";

const companyUuid = "company-1";
const user = (email?: string): AuthContext =>
  ({ type: "user", companyUuid, actorUuid: "user-1", ...(email ? { email } : {}) }) as AuthContext;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", "admin@chorus.local, Ops@Chorus.local ,");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("canViewAgentDashboard", () => {
  it("allows an allow-listed email case-insensitively without a lookup", async () => {
    expect(await canViewAgentDashboard(user("OPS@chorus.LOCAL"))).toBe(true);
    expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
  });

  it("resolves a missing email from the User row, scoped to the company, in one lookup", async () => {
    mockPrisma.user.findFirst.mockResolvedValue({ email: "admin@chorus.local" });
    expect(await canViewAgentDashboard(user())).toBe(true);
    expect(mockPrisma.user.findFirst).toHaveBeenCalledTimes(1);
    expect(mockPrisma.user.findFirst).toHaveBeenCalledWith({
      where: { uuid: "user-1", companyUuid },
      select: { email: true },
    });
  });

  it("denies when the User row is missing or has no email", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(null);
    expect(await canViewAgentDashboard(user())).toBe(false);
    mockPrisma.user.findFirst.mockResolvedValue({ email: null });
    expect(await canViewAgentDashboard(user())).toBe(false);
  });

  it("denies a user who is not on the list", async () => {
    expect(await canViewAgentDashboard(user("dev@chorus.local"))).toBe(false);
  });

  it("denies agents and super admins", async () => {
    expect(await canViewAgentDashboard({ type: "agent", companyUuid, actorUuid: "agent-1" })).toBe(false);
    expect(
      await canViewAgentDashboard({ type: "super_admin", companyUuid, actorUuid: "admin@chorus.local" })
    ).toBe(false);
  });

  it("denies everyone when the env var is unset or blank", async () => {
    for (const blank of ["", "   ", " , "]) {
      vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", blank);
      expect(await canViewAgentDashboard(user("admin@chorus.local"))).toBe(false);
    }
    delete process.env.CHORUS_AGENT_DASHBOARD_ADMINS;
    expect(await canViewAgentDashboard(user("admin@chorus.local"))).toBe(false);
    expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
  });
});
