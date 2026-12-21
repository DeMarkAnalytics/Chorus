import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";

const mockTx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  agentPlanLimitSample: { deleteMany: vi.fn(), createMany: vi.fn() },
}));
const mockPrisma = vi.hoisted(() => ({
  agent: { findMany: vi.fn() },
  daemonConnection: { findMany: vi.fn() },
  $transaction: vi.fn(),
  $queryRaw: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  PLAN_LIMIT_RETENTION_MS,
  buildAccounts,
  buildPlanLimits,
  getAgentPlanLimitsForCaller,
  latestPlanLimitSamples,
  parseAccountAliases,
  planLimitSnapshotSchema,
  recentClientTypes,
  recordPlanLimitSnapshots,
  recordTurnPlanLimits,
  type PlanLimitSampleRow,
} from "@/services/plan-limit.service";

const H = 60 * 60 * 1000;
const now = new Date("2026-12-09T17:00:00.000Z");
const at = (ms: number) => new Date(now.getTime() - ms);
const companyUuid = "company-1";

// C1 built from the fleet-survey fixtures (task 995b697c).
// homer daemon frame (1bf6bcf1): five_hour 0.18 @1796850000, seven_day 0.34 @1797357600.
const claudeDaemon = {
  credentialKind: "daemon",
  source: "claude_code",
  observedAt: "2026-12-09T16:18:42.089Z",
  windows: [
    { window: "five_hour", usedPercent: 18, resetsAt: "2026-12-09T21:00:00Z", status: "allowed" },
    { window: "seven_day", usedPercent: 34, resetsAt: "2026-12-15T18:00:00Z", status: "allowed" },
  ],
};
// bob /api/oauth/usage body (3cd7c10b): microsecond offsets as reported.
const claudeSeat = {
  credentialKind: "seat",
  source: "claude_code",
  observedAt: "2026-12-09T16:18:19Z",
  windows: [
    { window: "five_hour", usedPercent: 18.0, resetsAt: "2026-12-09T20:59:59.513072+00:00", status: null },
    { window: "seven_day", usedPercent: 35.0, resetsAt: "2026-12-15T17:59:59.513092+00:00", status: null },
  ],
};
// mario Codex notification (734555f7): weekly primary only, secondary null.
const codexWeekly = {
  credentialKind: "codex",
  source: "codex",
  observedAt: "2026-12-09T16:16:09Z",
  windows: [{ window: "seven_day", usedPercent: 57, resetsAt: "2026-12-14T20:17:39Z" }],
};

beforeEach(() => {
  vi.resetAllMocks();
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockTx) => unknown) => fn(mockTx));
  mockTx.agentPlanLimitSample.createMany.mockImplementation(({ data }: { data: unknown[] }) => ({ count: data.length }));
  mockTx.$queryRaw.mockResolvedValue([{ name: "homer" }]);
});

describe("planLimitSnapshotSchema (C1)", () => {
  it("accepts the survey fixtures, including a single Codex window", () => {
    for (const s of [claudeDaemon, claudeSeat, codexWeekly]) {
      expect(planLimitSnapshotSchema.safeParse(s).success).toBe(true);
    }
  });

  it.each([
    ["an identity field", { ...claudeDaemon, agentUuid: "x" }],
    ["credentialKey", { ...claudeDaemon, credentialKey: "bob:daemon" }],
    ["an unknown window key", { ...codexWeekly, windows: [{ ...codexWeekly.windows[0], extra: 1 }] }],
    ["usedPercent above 100", { ...codexWeekly, windows: [{ window: "seven_day", usedPercent: 101 }] }],
    ["a 0–1 fraction label", { ...codexWeekly, windows: [{ window: "seven_day", usedPercent: -0.1 }] }],
    ["an unknown window", { ...codexWeekly, windows: [{ window: "monthly", usedPercent: 1 }] }],
    ["no windows", { ...codexWeekly, windows: [] }],
    ["duplicate windows", { ...codexWeekly, windows: [codexWeekly.windows[0], codexWeekly.windows[0]] }],
    ["a mismatched source", { ...codexWeekly, source: "claude_code" }],
    ["a non-ISO observedAt", { ...codexWeekly, observedAt: "yesterday" }],
  ])("rejects %s", (_label, body) => {
    expect(planLimitSnapshotSchema.safeParse(body).success).toBe(false);
  });
});

