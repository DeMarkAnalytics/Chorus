import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetAuthContext = vi.fn();
const mockGetAgentDashboard = vi.fn();
const mockPrisma = vi.hoisted(() => ({ user: { findFirst: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getAuthContext: (...args: unknown[]) => mockGetAuthContext(...args),
}));
vi.mock("@/services/agent-dashboard.service", () => ({
  getAgentDashboard: (...args: unknown[]) => mockGetAgentDashboard(...args),
}));

import { GET } from "@/app/api/agents/dashboard/route";

const companyUuid = "company-1";
const emptyCtx = { params: Promise.resolve({}) } as { params: Promise<Record<string, string>> };
const dashboard = {
  generatedAt: "2026-12-03T12:00:00.000Z",
  agents: [
    {
      uuid: "agent-1",
      name: "Bob",
      owner: { uuid: "user-1", name: "admin" },
      online: true,
      activeSessions: [
        {
          sessionUuid: "session-1",
          instance: null,
          lastActiveAt: "2026-12-03T11:55:00.000Z",
          stale: false,
          checkins: [
            { taskUuid: "task-1", taskTitle: "T", ideaUuid: null, ideaTitle: null, projectUuid: "project-1" },
          ],
        },
      ],
      lastHeartbeatAt: "2026-12-03T11:59:50.000Z",
      busyPct: { "24h": 12.5, "7d": 30.1 },
      historyComplete: { "24h": true, "7d": false },
    },
  ],
};

const get = () => GET(new NextRequest(new URL("/api/agents/dashboard", "http://localhost:3000")), emptyCtx);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", " Admin@Chorus.local , ops@chorus.local");
  mockGetAgentDashboard.mockResolvedValue(dashboard);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/agents/dashboard", () => {
  it("returns 200 with the dashboard contract for an allow-listed user", async () => {
    mockGetAuthContext.mockResolvedValue({ type: "user", companyUuid, actorUuid: "user-1", email: "admin@chorus.local" });

    const res = await get();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: dashboard });
    expect(mockGetAgentDashboard).toHaveBeenCalledWith(expect.objectContaining({ companyUuid, actorUuid: "user-1" }));
  });

  it("returns 403 for a user who is not allow-listed", async () => {
    mockGetAuthContext.mockResolvedValue({ type: "user", companyUuid, actorUuid: "user-2", email: "dev@chorus.local" });

    const res = await get();

    expect(res.status).toBe(403);
    expect((await res.json()).success).toBe(false);
    expect(mockGetAgentDashboard).not.toHaveBeenCalled();
  });

  it("returns 403 for an API-key agent, even when its owner is allow-listed", async () => {
    mockGetAuthContext.mockResolvedValue({
      type: "agent", companyUuid, actorUuid: "agent-1", ownerUuid: "user-1",
      roles: ["admin_agent"], permissions: [], agentName: "Bob",
    });

    expect((await get()).status).toBe(403);
    expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
  });

  it("returns 403 for everyone when the allow-list env is unset", async () => {
    vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", "");
    mockGetAuthContext.mockResolvedValue({ type: "user", companyUuid, actorUuid: "user-1", email: "admin@chorus.local" });

    expect((await get()).status).toBe(403);
    expect(mockGetAgentDashboard).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated", async () => {
    mockGetAuthContext.mockResolvedValue(null);

    expect((await get()).status).toBe(401);
    expect(mockGetAgentDashboard).not.toHaveBeenCalled();
  });
});
