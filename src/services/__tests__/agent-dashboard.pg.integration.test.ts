// Real-database test of session intervals → dashboard busy time. Run against a migrated, throwaway DB:
//   DATABASE_URL=postgresql://… pnpm prisma migrate deploy && DATABASE_URL=postgresql://… pnpm test:integration
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/event-bus", () => ({ eventBus: { emitChange: vi.fn() } }));

const url = process.env.DATABASE_URL;

describe.skipIf(!url)("agent dashboard busy time through the real session write path", () => {
  const companyUuid = randomUUID();
  const agentUuid = randomUUID();
  const H = 60 * 60 * 1000;
  const t0 = new Date("2026-11-20T08:00:00.000Z");
  const at = (offsetMs: number) => new Date(t0.getTime() + offsetMs);

  let prisma: typeof import("@/lib/prisma").prisma;
  let sessions: typeof import("@/services/session.service");
  let dashboard: typeof import("@/services/agent-dashboard.service");

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    sessions = await import("@/services/session.service");
    dashboard = await import("@/services/agent-dashboard.service");
    await prisma.company.create({ data: { uuid: companyUuid, name: `dash-${companyUuid.slice(0, 8)}` } });
    await prisma.agent.create({ data: { uuid: agentUuid, companyUuid, name: "Dash Agent" } });
  });

  afterAll(async () => {
    vi.useRealTimers();
    if (!prisma) return;
    await prisma.agentSessionInterval.deleteMany({ where: { companyUuid } });
    await prisma.agentSession.deleteMany({ where: { companyUuid } });
    await prisma.agent.deleteMany({ where: { companyUuid } });
    await prisma.company.deleteMany({ where: { uuid: companyUuid } });
  });

  it("counts both open stretches and excludes the closed gap", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });

    vi.setSystemTime(at(0));
    const session = await sessions.createSession({ companyUuid, agentUuid, name: "worker" });
    vi.setSystemTime(at(1 * H));
    await sessions.closeSession(companyUuid, session.uuid);
    vi.setSystemTime(at(3 * H));
    await sessions.reopenSession(companyUuid, session.uuid);

    // Mid-second-stretch: 1h closed stretch + 15m of the open one.
    vi.setSystemTime(at(3.25 * H));
    const open = await dashboard.getAgentDashboard(companyUuid, at(3.25 * H));
    expect(open.agents[0].busyPct["24h"]).toBe(Math.round(((1.25 * H) / (24 * H)) * 1000) / 10);
    expect(open.agents[0].activeSessions.map((s) => s.sessionUuid)).toEqual([session.uuid]);

    vi.setSystemTime(at(3.5 * H));
    await sessions.closeSession(companyUuid, session.uuid);

    const rows = await prisma.agentSessionInterval.findMany({
      where: { sessionUuid: session.uuid },
      orderBy: { startedAt: "asc" },
      select: { startedAt: true, endedAt: true },
    });
    expect(rows).toEqual([
      { startedAt: at(0), endedAt: at(1 * H) },
      { startedAt: at(3 * H), endedAt: at(3.5 * H) },
    ]);

    vi.setSystemTime(at(4 * H));
    const closed = await dashboard.getAgentDashboard(companyUuid, at(4 * H));
    // 1h + 30m busy; the 2h gap between close and reopen is not counted.
    expect(closed.agents[0].busyPct).toEqual({
      "24h": Math.round(((1.5 * H) / (24 * H)) * 1000) / 10,
      "7d": Math.round(((1.5 * H) / (7 * 24 * H)) * 1000) / 10,
    });
    expect(closed.agents[0].activeSessions).toEqual([]);
    expect(closed.agents[0].lastHeartbeatAt).toBe(at(3.5 * H).toISOString());
  });
});
