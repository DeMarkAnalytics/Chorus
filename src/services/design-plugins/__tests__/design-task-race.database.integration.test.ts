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
import { approveProposal, closeProposal, deleteProposal, rejectProposal, revokeProposal } from "@/services/proposal.service";
import { moveIdea } from "@/services/idea.service";
import { createDocument } from "@/services/document.service";
import { createTaskBatch, createTask, createTaskInTx } from "@/services/task.service";
import { countLockWaits, createWorld, lockOf, mcpTools, overlapCalls, overlapOnLock, type World } from "./design-database-kit";

const url = process.env.RESEARCH_DATABASE_URL;
// Per process, so lock waits of a parallel run are not counted.
const APP = `design-task-race-${process.pid}`;

// Needs two real connections, which the in-memory database cannot give.
describe.skipIf(!url)("concurrent proposal changes", () => {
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
    for (const table of ["activity", "designLink", "task", "document", "proposal", "idea", "projectMember", "project", "designPluginConfig", "agent", "user"] as const) {
      await (db[table] as typeof db.task).deleteMany({ where });
    }
    await db.company.deleteMany({ where: { uuid: { in: companies } } });
    await db?.$disconnect();
    await pool?.end();
  });

  afterEach(() => { state.db = db; });

  const waitingOnLock = () => countLockWaits(db, APP);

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

  it("refuses a revoke that comes before the approval has committed, and leaves no approved picture after one that follows it", async () => {
    const w = await createWorld(db);
    companies.push(w.companyUuid);
    const proposalUuid = await w.newProposal([], { status: "pending" });
    const linkUuid = await w.newLink("frame", { proposalUuid });
    // The picture of the saved version that the design tool has now, so the approval draws nothing.
    await db.designSnapshot.create({ data: { linkUuid, trigger: "manual", sourceRevision: "fake-v1", code: "A", createdByUuid: w.person.actorUuid } });
    const stored = () => db.designSnapshot.findMany({ where: { linkUuid }, orderBy: { createdAt: "asc" }, select: { trigger: true, pinned: true, code: true } });
    const revoke = () => revokeProposal(proposalUuid, w.companyUuid, w.person.actorUuid);

    // The approval pins its pictures in its own transaction. Nothing of it is left to run after the commit.
    const [approval, early] = await overlapCalls(db, APP, (client) => { state.db = client; },
      () => approveProposal(proposalUuid, w.companyUuid, w.person.actorUuid), { after: lockOf("DesignLink") }, revoke);
    expect(approval).toHaveProperty("value.status", "approved");
    expect(early).toHaveProperty("error");
    expect(await stored()).toEqual([{ trigger: "manual", pinned: false, code: "A" }, { trigger: "proposal_approve", pinned: true, code: "A" }]);

    expect(await revoke()).toHaveProperty("proposalUuid", proposalUuid);
    expect(await stored()).toEqual([{ trigger: "manual", pinned: false, code: "A" }, { trigger: "proposal_approve", pinned: false, code: "A" }]);
  });

  const whileWaiting = <T, U>(paused: Promise<void>, resume: () => void, first: Promise<T>, startSecond: () => Promise<U>) =>
    overlapOnLock(waitingOnLock, paused, resume, first, startSecond);

  const pendingIdeaProposal = async () => {
    const w = await createWorld(db);
    companies.push(w.companyUuid);
    const ideaUuid = await w.newIdea({ includesUi: false });
    const proposalUuid = await w.newProposal([ideaUuid], { status: "pending" });
    const targetProjectUuid = await w.newProject("target");
    return {
      w, ideaUuid, proposalUuid, targetProjectUuid,
      approve: () => approveProposal(proposalUuid, w.companyUuid, w.person.actorUuid, null, "user", w.person),
      move: () => moveIdea(w.companyUuid, ideaUuid, targetProjectUuid, w.person.actorUuid),
    };
  };

  it.each([["close", closeProposal], ["reject", rejectProposal]] as const)("refuses a %s after approval commits", async (_action, end) => {
    const { w, proposalUuid, approve } = await pendingIdeaProposal();
    const materialized = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    state.db = db.$extends({ query: { task: { createManyAndReturn: async ({ args, query }) => {
      const rows = await query(args);
      materialized.resolve();
      await resume.promise;
      return rows;
    } } } });
    const [approval, ending] = await whileWaiting(materialized.promise, resume.resolve, approve(),
      () => end(proposalUuid, w.outsider.actorUuid, "stale review"));
    expect(approval).toHaveProperty("value.status", "approved");
    expect(ending).toMatchObject({ error: { code: "CONFLICT", status: 409 } });
    expect(await db.proposal.findUniqueOrThrow({ where: { uuid: proposalUuid } })).toMatchObject({
      status: "approved", reviewedByUuid: w.person.actorUuid, reviewNote: null,
    });
  });

  it("moves tasks materialized while the move waits for approval", async () => {
    const { proposalUuid, targetProjectUuid, approve, move } = await pendingIdeaProposal();
    const materialized = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    state.db = db.$extends({ query: { task: { createManyAndReturn: async ({ args, query }) => {
      const rows = await query(args);
      materialized.resolve();
      await resume.promise;
      return rows;
    } } } });
    const [approval, moved] = await whileWaiting(materialized.promise, resume.resolve, approve(), move);
    expect(approval).toHaveProperty("value.status", "approved");
    expect(moved).toMatchObject({ value: { moved: { proposals: 1, documents: 1, tasks: 1 } } });
    expect(await db.document.findMany({ where: { proposalUuid } })).toMatchObject([{ projectUuid: targetProjectUuid }]);
    expect(await db.task.findMany({ where: { proposalUuid } })).toMatchObject([{ projectUuid: targetProjectUuid }]);
  });

  it("materializes into the destination when approval waits for the move", async () => {
    const { proposalUuid, targetProjectUuid, approve, move } = await pendingIdeaProposal();
    const movedProposal = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    state.db = db.$extends({ query: { proposal: { updateMany: async ({ args, query }) => {
      const result = await query(args);
      movedProposal.resolve();
      await resume.promise;
      return result;
    } } } });
    const [moved, approval] = await whileWaiting(movedProposal.promise, resume.resolve, move(), approve);
    expect(moved).toMatchObject({ value: { moved: { proposals: 1, documents: 0, tasks: 0 } } });
    expect(approval).toHaveProperty("value.status", "approved");
    expect(await db.document.findMany({ where: { proposalUuid } })).toMatchObject([{ projectUuid: targetProjectUuid }]);
    expect(await db.task.findMany({ where: { proposalUuid } })).toMatchObject([{ projectUuid: targetProjectUuid }]);
  });

  it("refuses a second move that started from the same source project", async () => {
    const { w, ideaUuid, proposalUuid, targetProjectUuid, approve, move } = await pendingIdeaProposal();
    await approve();
    const otherTarget = await w.newProject("other target");
    const movedProposal = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    state.db = db.$extends({ query: { proposal: { updateMany: async ({ args, query }) => {
      const result = await query(args);
      movedProposal.resolve();
      await resume.promise;
      return result;
    } } } });
    const [moved, staleMove] = await whileWaiting(movedProposal.promise, resume.resolve, move(),
      () => moveIdea(w.companyUuid, ideaUuid, otherTarget, w.person.actorUuid));
    expect(moved).toMatchObject({ value: { moved: { proposals: 1, documents: 1, tasks: 1 } } });
    expect(staleMove).toMatchObject({ error: { code: "CONFLICT", status: 409 } });
    expect(await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).toMatchObject({ projectUuid: targetProjectUuid });
    expect(await db.proposal.findUniqueOrThrow({ where: { uuid: proposalUuid } })).toMatchObject({ projectUuid: targetProjectUuid });
    expect(await db.document.findMany({ where: { proposalUuid } })).toMatchObject([{ projectUuid: targetProjectUuid }]);
    expect(await db.task.findMany({ where: { proposalUuid } })).toMatchObject([{ projectUuid: targetProjectUuid }]);
  });

  it("moves an idea whose proposal is being revoked without deadlocking", async () => {
    const { w, proposalUuid, targetProjectUuid, approve, move } = await pendingIdeaProposal();
    await approve();
    const taskLocked = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    state.db = db.$extends({ query: { task: { updateMany: async ({ args, query }) => {
      const result = await query(args);
      taskLocked.resolve();
      await resume.promise;
      return result;
    } } } });
    const [revoked, moved] = await whileWaiting(taskLocked.promise, resume.resolve,
      revokeProposal(proposalUuid, w.companyUuid, w.person.actorUuid, undefined, w.person), move);
    expect(revoked).toMatchObject({ value: { closedTasks: [{ title: "Build" }], deletedDocuments: [{ title: "PRD" }] } });
    expect(moved).toMatchObject({ value: { moved: { proposals: 1, documents: 0, tasks: 1 } } });
    expect(await db.proposal.findUniqueOrThrow({ where: { uuid: proposalUuid } })).toMatchObject({
      status: "draft", projectUuid: targetProjectUuid,
    });
    expect(await db.task.findMany({ where: { proposalUuid } })).toMatchObject([{ status: "closed", projectUuid: targetProjectUuid }]);
    expect(await db.document.count({ where: { proposalUuid } })).toBe(0);
    expect(await db.activity.findMany({ where: { targetUuid: proposalUuid, action: "revoked" } })).toMatchObject([
      { projectUuid: targetProjectUuid, actorUuid: w.person.actorUuid },
    ]);
  });

  it.each(["task", "report"])("refuses a %s waiting on a revocation", async (kind) => {
    const w = await createWorld(db);
    companies.push(w.companyUuid);
    const proposalUuid = await w.newProposal([], { status: "approved" });
    const linked = {
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid,
      createdByUuid: w.person.actorUuid, expectedProposalStatus: "approved",
    };
    const revoked = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    state.db = db.$extends({ query: { proposal: { update: async ({ args, query }) => {
      const result = await query(args);
      revoked.resolve();
      await resume.promise;
      return result;
    } } } });
    const [, creation] = await whileWaiting(revoked.promise, resume.resolve,
      revokeProposal(proposalUuid, w.companyUuid, w.person.actorUuid),
      async () => kind === "task"
        ? createTask({ ...linked, title: "Build" })
        : createDocument({ ...linked, title: "Summary", type: "report" }));
    expect(creation).toMatchObject({ error: { status: 409 } });
    expect(await db.task.count({ where: { proposalUuid } })).toBe(0);
    expect(await db.document.count({ where: { proposalUuid } })).toBe(0);
  });

  it("rolls back the linked task batch if a later task cannot be created", async () => {
    const { w, ideaUuid, proposalUuid } = await pendingIdeaProposal();
    const linked = {
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid,
      createdByUuid: w.person.actorUuid, expectedProposalStatus: "pending",
      acceptanceCriteriaItems: [{ description: "Task is complete" }],
    };
    await expect(createTaskBatch([
      { ...linked, title: "Valid task" },
      { ...linked, title: "Invalid link", ideaUuid },
    ])).rejects.toMatchObject({ status: 400 });
    expect(await db.task.count({ where: { proposalUuid } })).toBe(0);
  });

  it.each([[rejectProposal, "draft", "rejected_to_draft"], [closeProposal, "closed", "closed"]] as const)(
    "records a %s review in the locked destination project", async (end, status, action) => {
      const { w, proposalUuid, move, targetProjectUuid } = await pendingIdeaProposal();
      const movedProposal = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      state.db = db.$extends({ query: { proposal: { updateMany: async ({ args, query }) => {
        const result = await query(args);
        movedProposal.resolve();
        await resume.promise;
        return result;
      } } } });
      const [, ended] = await whileWaiting(movedProposal.promise, resume.resolve, move(),
        () => end(proposalUuid, w.person.actorUuid, "review", w.person, true));
      expect(ended).toMatchObject({ value: { status, project: { uuid: targetProjectUuid } } });
      expect(await db.activity.findMany({ where: { targetUuid: proposalUuid, action } })).toMatchObject([
        { projectUuid: targetProjectUuid, actorUuid: w.person.actorUuid },
      ]);
    },
  );

  it("cleans up a task and document committed while revocation waits for the proposal", async () => {
    const w = await createWorld(db);
    companies.push(w.companyUuid);
    const proposalUuid = await w.newProposal([], { status: "approved" });
    let revoking: ReturnType<typeof revokeProposal> | undefined;
    const { taskUuid, documentUuid } = await db.$transaction(async (tx) => {
      const { task } = await createTaskInTx(tx as never, {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid,
        title: "Late design task", isDesign: true, createdByUuid: w.person.actorUuid,
      });
      const document = await tx.document.create({ data: {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid,
        title: "Late design document", type: "prd", createdByUuid: w.person.actorUuid,
      } });
      revoking = revokeProposal(proposalUuid, w.companyUuid, w.person.actorUuid);
      await vi.waitFor(async () => expect(await waitingOnLock()).toBe(1), { timeout: 2_000 });
      return { taskUuid: task.uuid, documentUuid: document.uuid };
    }, { timeout: 15_000 });
    expect(await revoking).toMatchObject({
      closedTasks: [{ uuid: taskUuid, title: "Late design task" }],
      deletedDocuments: [{ uuid: documentUuid, title: "Late design document" }],
    });
    expect(await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } })).toMatchObject({
      status: "closed", completedAt: expect.any(Date),
    });
    expect(await db.document.findUnique({ where: { uuid: documentUuid } })).toBeNull();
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
    const proposalUuid = await w.newProposal([], { status: "pending" });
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
