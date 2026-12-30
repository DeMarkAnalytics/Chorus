// latestPlanLimitSamples steps through the index groups instead of reading every sample in the range. This compares
// it with the query it replaced, a DISTINCT ON over the range, and with the same answer worked out from the rows.
// Runs on PGlite always, and on PostgreSQL when RESEARCH_DATABASE_URL is set.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../generated/prisma/client";
import { startDatabase } from "../design-plugins/__tests__/design-database-kit";
import type { PlanLimitSampleRow } from "../plan-limit.service";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const startPostgres = async () => {
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  return { db, stop: () => db.$disconnect() };
};
const backends: [string, () => Promise<{ db: PrismaClient; stop: () => Promise<void> }>][] = [
  ["PGlite", startDatabase],
  ...(databaseUrl ? [["PostgreSQL", startPostgres] as [string, typeof startPostgres]] : []),
];

const MIN = 60 * 1000;
const H = 60 * MIN;
const D = 24 * H;
const WINDOWS = ["five_hour", "seven_day"] as const;

describe.each(backends)("latestPlanLimitSamples on %s", (_name, start) => {
  let db: PrismaClient;
  let stop: () => Promise<void>;
  let latest: typeof import("../plan-limit.service").latestPlanLimitSamples;
  let retention: number;

  const now = new Date();
  // IDs of this run only: the PostgreSQL database can hold rows of other tests.
  const company = randomUUID();
  const otherCompany = randomUUID();
  const id = Object.fromEntries(
    ["busy", "renamed", "single", "stale", "expired", "edge", "empty", "foreign", "shared"].map((name) => [name, randomUUID()]),
  );
  type Row = PlanLimitSampleRow & { companyUuid: string };
  const rows: Row[] = [];
  let serial = 0;
  /** One reading. Each gets its own time, because neither query defines the order of equal times. */
  const reading = (agent: string, credential: string, window: string, ageMs: number, companyUuid = company, exact = false) => {
    const kind = credential.split(":")[1];
    serial += 1;
    rows.push({
      companyUuid, agentUuid: id[agent], credentialKey: credential, credentialKind: kind, source: kind === "codex" ? "codex" : "claude_code",
      window, usedPercent: serial % 101, resetsAt: serial % 7 === 0 ? null : new Date(now.getTime() + serial * MIN),
      status: serial % 5 === 0 ? "rejected" : "allowed", observedAt: new Date(now.getTime() - ageMs - (exact ? 0 : serial)),
    });
  };

  /** The query before this change. */
  const before = (agentUuids: string[], since: Date, companyUuid = company) => db.$queryRaw<PlanLimitSampleRow[]>`
    SELECT DISTINCT ON ("agentUuid", "credentialKey", "window")
      "agentUuid", "credentialKey", "credentialKind", "source", "window",
      "usedPercent", "resetsAt", "status", "observedAt"
    FROM "AgentPlanLimitSample"
    WHERE "companyUuid" = ${companyUuid}
      AND "agentUuid" = ANY(${agentUuids}::text[])
      AND "observedAt" >= ${since}
    ORDER BY "agentUuid" DESC, "credentialKey" DESC, "window" DESC, "observedAt" DESC`;
  /** The same answer from the rows, without a database. In no order. */
  const expected = (agentUuids: string[], since: Date, companyUuid = company) => {
    const newest = new Map<string, Row>();
    for (const row of rows) {
      if (row.companyUuid !== companyUuid || !agentUuids.includes(row.agentUuid) || row.observedAt < since) continue;
      const key = [row.agentUuid, row.credentialKey, row.window].join("|");
      if (!newest.has(key) || newest.get(key)!.observedAt < row.observedAt) newest.set(key, row);
    }
    return [...newest.values()].map(({ companyUuid: _company, ...row }) => row);
  };
  const byGroup = (list: PlanLimitSampleRow[]) =>
    [...list].sort((a, b) => [a.agentUuid, a.credentialKey, a.window].join("|").localeCompare([b.agentUuid, b.credentialKey, b.window].join("|")));
  const groups = (list: PlanLimitSampleRow[], agent: string) =>
    list.filter((row) => row.agentUuid === id[agent]).map((row) => `${row.credentialKey} ${row.window}`).sort();

  const everyone = Object.values(id);
  const day = () => new Date(now.getTime() - D);
  const ranges: [string, () => Date | undefined][] = [
    ["the default 24 hours", () => undefined],
    ["the 14 days of the retention", () => new Date(now.getTime() - retention)],
  ];

  beforeAll(async () => {
    ({ db, stop } = await start());
    state.db = db;
    const service = await import("../plan-limit.service");
    latest = service.latestPlanLimitSamples;
    retention = service.PLAN_LIMIT_RETENTION_MS;

    // Three credentials and both windows, with readings from the last minutes back to 13 days.
    for (const credential of ["Busy:daemon", "Busy:seat", "Busy:codex"]) {
      for (const window of WINDOWS) {
        for (const age of [5 * MIN, 50 * MIN, 7 * H, 23 * H, 25 * H, 3 * D, 9 * D, 13 * D]) reading("busy", credential, window, age);
      }
    }
    // An agent that was renamed: its older credential has readings only from before the last day.
    for (const window of WINDOWS) {
      for (const age of [2 * D, 6 * D]) reading("renamed", "Before:daemon", window, age);
      for (const age of [10 * MIN, 4 * H, 5 * D]) reading("renamed", "After:daemon", window, age);
    }
    reading("single", "Single:daemon", "seven_day", 2 * H);
    // Only older than a day, and only older than the retention.
    for (const age of [30 * H, 12 * D]) reading("stale", "Stale:daemon", "seven_day", age);
    reading("stale", "Stale:daemon", "five_hour", 20 * MIN);
    for (const age of [15 * D, 20 * D]) reading("expired", "Expired:daemon", "five_hour", age);
    // Readings from the first moment of each range.
    reading("edge", "Edge:daemon", "five_hour", D, company, true);
    reading("edge", "Edge:daemon", "seven_day", retention, company, true);
    // Another company's agent.
    for (const window of WINDOWS) for (const age of [15 * MIN, 8 * D]) reading("foreign", "Foreign:daemon", window, age, otherCompany);
    // One agent ID with rows of both companies. The application does not write this. It shows that the company is
    // checked on every row: in the first group the other company has the newest reading, the second group is its alone.
    for (const age of [3 * H, 4 * D]) reading("shared", "Shared:daemon", "five_hour", age);
    reading("shared", "Shared:daemon", "five_hour", 10 * MIN, otherCompany);
    for (const age of [20 * MIN, 2 * D]) reading("shared", "Shared:daemon", "seven_day", age, otherCompany);

    await db.agentPlanLimitSample.createMany({ data: rows });
  }, 120_000);

  afterAll(async () => {
    await db.agentPlanLimitSample.deleteMany({ where: { companyUuid: { in: [company, otherCompany] } } });
    await stop();
  });

  describe.each(ranges)("for %s", (_range, since) => {
    const from = () => since() ?? day();
    const ask = (agentUuids: string[], companyUuid = company) => latest(companyUuid, agentUuids, now, since());

    it("gives the rows of the query before, in the same order", async () => {
      const found = await ask(everyone);
      expect(found).toEqual(await before(everyone, from()));
      expect(byGroup(found)).toEqual(byGroup(expected(everyone, from())));
      expect(found.length).toBeGreaterThan(8);
    });

    it("gives the same for one agent, for a part of the list, and for a list that names an agent twice", async () => {
      for (const list of [[id.busy], [id.single, id.renamed, id.empty], [id.stale, id.busy, id.stale, id.busy], [id.empty], [randomUUID()]]) {
        const found = await ask(list);
        expect(found).toEqual(await before(list, from()));
        expect(byGroup(found)).toEqual(byGroup(expected(list, from())));
      }
    });

    it("gives the other company only its own rows", async () => {
      const found = await ask(everyone, otherCompany);
      expect(found).toEqual(await before(everyone, from(), otherCompany));
      expect(byGroup(found)).toEqual(byGroup(expected(everyone, from(), otherCompany)));
      expect(groups(found, "foreign")).toEqual(["Foreign:daemon five_hour", "Foreign:daemon seven_day"]);
      expect(groups(found, "shared")).toEqual(["Shared:daemon five_hour", "Shared:daemon seven_day"]);
      expect(groups(found, "busy")).toEqual([]);
    });
  });

  it("leaves out a group whose readings are all older than the range, and gives it with the longer range", async () => {
    const lastDay = await latest(company, everyone, now);
    const twoWeeks = await latest(company, everyone, now, new Date(now.getTime() - retention));
    expect(groups(lastDay, "stale")).toEqual(["Stale:daemon five_hour"]);
    expect(groups(twoWeeks, "stale")).toEqual(["Stale:daemon five_hour", "Stale:daemon seven_day"]);
    expect(groups(lastDay, "renamed")).toEqual(["After:daemon five_hour", "After:daemon seven_day"]);
    // A range begins with its first moment.
    expect(groups(lastDay, "edge")).toEqual(["Edge:daemon five_hour"]);
    expect(groups(twoWeeks, "edge")).toEqual(["Edge:daemon five_hour", "Edge:daemon seven_day"]);
    expect(groups(twoWeeks, "renamed")).toEqual(["After:daemon five_hour", "After:daemon seven_day", "Before:daemon five_hour", "Before:daemon seven_day"]);
    for (const list of [lastDay, twoWeeks]) {
      expect(groups(list, "busy")).toHaveLength(6);
      expect(groups(list, "edge")).toContain("Edge:daemon five_hour");
      expect(groups(list, "expired")).toEqual([]);
      expect(groups(list, "empty")).toEqual([]);
      expect(groups(list, "foreign")).toEqual([]);
    }
  });

  it("takes the newest reading of each group, and of the asked company where an agent ID has rows of two", async () => {
    const twoWeeks = await latest(company, everyone, now, new Date(now.getTime() - retention));
    const age = (agent: string, credential: string, window: string) => {
      const row = twoWeeks.find((entry) => entry.agentUuid === id[agent] && entry.credentialKey === credential && entry.window === window);
      return row ? Math.round((now.getTime() - row.observedAt.getTime()) / MIN) : null;
    };
    expect(age("busy", "Busy:codex", "seven_day")).toBe(5);
    expect(age("renamed", "Before:daemon", "five_hour")).toBe(2 * 24 * 60);
    expect(age("stale", "Stale:daemon", "seven_day")).toBe(30 * 60);
    // The other company's reading of ten minutes ago is newer, and is not this company's.
    expect(age("shared", "Shared:daemon", "five_hour")).toBe(3 * 60);
    expect(age("shared", "Shared:daemon", "seven_day")).toBeNull();
  });
});
