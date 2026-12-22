import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/event-bus", () => ({ eventBus: { emitChange: vi.fn() } }));

const connectionString = process.env.RESEARCH_DATABASE_URL;

it.skipIf(!connectionString)("revocation only timestamps newly finished proposal tasks", async () => {
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  state.db = db;
  const { revokeProposal } = await import("../proposal.service");
  const { uuid: companyUuid } = await db.company.create({ data: { name: "Task completion" } });
  const createdByUuid = randomUUID();
  const projectUuid = randomUUID();
  try {
    await db.project.create({ data: { uuid: projectUuid, companyUuid, name: "Done window" } });
    const { uuid: proposalUuid } = await db.proposal.create({ data: {
      companyUuid, projectUuid, title: "Revoke", status: "approved", inputType: "idea", inputUuids: [], createdByUuid,
    } });
    const old = new Date("2020-01-01T00:00:00Z");
    const task = { companyUuid, projectUuid, proposalUuid, createdByUuid };
    await db.task.createMany({ data: [
      { ...task, title: "active", status: "in_progress" },
      { ...task, title: "closed", status: "closed", completedAt: old },
      { ...task, title: "done", status: "done", completedAt: old },
      { ...task, title: "unrelated", status: "open", proposalUuid: null },
    ] });

    const before = Date.now();
    await revokeProposal(proposalUuid, companyUuid, createdByUuid);
    const tasks = await db.task.findMany({
      where: { companyUuid }, orderBy: { title: "asc" }, select: { title: true, status: true, completedAt: true },
    });
    expect(tasks).toEqual([
      { title: "active", status: "closed", completedAt: expect.any(Date) },
      { title: "closed", status: "closed", completedAt: old },
      { title: "done", status: "closed", completedAt: old },
      { title: "unrelated", status: "open", completedAt: null },
    ]);
    expect(tasks[0].completedAt?.getTime()).toBeGreaterThanOrEqual(before);
  } finally {
    await db.project.deleteMany({ where: { companyUuid } });
    await db.company.delete({ where: { uuid: companyUuid } });
    await db.$disconnect();
  }
}, 30_000);
