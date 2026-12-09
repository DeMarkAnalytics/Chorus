import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetAuthContext = vi.fn();
const mockGetAgentDashboard = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getAuthContext: (...args: unknown[]) => mockGetAuthContext(...args),
}));
vi.mock("@/services/agent-dashboard.service", () => ({
  getAgentDashboard: (...args: unknown[]) => mockGetAgentDashboard(...args),
}));

import { GET } from "@/app/api/agents/dashboard/route";

const companyUuid = "company-1";
const ADMIN = "2edc1c42-0ec8-4952-9cca-ff5db4010a41";
const OTHER = "9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e";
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
      tokens: {
        h24: { in: 1000, out: 200, cacheRead: 5000, cacheWrite: 300, estUsd: 0.0105 },
        d7: { in: 9000, out: 900, cacheRead: 40000, cacheWrite: 1200, estUsd: 0.068 },
        byModel: [
          {
            model: "claude-opus-5-5",
            h24: { in: 1000, out: 200, cacheRead: 5000, cacheWrite: 300, estUsd: 0.0105 },
            d7: { in: 9000, out: 900, cacheRead: 40000, cacheWrite: 1200, estUsd: 0.068 },
          },
        ],
        coverage: ["daemon"],
      },
      planLimits: [
        {
          credentialKey: "Bob:daemon", credentialKind: "daemon", source: "claude_code", window: "five_hour",
          usedPercent: 18, resetsAt: "2026-12-03T15:00:00.000Z", status: "allowed", observedAt: "2026-12-03T11:50:00.000Z", stale: false,
        },
        {
          credentialKey: "Bob:daemon", credentialKind: "daemon", source: "claude_code", window: "seven_day",
          usedPercent: null, resetsAt: null, status: "no_data", observedAt: null, stale: false,
        },
      ],
    },
  ],
  accounts: [
    {
      account: "Bob:daemon",
      aliased: false,
      credentialKeys: ["Bob:daemon"],
      agents: [{ uuid: "agent-1", name: "Bob" }],
      windows: [
        {
          window: "five_hour", credentialKey: "Bob:daemon", usedPercent: 18, resetsAt: "2026-12-03T15:00:00.000Z",
          status: "allowed", observedAt: "2026-12-03T11:50:00.000Z", stale: false,
        },
        { window: "seven_day", credentialKey: null, usedPercent: null, resetsAt: null, status: "no_data", observedAt: null, stale: false },
      ],
    },
  ],
};

const get = () => GET(new NextRequest(new URL("/api/agents/dashboard", "http://localhost:3000")), emptyCtx);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", ` ${ADMIN.toUpperCase()} , 6a1f0d3e-7b2c-4c55-9e10-3f4a5b6c7d8e`);
  mockGetAgentDashboard.mockResolvedValue(dashboard);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/agents/dashboard", () => {
  it("returns 200 with the dashboard contract for an allow-listed user", async () => {
    mockGetAuthContext.mockResolvedValue({ type: "user", companyUuid, actorUuid: ADMIN, email: "admin@chorus.local" });

    const res = await get();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: dashboard });
    expect(mockGetAgentDashboard).toHaveBeenCalledWith(expect.objectContaining({ companyUuid, actorUuid: ADMIN }));
  });

  it("returns 403 for a user who is not allow-listed", async () => {
    mockGetAuthContext.mockResolvedValue({ type: "user", companyUuid, actorUuid: OTHER, email: "dev@chorus.local" });

    const res = await get();

    expect(res.status).toBe(403);
    expect((await res.json()).success).toBe(false);
    expect(mockGetAgentDashboard).not.toHaveBeenCalled();
  });

  it("returns 403 for an OIDC user whose email was rewritten to an admin's via /api/auth/callback", async () => {
    // verifyOidcAccessToken reports the stored (spoofable) User.email with the caller's own uuid.
    vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", `${ADMIN},admin@chorus.local`);
    mockGetAuthContext.mockResolvedValue({ type: "user", companyUuid, actorUuid: OTHER, email: "admin@chorus.local" });

    expect((await get()).status).toBe(403);
    expect(mockGetAgentDashboard).not.toHaveBeenCalled();
  });

  it("returns 403 for an API-key agent, even when its owner is allow-listed", async () => {
    mockGetAuthContext.mockResolvedValue({
      type: "agent", companyUuid, actorUuid: "agent-1", ownerUuid: ADMIN,
      roles: ["admin_agent"], permissions: [], agentName: "Bob",
    });

    expect((await get()).status).toBe(403);
    expect(mockGetAgentDashboard).not.toHaveBeenCalled();
  });

  it("returns 403 for everyone when the allow-list env is unset", async () => {
    vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", "");
    mockGetAuthContext.mockResolvedValue({ type: "user", companyUuid, actorUuid: ADMIN, email: "admin@chorus.local" });

    expect((await get()).status).toBe(403);
    expect(mockGetAgentDashboard).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated", async () => {
    mockGetAuthContext.mockResolvedValue(null);

    expect((await get()).status).toBe(401);
    expect(mockGetAgentDashboard).not.toHaveBeenCalled();
  });
});
