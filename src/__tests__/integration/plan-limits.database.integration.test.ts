// Opt-in: set AGENT_DASHBOARD_DATABASE_URL to an isolated, migrated database; skipped otherwise.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
// Relative import: the "@/generated/prisma/client" alias points at a test stub.
import { PrismaClient } from "../../generated/prisma/client";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/event-bus", () => ({ eventBus: { emitChange: vi.fn() } }));
// The stub's DbNull is a string; the real query needs Prisma's sentinel.
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));

const url = process.env.AGENT_DASHBOARD_DATABASE_URL;

describe.skipIf(!url)("agent dashboard v2 against a real database", () => {
  const companyUuid = randomUUID();
  const otherCompanyUuid = randomUUID();
  const homer = randomUUID();
  const mario = randomUUID();
  const auth = { type: "user" as const, companyUuid, actorUuid: randomUUID() };
  const H = 60 * 60 * 1000;
  const now = new Date("2026-12-09T17:00:00.000Z");
  const at = (ms: number) => new Date(now.getTime() - ms);

  let pool: pg.Pool;
  let prisma: PrismaClient;
  let planLimits: typeof import("@/services/plan-limit.service");
  let dashboard: typeof import("@/services/agent-dashboard.service");

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = prisma;
    planLimits = await import("@/services/plan-limit.service");
    dashboard = await import("@/services/agent-dashboard.service");
    for (const uuid of [companyUuid, otherCompanyUuid]) {
      await prisma.company.create({ data: { uuid, name: `pl-${uuid.slice(0, 8)}` } });
    }
    await prisma.agent.create({ data: { uuid: homer, companyUuid, name: "homer" } });
    await prisma.agent.create({ data: { uuid: mario, companyUuid, name: "mario" } });
    await prisma.daemonConnection.create({ data: { companyUuid, agentUuid: homer, clientType: "claude_code", lastSeenAt: at(H) } });
    await prisma.daemonConnection.create({ data: { companyUuid, agentUuid: mario, clientType: "codex", lastSeenAt: at(H) } });

    const session = await prisma.daemonSession.create({ data: { companyUuid, agentUuid: homer, sessionId: randomUUID() } });
    const turn = (seq: number, endedAt: Date, usage: object | undefined, trigger = "task_assigned") =>
      prisma.daemonSessionTurn.create({
        data: { sessionUuid: session.uuid, seq, trigger, status: "ended", startedAt: endedAt, endedAt, ...(usage ? { usage } : {}) },
      });
    await turn(1, at(2 * H), { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 0, cacheCreationTokens: 0, model: "claude-opus-5-5", source: "claude_code" });
    await turn(2, at(3 * 24 * H), { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, model: "sonnet", source: "claude_code" }, "cli_session");
    await turn(3, at(H), undefined);
    await turn(4, at(8 * 24 * H), { inputTokens: 9, outputTokens: 9, model: "claude-opus-5-5", source: "claude_code" });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.agentPlanLimitSample.deleteMany({ where: { companyUuid: { in: [companyUuid, otherCompanyUuid] } } });
    await prisma.daemonSession.deleteMany({ where: { companyUuid } });
    await prisma.daemonConnection.deleteMany({ where: { companyUuid } });
    await prisma.agent.deleteMany({ where: { companyUuid } });
    await prisma.company.deleteMany({ where: { uuid: { in: [companyUuid, otherCompanyUuid] } } });
    await prisma.$disconnect();
    await pool.end();
  });

  it("stores snapshots, prunes past 14 days and serves the newest window with placeholders", async () => {
    const snapshot = (observedAt: Date, fiveHour: number) => ({
      credentialKind: "daemon",
      source: "claude_code",
      observedAt: observedAt.toISOString(),
      windows: [
        { window: "five_hour", usedPercent: fiveHour, resetsAt: "2026-12-09T21:00:00Z", status: "allowed" },
        { window: "seven_day", usedPercent: 34, resetsAt: "2026-12-15T18:00:00Z", status: "allowed" },
      ],
    });
    // An old row that the next insert prunes, and another company's row it must not touch.
    await prisma.agentPlanLimitSample.create({
      data: {
        companyUuid, agentUuid: homer, credentialKey: "homer:daemon", credentialKind: "daemon", source: "claude_code",
        window: "five_hour", usedPercent: 99, observedAt: at(15 * 24 * H),
      },
    });
    await prisma.agentPlanLimitSample.create({
      data: {
        companyUuid: otherCompanyUuid, agentUuid: randomUUID(), credentialKey: "x:daemon", credentialKind: "daemon",
        source: "claude_code", window: "five_hour", usedPercent: 1, observedAt: at(15 * 24 * H),
      },
    });

    expect(await planLimits.recordPlanLimitSnapshots({ companyUuid, agentUuid: homer, snapshots: [snapshot(at(7 * H), 10)], now })).toEqual({ ok: true, written: 2 });
    expect(
      await planLimits.recordPlanLimitSnapshots({ companyUuid, agentUuid: homer, turnUuid: "turn-x", snapshots: [snapshot(at(30 * 60 * 1000), 18)], now })
    ).toEqual({ ok: true, written: 2 });
    // A retried terminal advance for the same turn inserts nothing.
    expect(
      await planLimits.recordPlanLimitSnapshots({ companyUuid, agentUuid: homer, turnUuid: "turn-x", snapshots: [snapshot(at(30 * 60 * 1000), 18)], now })
    ).toEqual({ ok: true, written: 0 });
    await planLimits.recordPlanLimitSnapshots({
      companyUuid, agentUuid: mario, now,
      snapshots: [{ credentialKind: "codex", source: "codex", observedAt: at(H).toISOString(), windows: [{ window: "seven_day", usedPercent: 57, resetsAt: "2026-12-14T20:17:39Z" }] }],
    });

    expect(await prisma.agentPlanLimitSample.count({ where: { companyUuid, usedPercent: 99 } })).toBe(0);
    expect(await prisma.agentPlanLimitSample.count({ where: { companyUuid: otherCompanyUuid } })).toBe(1);
    expect(await prisma.agentPlanLimitSample.count({ where: { companyUuid, turnUuid: "turn-x" } })).toBe(2);

    const result = await dashboard.getAgentDashboard(auth, now);
    const [h, m] = result.agents;

    expect(h.planLimits.map((p) => [p.credentialKey, p.window, p.usedPercent, p.stale])).toEqual([
      ["homer:daemon", "five_hour", 18, false],
      ["homer:daemon", "seven_day", 34, false],
    ]);
    expect(m.planLimits.map((p) => [p.credentialKey, p.window, p.usedPercent, p.status])).toEqual([
      ["mario:codex", "five_hour", null, "no_data"],
      ["mario:codex", "seven_day", 57, null],
    ]);

    // Opus 1M in + 100k out = $6; sonnet alias 1M in = $2 (7d only).
    expect(h.tokens.h24).toEqual({ in: 1_000_000, out: 100_000, cacheRead: 0, cacheWrite: 0, estUsd: 6 });
    expect(h.tokens.d7).toEqual({ in: 2_000_000, out: 100_000, cacheRead: 0, cacheWrite: 0, estUsd: 8 });
    expect(h.tokens.byModel.map((b) => b.model)).toEqual(["claude-opus-5-5", "claude-sonnet-5-5"]);
    expect(h.tokens.coverage).toEqual(["daemon", "cli_session"]);
    expect(m.tokens.d7.in).toBe(0);

    expect(result.accounts.map((a) => a.account)).toEqual(["homer:daemon", "mario:codex"]);
  });
});
