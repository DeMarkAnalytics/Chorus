import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { updateTaskStatusAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { moveTaskToColumnAction } from "@/app/(dashboard)/projects/[uuid]/tasks/actions";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { approveProposal, closeProposal, deleteProposal, revokeProposal } from "@/services/proposal.service";
import { createTaskInTx } from "@/services/task.service";
import { createWorld, mcpTools, type World } from "./design-database-kit";

const url = process.env.RESEARCH_DATABASE_URL;
// Per process, so lock waits of a parallel run are not counted.
const APP = `design-task-race-${process.pid}`;

// Needs two real connections, which the in-memory database cannot give.
describe.skipIf(!url)("a design task while its proposal closes", () => {
  let pool: pg.Pool;
  let db: PrismaClient;
  const companies: string[] = [];

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: url, max: 5, application_name: APP });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
  });
  afterAll(async () => {
    const where = { companyUuid: { in: companies } };
    for (const table of ["activity", "task", "proposal", "projectMember", "project", "designPluginConfig", "agent", "user"] as const) {
      await (db[table] as typeof db.task).deleteMany({ where });
    }
    await db.company.deleteMany({ where: { uuid: { in: companies } } });
    await db?.$disconnect();
    await pool?.end();
  });

  afterEach(() => { state.db = db; });

  const waitingOnLock = async () =>
    (await db.$queryRaw<unknown[]>`SELECT pid FROM pg_stat_activity WHERE application_name = ${APP} AND wait_event_type = 'Lock'`).length;

  const endProposal = (action: string, w: World, proposalUuid: string): Promise<unknown> => {
    if (action === "close") return closeProposal(proposalUuid, w.person.actorUuid, "no");
    if (action === "delete") return deleteProposal(proposalUuid, w.companyUuid);
    return revokeProposal(proposalUuid, w.companyUuid, w.person.actorUuid);
  };

  /** An agent's design task in progress, with the calls that submit it and end its proposal. */
  const startedDesignTask = async (action: string) => {
    const w = await createWorld(db);
    companies.push(w.companyUuid);
    const proposalUuid = await w.newProposal([], { status: action === "revoke" ? "approved" : "pending" });
    const designer = await w.newAgent("Designer", ["designer_agent"]);
    const { uuid } = await db.task.create({ data: {
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid, title: "Design", isDesign: true, status: "in_progress",
      assigneeType: "agent", assigneeUuid: designer.actorUuid, createdByUuid: w.person.actorUuid,
    } });
    state.auth = { ...w.person };
    return {
      w, uuid,
      panel: (to = "to_verify") => updateTaskStatusAction(uuid, to),
      board: (to = "to_verify") => moveTaskToColumnAction(uuid, to, w.projectUuid),
      submit: () => mcpTools((server) => registerDeveloperTools(server, designer)).call("chorus_submit_for_verify", { taskUuid: uuid }),
      end: () => endProposal(action, w, proposalUuid),
      stored: () => db.task.findUniqueOrThrow({ where: { uuid }, select: { status: true, proposalUuid: true, completedAt: true } }),
      closed: { status: "closed", proposalUuid: action === "delete" ? null : proposalUuid, completedAt: expect.any(Date) },
    };
  };

  it.each([
    ["close", "submit"], ["delete", "submit"], ["revoke", "submit"],
    // A task closed on its own can be reopened, which the close must also wait for.
    ["close", "reopen"], ["delete", "reopen"],
  ])("stays closed when the %s starts after a %s has checked the status", async (action, from) => {
    const { uuid, board, submit, end, stored, closed } = await startedDesignTask(action);
    if (from === "reopen") await db.task.update({ where: { uuid }, data: { status: "closed", completedAt: new Date() } });
    const checked = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    // updateTask writes this activity between its status check and its status write.
    state.db = db.$extends({ query: { activity: { create: async ({ args, query }) => {
      checked.resolve();
      await resume.promise;
      return query(args);
    } } } });
    const submitting = from === "reopen" ? board() : submit();
    await checked.promise;
    let ended = false;
    const ending = end().then(() => { ended = true; });
    await vi.waitFor(async () => expect(ended || await waitingOnLock() === 1).toBe(true), { timeout: 2_000 });
    resume.resolve();
    await Promise.all([submitting, ending]);
    expect(await stored()).toEqual(closed);
  });

  it.each([
    ["submit", "close"], ["submit", "delete"], ["submit", "revoke"],
    ["panel", "close"], ["panel", "delete"], ["board", "close"], ["board", "delete"],
  ] as const)("refuses a %s call that waited for the %s", async (from, action) => {
    const { w, uuid, end, stored, closed, ...callers } = await startedDesignTask(action);
    let ending: Promise<unknown> | undefined;
    let submitting: Promise<unknown> | undefined;
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "uuid" FROM "Task" WHERE "uuid" = ${uuid} FOR UPDATE`;
      ending = end();
      await vi.waitFor(async () => expect(await waitingOnLock()).toBe(1), { timeout: 2_000 });
      submitting = callers[from]().catch((error: unknown) => error);
      await vi.waitFor(async () => expect(await waitingOnLock()).toBe(2), { timeout: 2_000 });
    }, { timeout: 15_000 });
    await ending;
    expect(await submitting).toMatchObject(from === "submit" ? { code: "CONFLICT" } : { success: false });
    expect(await stored()).toEqual(closed);
    expect(await db.activity.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
  });

  it.each([
    ["panel", "close", "to_verify"], ["panel", "delete", "to_verify"], ["board", "close", "to_verify"], ["board", "delete", "to_verify"],
    ["panel", "close", "in_progress"], ["board", "delete", "in_progress"], ["board", "close", "todo"],
  ] as const)("refuses a %s call from a page that missed the %s (to %s)", async (from, action, to) => {
    const { end, stored, closed, ...callers } = await startedDesignTask(action);
    await end();
    expect(await callers[from](to)).toMatchObject({ success: false });
    expect(await stored()).toEqual(closed);
  });

  it.each(["close", "delete"])("keeps a done design task done after the %s", async (action) => {
    const { uuid, end, board, stored } = await startedDesignTask(action);
    await db.task.update({ where: { uuid }, data: { status: "done", completedAt: new Date() } });
    await end();
    for (const column of ["todo", "in_progress", "to_verify"]) expect(await board(column)).toMatchObject({ success: false });
    expect((await stored()).status).toBe("done");
  });

  it("refuses an approval that waited for the close", async () => {
    const w = await createWorld(db);
    companies.push(w.companyUuid);
    const proposalUuid = await w.newProposal([], { status: "pending" });
    let approving: Promise<unknown> | undefined;
    await db.$transaction(async (tx) => {
      await tx.proposal.update({ where: { uuid: proposalUuid }, data: { status: "closed" } });
      approving = approveProposal(proposalUuid, w.companyUuid, w.person.actorUuid).catch((error: unknown) => error);
      await vi.waitFor(async () => expect(await waitingOnLock()).toBe(1), { timeout: 2_000 });
    }, { timeout: 15_000 });
    expect(await approving).toMatchObject({ code: "CONFLICT", status: 409 });
    expect((await db.proposal.findUniqueOrThrow({ where: { uuid: proposalUuid } })).status).toBe("closed");
    expect(await db.task.count({ where: { proposalUuid } })).toBe(0);
  });

  it.each([["ordinary", { isDesign: false }], ["design", { status: "pending" }]])("still lets a person reopen a closed %s task", async (kind, change) => {
    const { uuid, end, board, stored } = await startedDesignTask("close");
    await end();
    const { proposalUuid } = await stored();
    // A design task that was closed on its own keeps an open proposal.
    if (kind === "design") await db.proposal.update({ where: { uuid: proposalUuid! }, data: change });
    else await db.task.update({ where: { uuid }, data: change });
    expect(await board()).toEqual({ success: true });
    expect((await stored()).status).toBe("to_verify");
  });

  it.each(["close", "delete"])("closes a new task when the %s starts before the task is committed", async (action) => {
    const w = await createWorld(db);
    companies.push(w.companyUuid);
    const proposalUuid = await w.newProposal([]);
    let ending: Promise<unknown> | undefined;
    let ended = false;
    const uuid = await db.$transaction(async (tx) => {
      const { task } = await createTaskInTx(tx as never, {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid, title: "Design", isDesign: true, createdByUuid: w.person.actorUuid,
      });
      ending = endProposal(action, w, proposalUuid).then(() => { ended = true; });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(ended).toBe(false);
      return task.uuid;
    });
    await ending;
    expect(await db.task.findUniqueOrThrow({ where: { uuid } })).toMatchObject({ status: "closed", completedAt: expect.any(Date), proposalUuid: action === "close" ? proposalUuid : null });
  });
});