describe("recordPlanLimitSnapshots", () => {
  it("writes one sample per window with the turn uuid and derived credentialKey, and prunes past 14 days", async () => {
    const result = await recordPlanLimitSnapshots({
      companyUuid, agentUuid: "agent-h", turnUuid: "turn-1", snapshots: [claudeDaemon], now,
    });

    expect(result).toEqual({ ok: true, written: 2 });
    const [sql, ...lockArgs] = mockTx.$queryRaw.mock.calls[0];
    expect(sql.join("?")).toContain("FOR SHARE");
    expect(lockArgs).toEqual(["agent-h", companyUuid]);
    expect(mockTx.agentPlanLimitSample.deleteMany).toHaveBeenCalledWith({
      where: { companyUuid, observedAt: { lt: new Date(now.getTime() - PLAN_LIMIT_RETENTION_MS) } },
    });
    const { data, skipDuplicates } = mockTx.agentPlanLimitSample.createMany.mock.calls[0][0];
    expect(skipDuplicates).toBe(true);
    expect(data).toEqual([
      {
        companyUuid, agentUuid: "agent-h", credentialKey: "homer:daemon", credentialKind: "daemon", source: "claude_code",
        window: "five_hour", usedPercent: 18, resetsAt: new Date("2026-12-09T21:00:00Z"), status: "allowed",
        observedAt: new Date("2026-12-09T16:18:42.089Z"), turnUuid: "turn-1",
      },
      expect.objectContaining({ window: "seven_day", usedPercent: 34, turnUuid: "turn-1" }),
    ]);
  });

  it("stores a single-window Codex snapshot without inventing the 5-hour window", async () => {
    mockTx.$queryRaw.mockResolvedValue([{ name: "mario" }]);
    await recordPlanLimitSnapshots({ companyUuid, agentUuid: "agent-m", snapshots: [codexWeekly], now });
    const { data } = mockTx.agentPlanLimitSample.createMany.mock.calls[0][0];
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ credentialKey: "mario:codex", window: "seven_day", usedPercent: 57, status: null, turnUuid: null });
  });

  it("writes nothing when any snapshot is invalid", async () => {
    const result = await recordPlanLimitSnapshots({
      companyUuid, agentUuid: "agent-h", snapshots: [claudeDaemon, { ...codexWeekly, windows: [] }], now,
    });
    expect(result.ok).toBe(false);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("reports only the rows actually inserted, so a retried turn advance writes 0", async () => {
    mockTx.agentPlanLimitSample.createMany.mockReturnValue({ count: 0 });
    const result = await recordPlanLimitSnapshots({
      companyUuid, agentUuid: "agent-h", turnUuid: "turn-1", snapshots: [claudeDaemon], now,
    });
    expect(result).toEqual({ ok: true, written: 0 });
  });

  it("rejects a repeated credential kind", async () => {
    const result = await recordPlanLimitSnapshots({
      companyUuid, agentUuid: "agent-h", snapshots: [claudeDaemon, { ...claudeDaemon, windows: [claudeDaemon.windows[0]] }], now,
    });
    expect(result).toEqual({ ok: false, message: "credentialKind must be unique" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects more than one snapshot per credential kind", async () => {
    const result = await recordPlanLimitSnapshots({
      companyUuid, agentUuid: "agent-h", snapshots: [claudeDaemon, claudeSeat, codexWeekly, claudeDaemon], now,
    });
    expect(result.ok).toBe(false);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects an observedAt more than 10 minutes in the future", async () => {
    const future = { ...codexWeekly, observedAt: new Date(now.getTime() + 11 * 60 * 1000).toISOString() };
    const result = await recordPlanLimitSnapshots({ companyUuid, agentUuid: "agent-h", snapshots: [future], now });
    expect(result).toEqual({ ok: false, message: "observedAt is in the future" });
  });

  it("rejects an agent outside the company", async () => {
    mockTx.$queryRaw.mockResolvedValue([]);
    const result = await recordPlanLimitSnapshots({ companyUuid, agentUuid: "other", snapshots: [claudeDaemon], now });
    expect(result).toEqual({ ok: false, message: "Unknown agent" });
    expect(mockTx.agentPlanLimitSample.createMany).not.toHaveBeenCalled();
  });

  it("does nothing for an empty list", async () => {
    expect(await recordPlanLimitSnapshots({ companyUuid, agentUuid: "a", snapshots: [], now })).toEqual({ ok: true, written: 0 });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("recordTurnPlanLimits (C2)", () => {
  const turn = { companyUuid, agentUuid: "agent-h", turnUuid: "turn-1" };

  it("stores valid snapshots against the turn", async () => {
    await recordTurnPlanLimits({ ...turn, rateLimits: [claudeDaemon] });
    expect(mockTx.agentPlanLimitSample.createMany.mock.calls[0][0].data).toHaveLength(2);
    expect(mockTx.agentPlanLimitSample.createMany.mock.calls[0][0].data[0].turnUuid).toBe("turn-1");
  });

  it.each([
    ["a string", "bad"],
    ["an object", claudeDaemon],
    ["invalid snapshots", [{ nope: true }]],
  ])("ignores %s without writing or throwing", async (_label, rateLimits) => {
    await expect(recordTurnPlanLimits({ ...turn, rateLimits })).resolves.toBeUndefined();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("swallows a storage failure", async () => {
    mockPrisma.$transaction.mockRejectedValue(new Error("db down"));
    await expect(recordTurnPlanLimits({ ...turn, rateLimits: [claudeDaemon] })).resolves.toBeUndefined();
  });
});

describe("latestPlanLimitSamples / recentClientTypes", () => {
  it("reads the newest row per credential window in one query", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([]);
    await latestPlanLimitSamples(companyUuid, ["a", "b"], now);
    expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = mockPrisma.$queryRaw.mock.calls[0];
    expect(strings.join("?")).toContain('DISTINCT ON ("agentUuid", "credentialKey", "window")');
    expect(values).toEqual([companyUuid, ["a", "b"], new Date(now.getTime() - PLAN_LIMIT_RETENTION_MS)]);
  });

  it("returns client types per agent from connections seen in 14 days", async () => {
    mockPrisma.daemonConnection.findMany.mockResolvedValue([
      { agentUuid: "a", clientType: "claude_code" },
      { agentUuid: "a", clientType: "codex" },
      { agentUuid: "b", clientType: "codex" },
    ]);
    const types = await recentClientTypes(companyUuid, ["a", "b"], now);
    expect(mockPrisma.daemonConnection.findMany.mock.calls[0][0].where).toEqual({
      companyUuid, agentUuid: { in: ["a", "b"] }, lastSeenAt: { gte: new Date(now.getTime() - PLAN_LIMIT_RETENTION_MS) },
    });
    expect([...types.get("a")!]).toEqual(["claude_code", "codex"]);
    expect([...types.get("b")!]).toEqual(["codex"]);
  });

  it("skips both queries with no agents", async () => {
    expect(await latestPlanLimitSamples(companyUuid, [], now)).toEqual([]);
    expect((await recentClientTypes(companyUuid, [], now)).size).toBe(0);
    expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
    expect(mockPrisma.daemonConnection.findMany).not.toHaveBeenCalled();
  });
});

const sample = (o: Partial<PlanLimitSampleRow>): PlanLimitSampleRow => ({
  agentUuid: "agent-b",
  credentialKey: "bob:daemon",
  credentialKind: "daemon",
  source: "claude_code",
  window: "five_hour",
  usedPercent: 18,
  resetsAt: new Date("2026-12-09T21:00:00Z"),
  status: "allowed",
  observedAt: at(H),
  ...o,
});

describe("buildPlanLimits (C4)", () => {
  it("adds no_data placeholders for each expected unreported window of a Claude agent", () => {
    const limits = buildPlanLimits({ agentName: "bob", samples: [sample({})], clientTypes: new Set(["claude_code"]), now });
    expect(limits).toEqual([
      {
        credentialKey: "bob:daemon", credentialKind: "daemon", source: "claude_code", window: "five_hour",
        usedPercent: 18, resetsAt: "2026-12-09T21:00:00.000Z", status: "allowed", observedAt: at(H).toISOString(), stale: false,
      },
      {
        credentialKey: "bob:daemon", credentialKind: "daemon", source: "claude_code", window: "seven_day",
        usedPercent: null, resetsAt: null, status: "no_data", observedAt: null, stale: false,
      },
    ]);
  });

  it("expects seat only when a seat sample exists", () => {
    const withoutSeat = buildPlanLimits({ agentName: "riker", samples: [], clientTypes: new Set(["claude_code"]), now });
    expect(withoutSeat.map((l) => l.credentialKind)).toEqual(["daemon", "daemon"]);

    const withSeat = buildPlanLimits({
      agentName: "bob",
      samples: [sample({ credentialKey: "bob:seat", credentialKind: "seat", window: "seven_day" })],
      clientTypes: new Set(["claude_code"]),
      now,
    });
    expect(withSeat.map((l) => `${l.credentialKind}/${l.window}/${l.status}`)).toEqual([
      "daemon/five_hour/no_data",
      "daemon/seven_day/no_data",
      "seat/five_hour/no_data",
      "seat/seven_day/allowed",
    ]);
  });

  it("shows Codex's missing 5-hour window as no_data, not 0", () => {
    const limits = buildPlanLimits({
      agentName: "mario",
      samples: [sample({ credentialKey: "mario:codex", credentialKind: "codex", source: "codex", window: "seven_day", usedPercent: 57 })],
      clientTypes: new Set(["codex"]),
      now,
    });
    expect(limits.map((l) => [l.window, l.usedPercent, l.status])).toEqual([
      ["five_hour", null, "no_data"],
      ["seven_day", 57, "allowed"],
    ]);
  });

  it("keeps the newest sample per kind and window across a rename, under the current name", () => {
    const limits = buildPlanLimits({
      agentName: "robert",
      samples: [sample({ usedPercent: 10, observedAt: at(5 * H) }), sample({ credentialKey: "robert:daemon", usedPercent: 20, observedAt: at(H) })],
      clientTypes: new Set(["claude_code"]),
      now,
    });
    expect(limits.map((l) => [l.credentialKey, l.window, l.usedPercent])).toEqual([
      ["robert:daemon", "five_hour", 20],
      ["robert:daemon", "seven_day", null],
    ]);
  });

  it("marks samples older than 6 hours stale", () => {
    const limits = buildPlanLimits({
      agentName: "bob",
      samples: [sample({ observedAt: at(6 * H) }), sample({ window: "seven_day", observedAt: at(6 * H + 1) })],
      clientTypes: undefined,
      now,
    });
    expect(limits.map((l) => l.stale)).toEqual([false, true]);
  });

  it("keeps samples outside the expected set and expects nothing for other backends", () => {
    expect(buildPlanLimits({ agentName: "x", samples: [], clientTypes: new Set(["dsh", "browser"]), now })).toEqual([]);
    const limits = buildPlanLimits({ agentName: "bob", samples: [sample({})], clientTypes: undefined, now });
    expect(limits).toHaveLength(1);
  });
});

describe("parseAccountAliases", () => {
  it("parses a credentialKey → label map", () => {
    expect([...parseAccountAliases('{"bob:daemon":" team ","homer:daemon":"team"}')]).toEqual([
      ["bob:daemon", "team"],
      ["homer:daemon", "team"],
    ]);
  });

  it.each([undefined, "", "not json", "[1]", "null", '{"bob:daemon":5,"x":""}'])("ignores %s", (raw) => {
    expect(parseAccountAliases(raw).size).toBe(0);
  });
});

describe("buildAccounts", () => {
  const entry = (credentialKey: string, window: string, observedAt: Date | null, usedPercent: number | null) => ({
    credentialKey,
    credentialKind: credentialKey.split(":")[1],
    source: "claude_code",
    window,
    usedPercent,
    resetsAt: null,
    status: observedAt ? "allowed" : "no_data",
    observedAt: observedAt?.toISOString() ?? null,
    stale: false,
  });

  it("groups aliased credentials and shows the newest sample per window", () => {
    const accounts = buildAccounts(
      [
        { uuid: "b", name: "bob", planLimits: [entry("bob:daemon", "five_hour", at(2 * H), 16), entry("bob:seat", "seven_day", at(H), 35)] },
        { uuid: "h", name: "homer", planLimits: [entry("homer:daemon", "five_hour", at(H), 18), entry("homer:daemon", "seven_day", null, null)] },
        { uuid: "m", name: "mario", planLimits: [entry("mario:codex", "seven_day", at(H), 57)] },
      ],
      new Map([["bob:daemon", "claude-team"], ["bob:seat", "claude-team"], ["homer:daemon", "claude-team"]])
    );

    expect(accounts).toHaveLength(2);
    expect(accounts[0]).toMatchObject({
      account: "claude-team",
      aliased: true,
      credentialKeys: ["bob:daemon", "bob:seat", "homer:daemon"],
      agents: [{ uuid: "b", name: "bob" }, { uuid: "h", name: "homer" }],
    });
    expect(accounts[0].windows.map((w) => [w.window, w.credentialKey, w.usedPercent])).toEqual([
      ["five_hour", "homer:daemon", 18],
      ["seven_day", "bob:seat", 35],
    ]);
    expect(accounts[1]).toMatchObject({ account: "mario:codex", aliased: false, credentialKeys: ["mario:codex"] });
    expect(accounts[1].windows.map((w) => w.window)).toEqual(["seven_day"]);
  });

  it("never merges two unaliased agents that share a name", () => {
    const accounts = buildAccounts(
      [
        { uuid: "c1", name: "Claude", planLimits: [entry("Claude:daemon", "five_hour", at(H), 10)] },
        { uuid: "c2", name: "Claude", planLimits: [entry("Claude:daemon", "five_hour", at(2 * H), 90)] },
      ],
      new Map()
    );
    expect(accounts.map((a) => [a.account, a.agents.map((g) => g.uuid), a.windows[0].usedPercent])).toEqual([
      ["Claude:daemon", ["c1"], 10],
      ["Claude:daemon", ["c2"], 90],
    ]);
  });

  it("shows no_data for a window none of the group's credentials reported", () => {
    const [account] = buildAccounts([{ uuid: "r", name: "riker", planLimits: [entry("riker:daemon", "five_hour", null, null)] }], new Map());
    expect(account.windows).toEqual([
      { window: "five_hour", credentialKey: null, usedPercent: null, resetsAt: null, status: "no_data", observedAt: null, stale: false },
    ]);
  });
});

describe("getAgentPlanLimitsForCaller", () => {
  const owner = "owner-1";
  const row = (agentUuid: string, key: string, kind: string, window: string, ageMs: number, extra: Partial<PlanLimitSampleRow> = {}): PlanLimitSampleRow => ({
    agentUuid,
    credentialKey: key,
    credentialKind: kind,
    source: kind === "codex" ? "codex" : "claude_code",
    window,
    usedPercent: 40,
    resetsAt: new Date(now.getTime() + 2 * H),
    status: "allowed",
    observedAt: at(ageMs),
    ...extra,
  });
  const aliasEnv = (value?: string) => {
    if (value === undefined) delete process.env.CHORUS_PLAN_LIMIT_ACCOUNT_ALIASES;
    else process.env.CHORUS_PLAN_LIMIT_ACCOUNT_ALIASES = value;
  };

  beforeEach(() => aliasEnv(undefined));
  afterAll(() => aliasEnv(undefined));

  it("returns an empty list for a caller with no owner, and not-found when an agentUuid is given", async () => {
    const empty = await getAgentPlanLimitsForCaller({ companyUuid, ownerUuid: undefined, now });
    expect(empty).toEqual({ generatedAt: now.toISOString(), agents: [] });
    expect(await getAgentPlanLimitsForCaller({ companyUuid, ownerUuid: undefined, agentUuid: "a1", now })).toEqual({ notFound: true });
    expect(mockPrisma.agent.findMany).not.toHaveBeenCalled();
  });

  it("scopes the agent query to the company and caller's owner, and adds the uuid filter only when given", async () => {
    mockPrisma.agent.findMany.mockResolvedValue([]);
    await getAgentPlanLimitsForCaller({ companyUuid, ownerUuid: owner, now });
    expect(mockPrisma.agent.findMany.mock.calls[0][0].where).toEqual({ companyUuid, ownerUuid: owner });
    await getAgentPlanLimitsForCaller({ companyUuid, ownerUuid: owner, agentUuid: "a1", now });
    expect(mockPrisma.agent.findMany.mock.calls[1][0].where).toEqual({ companyUuid, ownerUuid: owner, uuid: "a1" });
  });

  it("returns the same not-found for an agentUuid outside scope as for an unknown one", async () => {
    mockPrisma.agent.findMany.mockResolvedValue([]);
    const outOfScope = await getAgentPlanLimitsForCaller({ companyUuid, ownerUuid: owner, agentUuid: "other-owners-agent", now });
    const unknown = await getAgentPlanLimitsForCaller({ companyUuid, ownerUuid: owner, agentUuid: "no-such-agent", now });
    expect(outOfScope).toEqual({ notFound: true });
    expect(unknown).toEqual(outOfScope);
    expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("gives an agent with no samples readings: [], sorts agents by name, and never reads client types", async () => {
    mockPrisma.agent.findMany.mockResolvedValue([
      { uuid: "a2", name: "zed" },
      { uuid: "a1", name: "alpha" },
    ]);
    mockPrisma.$queryRaw.mockResolvedValue([row("a2", "zed:daemon", "daemon", "five_hour", H)]);

    const result = await getAgentPlanLimitsForCaller({ companyUuid, ownerUuid: owner, now });

    if ("notFound" in result) throw new Error("unexpected notFound");
    expect(result.agents.map((a) => [a.name, a.readings.length])).toEqual([["alpha", 0], ["zed", 1]]);
    expect(mockPrisma.daemonConnection.findMany).not.toHaveBeenCalled();
  });

  it("maps a reading to the contract, ordered by kind then window", async () => {
    mockPrisma.agent.findMany.mockResolvedValue([{ uuid: "a1", name: "homer" }]);
    mockPrisma.$queryRaw.mockResolvedValue([
      row("a1", "homer:seat", "seat", "five_hour", H),
      row("a1", "homer:daemon", "daemon", "seven_day", H),
      row("a1", "homer:daemon", "daemon", "five_hour", H, { status: null }),
    ]);

    const result = await getAgentPlanLimitsForCaller({ companyUuid, ownerUuid: owner, now });

    if ("notFound" in result) throw new Error("unexpected notFound");
    expect(result.agents[0].readings.map((r) => [r.credentialKind, r.window])).toEqual([
      ["daemon", "five_hour"], ["daemon", "seven_day"], ["seat", "five_hour"],
    ]);
    expect(result.agents[0].readings[0]).toEqual({
      account: expect.stringMatching(/^acct-[0-9a-f]{8}$/),
      aliased: false,
      credentialKind: "daemon",
      source: "claude_code",
      window: "five_hour",
      usedPercent: 40,
      status: null,
      resetsAt: new Date(now.getTime() + 2 * H).toISOString(),
      observedAt: at(H).toISOString(),
      stale: false,
      staleReason: null,
    });
  });

  it("labels with the alias when configured, else a stable opaque label that is distinct per credential", async () => {
    aliasEnv(JSON.stringify({ "homer:daemon": "Team seat A" }));
    mockPrisma.agent.findMany.mockResolvedValue([{ uuid: "a1", name: "homer" }]);
    mockPrisma.$queryRaw.mockResolvedValue([
      row("a1", "homer:daemon", "daemon", "five_hour", H),
      row("a1", "homer:seat", "seat", "five_hour", H),
    ]);

    const first = await getAgentPlanLimitsForCaller({ companyUuid, ownerUuid: owner, now });
    const second = await getAgentPlanLimitsForCaller({ companyUuid, ownerUuid: owner, now });

    if ("notFound" in first || "notFound" in second) throw new Error("unexpected notFound");
    const [aliased, opaque] = first.agents[0].readings;
    expect([aliased.account, aliased.aliased]).toEqual(["Team seat A", true]);
    expect(opaque.aliased).toBe(false);
    expect(opaque.account).toMatch(/^acct-[0-9a-f]{8}$/);
    expect(second.agents[0].readings[1].account).toBe(opaque.account);
  });

  it("sets staleReason: age first, then a reset since the reading, else null", async () => {
    mockPrisma.agent.findMany.mockResolvedValue([{ uuid: "a1", name: "homer" }]);
    mockPrisma.$queryRaw.mockResolvedValue([
      row("a1", "homer:daemon", "daemon", "five_hour", 7 * H, { resetsAt: at(H) }),
      row("a1", "homer:daemon", "daemon", "seven_day", H, { resetsAt: at(60_000) }),
      row("a1", "homer:seat", "seat", "five_hour", H),
      row("a1", "homer:seat", "seat", "seven_day", H, { resetsAt: null }),
    ]);

    const result = await getAgentPlanLimitsForCaller({ companyUuid, ownerUuid: owner, now });

    if ("notFound" in result) throw new Error("unexpected notFound");
    expect(result.agents[0].readings.map((r) => [r.staleReason, r.stale])).toEqual([
      ["older_than_6h", true],
      ["reset_since_reading", true],
      [null, false],
      [null, false],
    ]);
  });

  it("never serializes credentialKey, token counts or cost", async () => {
    aliasEnv(JSON.stringify({ "homer:daemon": "Team seat A" }));
    mockPrisma.agent.findMany.mockResolvedValue([{ uuid: "a1", name: "homer" }]);
    mockPrisma.$queryRaw.mockResolvedValue([
      row("a1", "homer:daemon", "daemon", "five_hour", H),
      row("a1", "homer:seat", "seat", "five_hour", H),
    ]);

    const json = JSON.stringify(await getAgentPlanLimitsForCaller({ companyUuid, ownerUuid: owner, now }));

    expect(json).not.toMatch(/credentialKey|homer:daemon|homer:seat|tokens|cost/i);
  });
});
