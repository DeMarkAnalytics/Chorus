import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

import { closeProposal, deleteProposal } from "@/services/proposal.service";
import { createTaskInTx } from "@/services/task.service";
import { createWorld } from "./design-database-kit";

const url = process.env.RESEARCH_DATABASE_URL;

// Needs two real connections, which the in-memory database cannot give.
describe.skipIf(!url)("creating a design task while its proposal closes", () => {
  let pool: pg.Pool;
  let db: PrismaClient;
  const companies: string[] = [];

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: url, max: 4 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
  });
  afterAll(async () => {
    const where = { companyUuid: { in: companies } };
    for (const table of ["activity", "task", "proposal", "projectMember", "project", "designPluginConfig", "user"] as const) {
      await (db[table] as typeof db.task).deleteMany({ where });
    }
    await db.company.deleteMany({ where: { uuid: { in: companies } } });
    await db?.$disconnect();
    await pool?.end();
  });

  it.each(["close", "delete"])("closes the task when the %s starts before the task is committed", async (action) => {
    const w = await createWorld(db);
    companies.push(w.companyUuid);
    const proposalUuid = await w.newProposal([]);
    let ending: Promise<unknown> | undefined;
    let ended = false;
    const uuid = await db.$transaction(async (tx) => {
      const { task } = await createTaskInTx(tx as never, {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid, title: "Design", isDesign: true, createdByUuid: w.person.actorUuid,
      });
      ending = (action === "close" ? closeProposal(proposalUuid, w.person.actorUuid, "no") : deleteProposal(proposalUuid, w.companyUuid)).then(() => { ended = true; });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(ended).toBe(false);
      return task.uuid;
    });
    await ending;
    expect(await db.task.findUniqueOrThrow({ where: { uuid } })).toMatchObject({ status: "closed", completedAt: expect.any(Date), proposalUuid: action === "close" ? proposalUuid : null });
  });
});
