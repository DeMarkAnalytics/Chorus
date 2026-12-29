import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockGetAuthContext = vi.fn();
const mockGetAgentQueue = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getAuthContext: (...args: unknown[]) => mockGetAuthContext(...args),
}));
vi.mock("@/services/agent-queue.service", () => ({
  getAgentQueue: (...args: unknown[]) => mockGetAgentQueue(...args),
}));

import { GET } from "@/app/api/agents/[uuid]/queue/route";

const companyUuid = "company-1";
const ADMIN = "00000000-0000-4000-8000-000000000001";
const admin = { type: "user", companyUuid, actorUuid: ADMIN };
const queue = {
  generatedAt: "2026-01-01T00:00:00.000Z",
  agent: { uuid: "agent-1", name: "Agent" },
  now: [], inProgress: [], nextUp: [],
  waiting: [],
  waitingLeftOut: 0,
  totals: { now: 0, inProgress: 0, nextUp: 0, waiting: 0 },
  leftOut: 0,
};

const get = () => GET(
  new NextRequest(new URL("/api/agents/agent-1/queue", "http://localhost:3000")),
  { params: Promise.resolve({ uuid: "agent-1" }) },
);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", ADMIN);
  mockGetAgentQueue.mockResolvedValue(queue);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/agents/[uuid]/queue", () => {
  it("returns the queue to a dashboard viewer", async () => {
    mockGetAuthContext.mockResolvedValue(admin);
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: queue });
    expect(mockGetAgentQueue).toHaveBeenCalledWith(admin, "agent-1");
  });

  it("returns 401 without a login", async () => {
    mockGetAuthContext.mockResolvedValue(null);
    expect((await get()).status).toBe(401);
    expect(mockGetAgentQueue).not.toHaveBeenCalled();
  });

  it.each([
    ["a user who cannot open the Agents dashboard", { ...admin, actorUuid: "someone-else" }],
    ["an agent, also for its own queue", { type: "agent", companyUuid, actorUuid: "agent-1", ownerUuid: ADMIN, roles: ["admin_agent"], permissions: [] }],
  ])("returns 403 for %s", async (_name, auth) => {
    mockGetAuthContext.mockResolvedValue(auth);
    expect((await get()).status).toBe(403);
    expect(mockGetAgentQueue).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown agent", async () => {
    mockGetAuthContext.mockResolvedValue(admin);
    mockGetAgentQueue.mockResolvedValue(null);
    expect((await get()).status).toBe(404);
  });
});
