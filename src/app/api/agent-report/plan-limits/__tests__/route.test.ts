import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetAuthContext = vi.fn();
const mockRecord = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getAuthContext: (...args: unknown[]) => mockGetAuthContext(...args),
}));
vi.mock("@/services/plan-limit.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/plan-limit.service")>()),
  recordPlanLimitSnapshots: (...args: unknown[]) => mockRecord(...args),
}));

import { POST } from "@/app/api/agent-report/plan-limits/route";

const companyUuid = "company-1";
const agentUuid = "agent-bob";
const agentAuth = { type: "agent", companyUuid, actorUuid: agentUuid, permissions: [] };
const emptyCtx = { params: Promise.resolve({}) } as { params: Promise<Record<string, string>> };

// bob's /api/oauth/usage body (survey comment 3cd7c10b), as the collector's C1.
const seatSnapshot = {
  credentialKind: "seat",
  source: "claude_code",
  observedAt: "2026-12-09T16:18:19Z",
  windows: [
    { window: "five_hour", usedPercent: 18, resetsAt: "2026-12-09T20:59:59.513072+00:00", status: null },
    { window: "seven_day", usedPercent: 35, resetsAt: "2026-12-15T17:59:59.513092+00:00", status: null },
  ],
};

const post = (body: unknown, raw = false) =>
  POST(
    new NextRequest(new URL("/api/agent-report/plan-limits", "http://localhost:3000"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: raw ? (body as string) : JSON.stringify(body),
    }),
    emptyCtx
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockGetAuthContext.mockResolvedValue(agentAuth);
  mockRecord.mockResolvedValue({ ok: true, written: 2 });
});

describe("POST /api/agent-report/plan-limits", () => {
  it("returns 202 and records the snapshot under the key's agent", async () => {
    const res = await post(seatSnapshot);

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ success: true, data: { written: 2 } });
    expect(mockRecord).toHaveBeenCalledWith({ companyUuid, agentUuid, snapshots: [seatSnapshot] });
  });

  it("returns 401 without auth", async () => {
    mockGetAuthContext.mockResolvedValue(null);
    expect((await post(seatSnapshot)).status).toBe(401);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it("returns 403 for a user session", async () => {
    mockGetAuthContext.mockResolvedValue({ type: "user", companyUuid, actorUuid: "user-1" });
    expect((await post(seatSnapshot)).status).toBe(403);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it.each(["agentUuid", "agentName", "credentialKey"])("returns 400 for a body carrying %s", async (field) => {
    const res = await post({ ...seatSnapshot, [field]: "homer" });

    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toContain(field);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid JSON", "{nope", true],
    ["an array", [seatSnapshot], false],
    ["null", null, false],
  ])("returns 400 for %s", async (_label, body, raw) => {
    expect((await post(body, raw as boolean)).status).toBe(400);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it("returns 400 when the snapshot fails C1 validation", async () => {
    mockRecord.mockResolvedValue({ ok: false, reason: "invalid", message: "windows must be unique" });
    const res = await post(seatSnapshot);
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe("windows must be unique");
  });
});

describe("POST /api/agent-report/plan-limits with the real validator", () => {
  it("returns 400 for a schema failure before any write", async () => {
    const actual = await vi.importActual<typeof import("@/services/plan-limit.service")>("@/services/plan-limit.service");
    mockRecord.mockImplementation((p) => actual.recordPlanLimitSnapshots(p));

    const res = await post({ ...seatSnapshot, windows: [{ window: "five_hour", usedPercent: 0.18, extra: true }] });

    expect(res.status).toBe(400);
  });
});
