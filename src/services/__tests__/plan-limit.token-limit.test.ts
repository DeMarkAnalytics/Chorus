import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  agentSessionLimit: { findMany: vi.fn() },
  daemonConnection: { findMany: vi.fn() },
  $queryRaw: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  PLAN_LIMIT_RETENTION_MS,
  agentLimitStates,
  agentTokenLimit,
  agentTokenLimits,
  planLimitResetsAt,
  type PlanLimitSampleRow,
} from "@/services/plan-limit.service";

const H = 60 * 60 * 1000;
const D = 24 * H;
const now = new Date("2026-12-09T17:00:00.000Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const ahead = (ms: number) => new Date(now.getTime() + ms);
const companyUuid = "company-1";
const agent = "agent-1";

const KIND = { claude_code: "daemon", codex: "codex" } as const;
type Client = keyof typeof KIND;
const reading = (
  window: "five_hour" | "seven_day", usedPercent: number, resetsAt: Date | null,
  rest: Partial<PlanLimitSampleRow> & { client?: Client } = {},
): PlanLimitSampleRow => {
  const { client = "claude_code", ...row } = rest;
  return {
    agentUuid: agent, credentialKey: `Ember:${KIND[client]}`, credentialKind: KIND[client], source: client,
    window, usedPercent, resetsAt, status: "allowed", observedAt: ago(H), ...row,
  };
};
const live = (clientType: string) => ({ status: "online", lastSeenAt: ago(10_000), clientType });
const claude = [live("claude_code")];
const both = [live("claude_code"), live("codex")];
const stops = { fiveHourStopPercent: 90, weeklyStopPercent: 90 };
const limitOf = (connections: ReturnType<typeof live>[], samples: PlanLimitSampleRow[], thresholds = stops) =>
  agentTokenLimit(agent, connections, samples, thresholds, now);

describe("agentTokenLimit: one client", () => {
  it("is out when the provider refused a run, whatever percentage came with it", () => {
    const samples = [reading("five_hour", 97, ahead(2 * H), { status: "rejected" }), reading("seven_day", 40, ahead(3 * D))];
    expect(limitOf(claude, samples)).toEqual({ state: "out", resetsAt: ahead(2 * H), observedAt: ago(H) });
  });

  it("is out at 100 percent", () => {
    expect(limitOf(claude, [reading("seven_day", 100, ahead(3 * D))])).toEqual({
      state: "out", resetsAt: ahead(3 * D), observedAt: ago(H),
    });
  });

  it("is out until the last used-up window resets, as planLimitResetsAt says", () => {
    const samples = [reading("five_hour", 100, ahead(2 * H)), reading("seven_day", 100, ahead(3 * D))];
    expect(limitOf(claude, samples)?.resetsAt).toEqual(planLimitResetsAt(samples, agent, "claude_code", now));
    expect(limitOf(claude, samples)).toMatchObject({ state: "out", resetsAt: ahead(3 * D) });
  });

  it("is near at the stop threshold, and not just below it", () => {
    expect(limitOf(claude, [reading("five_hour", 90, ahead(2 * H))])).toEqual({
      state: "near", resetsAt: ahead(2 * H), observedAt: ago(H),
    });
    expect(limitOf(claude, [reading("five_hour", 89.9, ahead(2 * H))])).toBeNull();
  });

  it("reads each window against its own threshold", () => {
    const samples = [reading("five_hour", 85, ahead(2 * H)), reading("seven_day", 85, ahead(3 * D))];
    expect(limitOf(claude, samples)).toBeNull();
    expect(limitOf(claude, samples, { fiveHourStopPercent: 95, weeklyStopPercent: 80 })).toMatchObject({
      state: "near", resetsAt: ahead(3 * D),
    });
    expect(limitOf(claude, samples, { fiveHourStopPercent: 80, weeklyStopPercent: 95 })).toMatchObject({
      state: "near", resetsAt: ahead(2 * H),
    });
  });

  it("is near until the last window at its threshold resets, and out until the used-up window resets", () => {
    const near = [reading("five_hour", 92, ahead(2 * H)), reading("seven_day", 95, ahead(3 * D))];
    expect(limitOf(claude, near)).toMatchObject({ state: "near", resetsAt: ahead(3 * D) });
    // Out for two hours. A card that names a "near" time for this client must not name the 5-hour reset.
    const out = [reading("five_hour", 100, ahead(2 * H)), reading("seven_day", 95, ahead(3 * D))];
    expect(limitOf(claude, out)).toMatchObject({ state: "out", resetsAt: ahead(2 * H) });
  });

  it("takes the time of the newest reading behind the state", () => {
    const samples = [
      reading("five_hour", 100, ahead(2 * H), { observedAt: ago(3 * H) }),
      reading("seven_day", 100, ahead(3 * D), { observedAt: ago(2 * H) }),
      // Newer, but not a reason for the state.
      reading("seven_day", 10, ahead(3 * D), { client: "codex", observedAt: ago(1000) }),
    ];
    expect(limitOf(claude, samples)?.observedAt).toEqual(ago(2 * H));
    const near = [reading("five_hour", 95, ahead(2 * H), { observedAt: ago(3 * H) }), reading("seven_day", 20, ahead(3 * D))];
    expect(limitOf(claude, near)?.observedAt).toEqual(ago(3 * H));
  });

  it("takes the time of an out state from the used-up windows only", () => {
    // A run that started two hours ago began after the refusal. The newer weekly reading is no part of "out",
    // and must not make that run look older than the state.
    const samples = [
      reading("five_hour", 100, ahead(2 * H), { observedAt: ago(3 * H) }),
      reading("seven_day", 95, ahead(3 * D), { observedAt: ago(H) }),
    ];
    expect(limitOf(claude, samples)).toEqual({ state: "out", resetsAt: ahead(2 * H), observedAt: ago(3 * H) });
  });

  it("has no limit once the reset time has passed", () => {
    expect(limitOf(claude, [reading("five_hour", 100, ago(1000))])).toBeNull();
    expect(limitOf(claude, [reading("five_hour", 100, now)])).toBeNull();
    expect(limitOf(claude, [reading("seven_day", 95, ago(1000))])).toBeNull();
    // The window that has reset no longer holds the agent; the other one still does.
    expect(limitOf(claude, [reading("five_hour", 100, ago(1000)), reading("seven_day", 93, ahead(D))])).toMatchObject({
      state: "near", resetsAt: ahead(D),
    });
  });

  it("counts a reading older than six hours, and older than 24, while its reset is ahead", () => {
    for (const age of [7 * H, 30 * H, 6 * D]) {
      expect(limitOf(claude, [reading("seven_day", 100, ahead(D), { observedAt: ago(age) })])).toEqual({
        state: "out", resetsAt: ahead(D), observedAt: ago(age),
      });
      expect(limitOf(claude, [reading("seven_day", 91, ahead(D), { observedAt: ago(age) })])).toMatchObject({ state: "near" });
    }
  });

  it("uses only the newest reading of a window", () => {
    const samples = [
      reading("five_hour", 100, ahead(2 * H), { observedAt: ago(3 * H), credentialKey: "Old name:daemon" }),
      reading("five_hour", 12, ahead(4 * H), { observedAt: ago(H) }),
    ];
    expect(limitOf(claude, samples)).toBeNull();
  });

  it("never counts a reading without a reset time", () => {
    expect(limitOf(claude, [reading("five_hour", 100, null, { status: "rejected" })])).toBeNull();
    expect(limitOf(claude, [reading("seven_day", 95, null)])).toBeNull();
  });

  it("leaves out seat readings, which can belong to another account", () => {
    const seat = { credentialKind: "seat", credentialKey: "Ember:seat" };
    expect(limitOf(claude, [reading("five_hour", 100, ahead(2 * H), seat), reading("seven_day", 95, ahead(D), seat)])).toBeNull();
  });

  it("reads only the agent's own readings from a list that holds another agent's", () => {
    const other = { agentUuid: "agent-2" };
    expect(limitOf(claude, [reading("five_hour", 100, ahead(2 * H), other)])).toBeNull();
    // Nor does another agent's newer reading of the same window replace the agent's own.
    const samples = [
      reading("five_hour", 100, ahead(2 * H), { observedAt: ago(2 * H) }),
      reading("five_hour", 10, ahead(2 * H), { ...other, observedAt: ago(1000) }),
    ];
    expect(limitOf(claude, samples)).toMatchObject({ state: "out", resetsAt: ahead(2 * H) });
  });

  it("has no limit without a reading", () => {
    expect(limitOf(claude, [])).toBeNull();
  });
});

describe("agentTokenLimit: connections", () => {
  const out = [reading("five_hour", 100, ahead(2 * H))];

  it("has no limit without a live daemon connection", () => {
    expect(limitOf([], out)).toBeNull();
    expect(limitOf([{ status: "offline", lastSeenAt: ago(10_000), clientType: "claude_code" }], out)).toBeNull();
    expect(limitOf([{ status: "online", lastSeenAt: ago(H), clientType: "claude_code" }], out)).toBeNull();
  });

  it("reads only the clients that are connected now", () => {
    const offlineCodex = { status: "offline", lastSeenAt: ago(H), clientType: "codex" };
    expect(limitOf([live("claude_code"), offlineCodex], out)).toMatchObject({ state: "out" });
  });

  it("has no limit for a client whose plan Chorus cannot read", () => {
    expect(limitOf([live("claude_code"), live("openclaw")], out)).toBeNull();
    expect(limitOf([live("openclaw")], out)).toBeNull();
  });

  it("counts two connections of one client once", () => {
    expect(limitOf([live("claude_code"), live("claude_code")], out)).toEqual({
      state: "out", resetsAt: ahead(2 * H), observedAt: ago(H),
    });
  });
});

describe("agentTokenLimit: two clients", () => {
  it("has no limit while one client is free", () => {
    const samples = [reading("five_hour", 100, ahead(2 * H)), reading("seven_day", 30, ahead(D), { client: "codex" })];
    expect(limitOf(both, samples)).toBeNull();
    // Nothing is known about the second client: it counts as able to run.
    expect(limitOf(both, [reading("five_hour", 100, ahead(2 * H))])).toBeNull();
  });

  it("is out when both are used up, until the first of them resets", () => {
    const samples = [
      reading("five_hour", 100, ahead(2 * H), { observedAt: ago(4 * H) }),
      reading("seven_day", 100, ahead(3 * D), { client: "codex", observedAt: ago(2 * H) }),
    ];
    expect(limitOf(both, samples)).toEqual({ state: "out", resetsAt: ahead(2 * H), observedAt: ago(2 * H) });
  });

  it("is near when both are at their thresholds, until the first of them is below again", () => {
    const samples = [
      reading("five_hour", 93, ahead(3 * H)),
      reading("seven_day", 96, ahead(2 * D), { client: "codex" }),
    ];
    expect(limitOf(both, samples)).toMatchObject({ state: "near", resetsAt: ahead(3 * H) });
  });

  it("is near with one out and one near, and takes the time from both weekly limits, not from the 5-hour reset", () => {
    const samples = [
      // Used up for two hours, and at its weekly threshold for three days.
      reading("five_hour", 100, ahead(2 * H), { observedAt: ago(5 * H) }),
      reading("seven_day", 92, ahead(3 * D), { observedAt: ago(5 * H) }),
      // At its weekly threshold for four days.
      reading("seven_day", 95, ahead(4 * D), { client: "codex", observedAt: ago(2 * H) }),
    ];
    expect(limitOf(both, samples)).toEqual({ state: "near", resetsAt: ahead(3 * D), observedAt: ago(2 * H) });
  });

  it("counts a refused window of the client that is out, whatever percentage came with the refusal", () => {
    const samples = [
      reading("five_hour", 20, ahead(2 * H)),
      reading("seven_day", 60, ahead(3 * D), { status: "rejected" }),
      reading("seven_day", 95, ahead(4 * D), { client: "codex" }),
    ];
    expect(limitOf(both, samples)).toMatchObject({ state: "near", resetsAt: ahead(3 * D) });
  });

  it("names the 5-hour reset of the client that is out when nothing else holds it", () => {
    const samples = [
      reading("five_hour", 100, ahead(2 * H)),
      reading("seven_day", 95, ahead(4 * D), { client: "codex" }),
    ];
    expect(limitOf(both, samples)).toMatchObject({ state: "near", resetsAt: ahead(2 * H) });
  });
});

describe("agentTokenLimits", () => {
  const limitRow = (agentUuid: string | null, weeklyStopPercent: number) => ({
    agentUuid, unit: "percent", fiveHourSlowPercent: 70, fiveHourStopPercent: 90, weeklySlowPercent: 50, weeklyStopPercent,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.daemonConnection.findMany.mockResolvedValue([]);
    mockPrisma.agentSessionLimit.findMany.mockResolvedValue([]);
    mockPrisma.$queryRaw.mockResolvedValue([]);
  });

  it("asks nothing for no agents", async () => {
    expect((await agentTokenLimits(companyUuid, [], now)).size).toBe(0);
    expect(mockPrisma.daemonConnection.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("reads the whole retention period, not the last 24 hours, in three queries for any number of agents", async () => {
    await agentTokenLimits(companyUuid, ["a", "b", "c"], now);
    const [, ...values] = mockPrisma.$queryRaw.mock.calls[0];
    expect(values).toEqual([["a", "b", "c"], companyUuid, ago(PLAN_LIMIT_RETENTION_MS)]);
    expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(mockPrisma.daemonConnection.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.daemonConnection.findMany).toHaveBeenCalledWith({
      where: { companyUuid, agentUuid: { in: ["a", "b", "c"] } },
      select: { agentUuid: true, status: true, lastSeenAt: true, clientType: true },
    });
    expect(mockPrisma.agentSessionLimit.findMany).toHaveBeenCalledTimes(1);
  });

  it("gives each agent its own limit, and null without one", async () => {
    mockPrisma.daemonConnection.findMany.mockResolvedValue([
      { agentUuid: "out", ...live("claude_code") },
      { agentUuid: "near", ...live("codex") },
      { agentUuid: "free", ...live("claude_code") },
      // Its readings say "out", but it is not connected.
      { agentUuid: "gone", status: "offline", lastSeenAt: ago(H), clientType: "claude_code" },
    ]);
    mockPrisma.$queryRaw.mockResolvedValue([
      reading("five_hour", 100, ahead(2 * H), { agentUuid: "out", observedAt: ago(30 * H) }),
      reading("seven_day", 91, ahead(3 * D), { agentUuid: "near", client: "codex" }),
      reading("seven_day", 89, ahead(3 * D), { agentUuid: "free" }),
      reading("five_hour", 100, ahead(2 * H), { agentUuid: "gone" }),
    ]);
    const limits = await agentTokenLimits(companyUuid, ["out", "near", "free", "gone", "silent"], now);
    expect([...limits]).toEqual([
      ["out", { state: "out", resetsAt: ahead(2 * H), observedAt: ago(30 * H) }],
      ["near", { state: "near", resetsAt: ahead(3 * D), observedAt: ago(H) }],
      ["free", null],
      ["gone", null],
      ["silent", null],
    ]);
  });

  it("uses the agent's own stop threshold, or else the company's", async () => {
    mockPrisma.daemonConnection.findMany.mockResolvedValue([
      { agentUuid: "own", ...live("claude_code") }, { agentUuid: "company", ...live("claude_code") },
    ]);
    mockPrisma.agentSessionLimit.findMany.mockResolvedValue([limitRow(null, 95), limitRow("own", 60)]);
    mockPrisma.$queryRaw.mockResolvedValue([
      reading("seven_day", 62, ahead(D), { agentUuid: "own" }),
      reading("seven_day", 92, ahead(D), { agentUuid: "company" }),
    ]);
    const limits = await agentTokenLimits(companyUuid, ["own", "company"], now);
    expect(limits.get("own")).toMatchObject({ state: "near", resetsAt: ahead(D) });
    // Above the built-in 90, below the company's 95.
    expect(limits.get("company")).toBeNull();
  });

  it("still holds an agent that agentLimitStates calls ok because its reading is old", async () => {
    const old = reading("seven_day", 100, ahead(2 * D), { status: "rejected", observedAt: ago(7 * H) });
    mockPrisma.daemonConnection.findMany.mockResolvedValue([{ agentUuid: agent, ...live("claude_code") }]);
    mockPrisma.$queryRaw.mockResolvedValue([old]);
    expect((await agentLimitStates(companyUuid, [agent], now)).get(agent)).toBe("ok");
    expect((await agentTokenLimits(companyUuid, [agent], now)).get(agent)).toMatchObject({ state: "out", resetsAt: ahead(2 * D) });
  });
});
