/**
 * Run against a migrated PostgreSQL database (any local, disposable one):
 * PROJECT_GROUP_POSITION_DATABASE_URL=postgres://user:pass@host:port/db \
 *   pnpm exec vitest run src/__tests__/integration/project-group-position.database.integration.test.ts
 *
 * Prisma and the group services are real; the case owns a unique company and removes it.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
// Relative import intentionally bypasses Vitest's generated-client mock alias.
import { PrismaClient } from "../../generated/prisma/client";
import type { AuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

const url = process.env.PROJECT_GROUP_POSITION_DATABASE_URL;

describe.skipIf(!url)("project group position — real PostgreSQL", () => {
  let pool: pg.Pool;
  let db: PrismaClient;
  let groups: typeof import("@/services/project-group.service");
  let companyUuid: string;
  let userUuid: string;
  let actor: AuthContext;
  const names = async () => (await groups.listProjectGroups(companyUuid, actor)).groups.map((g) => g.name);
  const addGroup = (name: string, createdAt: string, visibility = "public") =>
    db.projectGroup.create({ data: { companyUuid, name, visibility, createdAt: new Date(createdAt) } });

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url, max: 4 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
    groups = await import("@/services/project-group.service");
  }, 30_000);
  afterAll(async () => { await db.$disconnect(); await pool.end(); });
  beforeEach(async () => {
    companyUuid = randomUUID(); userUuid = randomUUID();
    await db.company.create({ data: { uuid: companyUuid, name: "group-position" } });
    await db.user.create({ data: { uuid: userUuid, companyUuid, oidcSub: randomUUID(), name: "u" } });
    actor = { type: "user", actorUuid: userUuid, companyUuid };
  });
  afterEach(async () => {
    await db.comment.deleteMany({ where: { companyUuid } });
    await db.projectGroup.deleteMany({ where: { companyUuid } });
    await db.user.deleteMany({ where: { companyUuid } });
    await db.company.delete({ where: { uuid: companyUuid } });
  });

  it("lists unpositioned groups by creation order, positioned ones first, new ones last", async () => {
    await addGroup("c", "2025-03-01"); await addGroup("a", "2025-01-01"); await addGroup("b", "2025-02-01");
    expect(await names()).toEqual(["a", "b", "c"]);
    const c = await db.projectGroup.findFirstOrThrow({ where: { companyUuid, name: "c" } });
    await groups.moveProjectGroupPosition(actor, c.uuid, null);
    await addGroup("fresh", "2025-04-01");
    expect(await names()).toEqual(["c", "a", "b", "fresh"]);
  });

  it("renumbers densely, keeping other groups in place; a null anchor goes first", async () => {
    await addGroup("h", "2025-01-01", "private");
    await addGroup("a", "2025-02-01"); await addGroup("b", "2025-03-01");
    const at = (name: string) => db.projectGroup.findFirstOrThrow({ where: { companyUuid, name } });
    await groups.moveProjectGroupPosition(actor, (await at("b")).uuid, null);
    const order = (await db.projectGroup.findMany({ where: { companyUuid }, orderBy: groups.GROUP_LIST_ORDER })).map((g) => [g.name, g.sortOrder]);
    expect(order).toEqual([["b", 0], ["h", 1], ["a", 2]]);
    const before = await at("a");
    await groups.moveProjectGroupPosition(actor, (await at("b")).uuid, before.uuid);
    expect((await db.projectGroup.findMany({ where: { companyUuid }, orderBy: groups.GROUP_LIST_ORDER })).map((g) => g.name)).toEqual(["h", "a", "b"]);
    expect((await at("a")).updatedAt).toEqual(before.updatedAt);
  });

  it("serializes concurrent moves into distinct positions", async () => {
    for (const [i, n] of ["a", "b", "c", "d"].entries()) await addGroup(n, `2025-01-0${i + 1}`);
    const uuid = async (name: string) => (await db.projectGroup.findFirstOrThrow({ where: { companyUuid, name } })).uuid;
    await Promise.all([
      groups.moveProjectGroupPosition(actor, await uuid("d"), null),
      groups.moveProjectGroupPosition(actor, await uuid("c"), await uuid("a")),
      groups.moveProjectGroupPosition(actor, await uuid("b"), null),
    ]);
    const rows = await db.projectGroup.findMany({ where: { companyUuid }, orderBy: groups.GROUP_LIST_ORDER });
    expect(rows.map((r) => r.sortOrder)).toEqual([0, 1, 2, 3]);
  });
});
