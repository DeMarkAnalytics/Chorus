/**
 * Run against a migrated PostgreSQL database (any local, disposable one):
 * PROJECT_GROUP_DATABASE_URL=postgres://user:pass@host:port/db \
 *   pnpm exec vitest run src/__tests__/integration/project-position.database.integration.test.ts
 *
 * Prisma and the group services are real; each case owns a unique company and removes it.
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

const url = process.env.PROJECT_GROUP_DATABASE_URL;

describe.skipIf(!url)("project position — real PostgreSQL", () => {
  let pool: pg.Pool;
  let db: PrismaClient;
  let svc: typeof import("@/services/project-group.service");
  let mutation: typeof import("@/services/project-group-mutation.service");
  let companyUuid: string;
  let userUuid: string;
  let otherUuid: string;
  let actor: AuthContext;
  let groupUuid: string;
  const base = Date.parse("2026-01-01T00:00:00Z");
  // updatedAt falls with creation order, so an all-NULL list is in creation order.
  let created = 0;
  const addProject = async (name: string, group: string | null, hidden = false) => {
    const row = await db.project.create({ data: {
      companyUuid, name, groupUuid: group, visibility: hidden ? "private" : "public", updatedAt: new Date(base - created++ * 1000),
    } });
    if (hidden) await db.projectMember.create({ data: { companyUuid, projectUuid: row.uuid, userUuid: otherUuid, role: "admin" } });
    return row.uuid;
  };
  const names = async (group: string | null) => (await db.project.findMany({ where: { companyUuid, groupUuid: group }, orderBy: svc.PROJECT_IN_GROUP_ORDER })).map((p) => p.name);
  const sortOrders = async (group: string | null) => (await db.project.findMany({ where: { companyUuid, groupUuid: group }, orderBy: svc.PROJECT_IN_GROUP_ORDER })).map((p) => p.sortOrder);
  const uuidOf = async (name: string) => (await db.project.findFirstOrThrow({ where: { companyUuid, name } })).uuid;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url, max: 8 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
    svc = await import("@/services/project-group.service");
    mutation = await import("@/services/project-group-mutation.service");
  }, 30_000);
  afterAll(async () => { await db.$disconnect(); await pool.end(); });
  beforeEach(async () => {
    created = 0;
    companyUuid = randomUUID(); userUuid = randomUUID(); otherUuid = randomUUID();
    await db.company.create({ data: { uuid: companyUuid, name: "project-position" } });
    await db.user.create({ data: { uuid: userUuid, companyUuid, oidcSub: randomUUID(), name: "u", createdAt: new Date("2025-01-01") } });
    await db.user.create({ data: { uuid: otherUuid, companyUuid, oidcSub: randomUUID(), name: "o", createdAt: new Date("2025-01-02") } });
    actor = { type: "user", actorUuid: userUuid, companyUuid };
    groupUuid = (await db.projectGroup.create({ data: { companyUuid, name: "g", visibility: "public" } })).uuid;
  });
  afterEach(async () => {
    await db.activity.deleteMany({ where: { companyUuid } });
    await db.comment.deleteMany({ where: { companyUuid } });
    await db.projectMember.deleteMany({ where: { companyUuid } });
    await db.project.deleteMany({ where: { companyUuid } });
    await db.projectGroup.deleteMany({ where: { companyUuid } });
    await db.user.deleteMany({ where: { companyUuid } });
    await db.company.delete({ where: { uuid: companyUuid } });
  });

  it("lists never-positioned projects in the old updatedAt-desc order, positioned ones after them", async () => {
    for (const n of ["a", "b", "c"]) await addProject(n, groupUuid);
    expect((await svc.getProjectGroup(companyUuid, groupUuid, actor))!.projects.map((p) => p.name)).toEqual(["a", "b", "c"]);
    expect((await svc.getGroupDashboard(companyUuid, groupUuid, actor))!.projects.map((p) => p.name)).toEqual(["a", "b", "c"]);
    await svc.moveProjectPosition(actor, await uuidOf("a"), await uuidOf("c"));
    await addProject("fresh", groupUuid);
    expect(await names(groupUuid)).toEqual(["fresh", "b", "c", "a"]);
  });

  const scopes: [string, () => string | null][] = [["a group", () => groupUuid], ["Ungrouped", () => null]];
  describe.each(scopes)("in %s", (_label, scope) => {
    it("renumbers densely, keeps hidden projects in place, and a null anchor goes first", async () => {
      await addProject("h", scope(), true);
      await addProject("a", scope()); await addProject("b", scope());
      await svc.moveProjectPosition(actor, await uuidOf("b"), null);
      expect(await names(scope())).toEqual(["b", "h", "a"]);
      expect(await sortOrders(scope())).toEqual([0, 1, 2]);
      const before = await db.project.findFirstOrThrow({ where: { companyUuid, name: "a" } });
      await svc.moveProjectPosition(actor, await uuidOf("b"), before.uuid);
      expect(await names(scope())).toEqual(["h", "a", "b"]);
      expect((await db.project.findFirstOrThrow({ where: { companyUuid, name: "a" } })).updatedAt).toEqual(before.updatedAt);
    });

    it("serializes concurrent moves into unique, dense positions", async () => {
      for (const n of ["a", "b", "c", "d", "e"]) await addProject(n, scope());
      await addProject("h", scope(), true);
      const id = Object.fromEntries(await Promise.all(["a", "b", "c", "d", "e"].map(async (n) => [n, await uuidOf(n)])));
      await Promise.all([
        svc.moveProjectPosition(actor, id.d, null),
        svc.moveProjectPosition(actor, id.c, id.a),
        svc.moveProjectPosition(actor, id.b, null),
        svc.moveProjectPosition(actor, id.e, id.a),
      ]);
      expect(await sortOrders(scope())).toEqual([0, 1, 2, 3, 4, 5]);
      expect((await names(scope())).slice().sort()).toEqual(["a", "b", "c", "d", "e", "h"]);
    });

    it("serializes a cross-group move that lands here with moves inside it", async () => {
      for (const n of ["a", "b", "c"]) await addProject(n, scope());
      const elsewhere = scope() === null ? groupUuid : null;
      for (const n of ["x", "y"]) await addProject(n, elsewhere);
      const id = Object.fromEntries(await Promise.all(["a", "b", "c", "x", "y"].map(async (n) => [n, await uuidOf(n)])));
      const target = scope();
      await Promise.all([
        svc.moveProjectToGroup(companyUuid, id.x, target, actor, undefined, id.a),
        svc.moveProjectToGroup(companyUuid, id.y, target, actor, undefined, null),
        svc.moveProjectPosition(actor, id.c, null),
        svc.moveProjectPosition(actor, id.b, id.a),
      ]);
      expect(await sortOrders(target)).toEqual([0, 1, 2, 3, 4]);
      expect((await names(target)).slice().sort()).toEqual(["a", "b", "c", "x", "y"]);
    });
  });

  it("writes the project_reordered Activity and group audit entry", async () => {
    await addProject("a", groupUuid); await addProject("b", groupUuid);
    const b = await uuidOf("b");
    await svc.moveProjectPosition(actor, b, null);
    expect(await db.activity.findMany({ where: { companyUuid, action: "project_reordered" } })).toEqual([expect.objectContaining({ projectUuid: b, targetUuid: b })]);
    expect(await db.comment.count({ where: { companyUuid, targetType: "project_group", targetUuid: groupUuid } })).toBe(1);
  });

  it("classifies and retries a real Postgres deadlock", async () => {
    const [x, y] = [await addProject("x", null), await addProject("y", null)];
    const lock = (tx: any, uuid: string) => tx.$queryRaw`SELECT uuid FROM "Project" WHERE uuid = ${uuid} FOR UPDATE`;
    const crossed = async (first: string, second: string, caught: unknown[]) => mutation.retryOnDeadlock(() => db.$transaction(async (tx) => {
      await lock(tx, first);
      await new Promise((r) => setTimeout(r, 300));
      await lock(tx, second);
    }, { timeout: 20_000 }).catch((e) => { caught.push(e); throw e; }));
    const caught: unknown[] = [];
    await Promise.all([crossed(x, y, caught), crossed(y, x, caught)]);
    // One side was chosen as the deadlock victim, then succeeded on its retry.
    expect(caught).toHaveLength(1);
    expect(mutation.isDeadlock(caught[0])).toBe(true);
    expect(mutation.isDeadlock(new Error("unique violation"))).toBe(false);
  }, 30_000);
});
