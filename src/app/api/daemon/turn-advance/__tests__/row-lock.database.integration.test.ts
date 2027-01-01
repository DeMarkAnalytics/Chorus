import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { NextRequest } from "next/server";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../../generated/prisma/client";

const state = vi.hoisted(() => ({ db: null as unknown, companyUuid: "", agentUuid: "" }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", () => ({
  getAuthContext: async () => ({
    type: "agent",
    companyUuid: state.companyUuid,
    actorUuid: state.agentUuid,
  }),
}));

const url = process.env.RESEARCH_DATABASE_URL;
describe.skipIf(!url)("concurrent exact wake reports in PostgreSQL", () => {
  let db: PrismaClient;
  let pool: pg.Pool;
  let post: typeof import("../route").POST;
  const applicationName = `turn-advance-${randomUUID()}`;

  beforeAll(async () => {
    const database = url && new URL(url);
    if (!database || !["postgres:", "postgresql:"].includes(database.protocol)
      || !["localhost", "127.0.0.1"].includes(database.hostname) || database.port !== "5435"
      || database.searchParams.has("host") || database.searchParams.has("port")) {
      throw new Error("Use the isolated PostgreSQL test database on loopback port 5435");
    }
    vi.stubEnv("REDIS_URL", "");
    vi.stubEnv("REDIS_HOST", "");
    database.searchParams.set("application_name", applicationName);
    pool = new pg.Pool({ connectionString: database.href, max: 3 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
    ({ POST: post } = await import("../route"));
  });

  afterAll(async () => {
    if (!db) return;
    try {
      if (state.companyUuid) {
        const tenant = { companyUuid: state.companyUuid };
        await db.daemonSessionTurn.deleteMany({ where: { session: tenant } });
        await db.daemonSession.deleteMany({ where: tenant });
        await db.daemonConnection.deleteMany({ where: tenant });
        await db.agent.deleteMany({ where: tenant });
        await db.company.delete({ where: { uuid: state.companyUuid } });
      }
    } finally {
      await db.$disconnect();
      await pool.end();
      vi.unstubAllEnvs();
    }
  });

  it("replays the duplicate report after waiting on the winner's session row lock", async () => {
    const company = await db.company.create({ data: { name: "Turn report race" } });
    state.companyUuid = company.uuid;
    const agent = await db.agent.create({ data: { companyUuid: company.uuid, name: "Test agent" } });
    state.agentUuid = agent.uuid;
    const tenant = { companyUuid: company.uuid, agentUuid: agent.uuid };
    const connection = await db.daemonConnection.create({ data: {
      ...tenant, host: "test", cwd: "/tmp/test", clientType: "codex", status: "online",
    } });
    const session = await db.daemonSession.create({ data: {
      ...tenant, sessionId: randomUUID(), originConnectionUuid: connection.uuid,
    } });
    const turn = await db.daemonSessionTurn.create({ data: {
      sessionUuid: session.uuid, seq: 1, trigger: "human_instruction",
    } });

    const updatedSession = vi.fn();
    let releaseCommit!: () => void;
    const commitBarrier = new Promise<void>((resolve) => { releaseCommit = resolve; });
    state.db = db.$extends({
      query: {
        daemonSession: {
          async updateMany({ args, query }) {
            const result = await query(args);
            updatedSession();
            await commitBarrier;
            return result;
          },
        },
      },
    });

    const body = {
      connectionUuid: connection.uuid, sessionId: session.sessionId, wakeRecoveryProtocol: 1,
      turnUuid: turn.uuid, turnUuids: [turn.uuid], admissionUuid: randomUUID(),
      backendSessionId: randomUUID(), status: "running",
    };
    const report = () => post(new NextRequest("http://localhost/api/daemon/turn-advance", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }), { params: Promise.resolve({}) });

    const reports = [report()];
    try {
      await vi.waitFor(() => expect(updatedSession).toHaveBeenCalledTimes(1), { timeout: 2000 });
      reports.push(report());
      // PostgreSQL must see the second report wait in the real SELECT FOR UPDATE
      // before the first report can commit its change to the session row.
      await vi.waitFor(async () => {
        const { rows } = await pool.query<{ blocked: boolean }>(`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE application_name = $1 AND query LIKE '%FOR UPDATE%'
              AND cardinality(pg_blocking_pids(pid)) > 0
          ) AS blocked
        `, [applicationName]);
        expect(rows[0].blocked).toBe(true);
      }, { timeout: 2000 });
    } finally {
      releaseCommit();
      await Promise.allSettled(reports);
      state.db = db;
    }

    const responses = await Promise.all(reports);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(await responses[1].json()).toEqual(await responses[0].json());
    expect(updatedSession).toHaveBeenCalledTimes(1);
  }, 10000);
});
