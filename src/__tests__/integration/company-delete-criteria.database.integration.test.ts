// Deleting a company while one of its tasks' criteria is being marked ends without a deadlock.
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

import { countLockWaits, createWorld, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import { deleteCompany } from "@/services/company.service";
import { markAcceptanceCriteria } from "@/services/task.service";

const url = process.env.RESEARCH_DATABASE_URL;
// Per process, so lock waits of a parallel run are not counted.
const APP = `company-delete-criteria-${process.pid}`;

// Needs separate real connections, which the in-memory database cannot give.
describe.skipIf(!url)("deleting a company during a criteria change", () => {
  let pool: pg.Pool;
  let db: PrismaClient;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: url, max: 5, application_name: APP });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
  });
  afterAll(async () => {
    await db.$disconnect();
    await pool.end();
  });

  const settled = <T>(promise: Promise<T>) => promise.then((value) => ({ value }), (error: unknown) => ({ error }));
  const waiting = (count: number) => vi.waitFor(async () => expect(await countLockWaits(db, APP)).toBe(count), { timeout: 3_000 });

  const mark = (world: World, task: string, criterion: string) => markAcceptanceCriteria(
    world.companyUuid, task, [{ uuid: criterion, status: "passed" }], { type: "user", actorUuid: world.person.actorUuid },
  );

  // With the deletion first, it used to delete the criterion and then wait for the task, which the mark held while it waited for the criterion.
  it.each(["the deletion", "the mark"])("ends without a deadlock when %s starts first", async (first) => {
    const world = await createWorld(db);
    const { id } = await db.company.findUniqueOrThrow({ where: { uuid: world.companyUuid }, select: { id: true } });
    const task = await db.task.create({
      data: {
        companyUuid: world.companyUuid, projectUuid: world.projectUuid, title: "Task", status: "to_verify", createdByUuid: world.person.actorUuid,
        acceptanceCriteriaItems: { create: { description: "works" } },
      },
      include: { acceptanceCriteriaItems: true },
    });
    const criterion = task.acceptanceCriteriaItems[0].uuid;
    const calls: (() => Promise<unknown>)[] = [() => deleteCompany(id), () => mark(world, task.uuid, criterion)];
    if (first === "the mark") calls.reverse();

    // A third connection holds the criterion until both calls wait: the first for the criterion, the second for it or for the project.
    const gate = new pg.Client({ connectionString: url });
    await gate.connect();
    try {
      await gate.query("BEGIN");
      await gate.query(`SELECT 1 FROM "AcceptanceCriterion" WHERE "uuid" = $1 FOR UPDATE`, [criterion]);
      const started = settled(calls[0]());
      await waiting(1);
      const waited = settled(calls[1]());
      await waiting(2);
      await gate.query("COMMIT");

      const results = await Promise.all([started, waited]);
      const [deleted, marked] = first === "the mark" ? results.reverse() : results;
      expect(deleted).not.toHaveProperty("error");
      // A mark that waited for the deletion finds no task. One that ran first is saved; only its read-back can miss the task.
      if (first === "the deletion" || "error" in marked) expect(marked).toMatchObject({ error: { message: "Task not found" } });
      expect(await db.company.findUnique({ where: { id } })).toBeNull();
      expect(await db.task.count({ where: { companyUuid: world.companyUuid } })).toBe(0);
    } finally {
      await gate.query("ROLLBACK").catch(() => {});
      await gate.end();
      // Only when the test failed is there anything left to delete.
      await deleteCompany(id).catch(() => {});
    }
  }, 20_000);
});
