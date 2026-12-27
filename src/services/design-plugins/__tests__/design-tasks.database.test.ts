import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";
import type { AgentAuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, orchestrators: [] as unknown[], createBatch: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/services/idea-team.service", async (original) => ({
  ...await original<typeof import("@/services/idea-team.service")>(), getIdeaTeamOrchestrators: async () => state.orchestrators,
}));
vi.mock("@/services/notification.service", async (original) => ({
  ...await original<typeof import("@/services/notification.service")>(), createBatch: state.createBatch,
}));

import { registerAdminTools } from "@/mcp/tools/admin";
import { registerDesignTools } from "@/mcp/tools/design";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPublicTools } from "@/mcp/tools/public";
import { getIdeaWithDerivedStatus, moveIdea } from "@/services/idea.service";
import { notifyIdeaTeamHandoff } from "@/services/notification-listener";
import { approveProposal, closeProposal, deleteProposal, revokeProposal, submitProposal } from "@/services/proposal.service";
import { getResearchEligibility } from "@/services/research-eligibility.service";
import { createTask, deleteTask, updateTask } from "@/services/task.service";
import { linkDesign } from "../link.service";
import { getSnapshot, getSnapshotImage, refreshLink } from "../snapshot.service";
import { adminAgent, createWorld, mcpTools, migrationSql, startDatabase, type World } from "./design-database-kit";
import { fakeProvider, resetWorld } from "./design-test-kit";

const STATUSES = ["assigned", "in_progress", "to_verify", "in_progress", "to_verify", "done", "open", "in_progress", "closed"];

describe("design tasks and role presets", () => {
  let db: PrismaClient;
  let stop: (() => Promise<void>) | undefined;
  let w: World;

  beforeAll(async () => {
    ({ db, stop } = await startDatabase());
    state.db = db;
  }, 60_000);
  afterAll(() => stop?.());
  beforeEach(async () => {
    resetWorld();
    fakeProvider();
    w = await createWorld(db);
  });

  const actor = () => ({ actorType: "user", actorUuid: w.person.actorUuid });
  const newTask = async (proposalUuid: string, over: { isDesign?: boolean; title?: string } = {}) =>
    (await createTask({ companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid, title: "Design", isDesign: true, createdByUuid: w.person.actorUuid, ...over })).uuid;
  const task = (uuid: string) => db.task.findUniqueOrThrow({ where: { uuid }, select: { status: true, proposalUuid: true, projectUuid: true, isDesign: true } });
  const setStatus = (uuid: string, status: string) => updateTask(uuid, { status }, actor());
  const approve = async (proposalUuid: string) => {
    await submitProposal(proposalUuid, w.companyUuid, actor());
    await approveProposal(proposalUuid, w.companyUuid, w.person.actorUuid);
    return (await db.task.findFirstOrThrow({ where: { proposalUuid, isDesign: false } })).uuid;
  };
  const ideaState = async (ideaUuid: string) => {
    const idea = await getIdeaWithDerivedStatus(w.companyUuid, ideaUuid, w.person);
    return { status: idea!.derivedStatus, badge: idea!.badgeHint, research: await getResearchEligibility(w.companyUuid, ideaUuid) };
  };
  const handoff = async (ideaUuid: string, taskUuid: string) => {
    state.orchestrators = [{ ideaUuid, agentUuid: (await w.newAgent("Lead", ["pm_agent"])).actorUuid }];
    state.createBatch.mockClear();
    await notifyIdeaTeamHandoff({
      uuid: "activity", companyUuid: w.companyUuid, projectUuid: w.projectUuid, targetType: "task", targetUuid: taskUuid, action: "submitted", ...actor(),
    });
    return state.createBatch.mock.calls[0][0][0].message as string;
  };

  describe("the idea ignores a design task", () => {
    const moveTo: Record<string, (proposalUuid: string) => Promise<unknown>> = {
      draft: async () => {},
      pending: (uuid) => submitProposal(uuid, w.companyUuid, actor()),
      closed: async (uuid) => {
        await submitProposal(uuid, w.companyUuid, actor());
        await closeProposal(uuid, w.person.actorUuid, "no");
      },
      deleted: (uuid) => deleteProposal(uuid, w.companyUuid),
    };

    it.each(Object.keys(moveTo))("in every task status while the proposal is %s", async (proposalState) => {
      const [idea, twin] = [await w.newIdea(), await w.newIdea()];
      const [proposal, twinProposal] = [await w.newProposal([idea]), await w.newProposal([twin])];
      const design = await newTask(proposal);
      await moveTo[proposalState](proposal);
      await moveTo[proposalState](twinProposal);
      const expected = await ideaState(twin);
      expect(expected.badge).not.toMatch(/building|done|verify_work/);
      expect(expected.research).toMatchObject({ eligible: true });
      expect(await ideaState(idea)).toEqual(expected);

      // The service keeps the task finished here, but older rows can have any status.
      const ended = ["closed", "deleted"].includes(proposalState);
      if (ended) await expect(setStatus(design, "in_progress")).rejects.toThrow("stays finished");
      for (const status of STATUSES) {
        await (ended || status === "done" ? db.task.update({ where: { uuid: design }, data: { status } }) : setStatus(design, status));
        expect((await task(design)).status).toBe(status);
        expect(await ideaState(idea)).toEqual(expected);
        if (status === "to_verify") expect(await handoff(idea, design)).not.toContain("whole-Idea code review");
      }
      expect(await db.activity.count({ where: { targetType: "idea", targetUuid: idea } })).toBe(0);
      await deleteTask(design);
      expect(await ideaState(idea)).toEqual(expected);
    }, 30_000);

    it("except in its displayed progress once the proposal is approved", async () => {
      const idea = await w.newIdea();
      const proposal = await w.newProposal([idea]);
      const design = await newTask(proposal);
      await approve(proposal);
      await setStatus(design, "to_verify");
      expect(await ideaState(idea)).toMatchObject({ badge: "verify_work", research: { eligible: true } });
    });

    it.each([
      ["done", "deleted", { eligible: true }],
      ["open", "closed", { eligible: false, reason: "idea_completed" }],
    ])("for research on an approved proposal, with a %s design task and its build task %s", async (designStatus, buildState, research) => {
      const [idea, twin] = [await w.newIdea(), await w.newIdea()];
      for (const ideaUuid of [idea, twin]) {
        const proposal = await w.newProposal([ideaUuid]);
        if (ideaUuid === idea) await db.task.update({ where: { uuid: await newTask(proposal) }, data: { status: designStatus } });
        const build = await approve(proposal);
        if (buildState === "deleted") await deleteTask(build);
        else await setStatus(build, buildState);
      }
      expect((await ideaState(twin)).research).toEqual(research);
      expect((await ideaState(idea)).research).toEqual(research);
    });

    it("while a started build task still counts, also after its proposal is revoked", async () => {
      const idea = await w.newIdea();
      const proposal = await w.newProposal([idea]);
      const design = await newTask(proposal);
      const build = await approve(proposal);
      expect((await ideaState(idea)).research).toMatchObject({ eligible: true });
      await setStatus(build, "in_progress");
      const started = { eligible: false, reason: "development_started" };
      expect(await ideaState(idea)).toMatchObject({ badge: "building", research: started });

      // The open design task does not hold up the last build task's message.
      expect(await handoff(idea, build)).toContain("whole-Idea code review");
      expect((await task(design)).status).toBe("open");

      await revokeProposal(proposal, w.companyUuid, w.person.actorUuid);
      expect((await ideaState(idea)).research).toEqual(started);
    });

    it("but a build task started on a draft proposal still counts", async () => {
      const idea = await w.newIdea();
      const build = await newTask(await w.newProposal([idea]), { isDesign: false });
      await setStatus(build, "in_progress");
      expect((await ideaState(idea)).research).toEqual({ eligible: false, reason: "development_started" });
    });
  });

  describe("links", () => {
    it("refuses isDesign without a proposal, with an idea, or with another project's proposal", async () => {
      const idea = await w.newIdea();
      const proposal = await w.newProposal([idea]);
      const other = await createWorld(db);
      const base = { companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "T", isDesign: true, createdByUuid: w.person.actorUuid };
      await expect(createTask(base)).rejects.toMatchObject({ status: 400 });
      await expect(createTask({ ...base, ideaUuid: idea })).rejects.toMatchObject({ status: 400 });
      await expect(createTask({ ...base, ideaUuid: idea, proposalUuid: proposal })).rejects.toMatchObject({ status: 400 });
      await expect(createTask({ ...base, projectUuid: await w.newProject("second"), proposalUuid: proposal })).rejects.toMatchObject({ status: 404 });
      await expect(createTask({ ...base, proposalUuid: await other.newProposal([]) })).rejects.toMatchObject({ status: 404 });
      expect(await db.task.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
    });

    it("refuses a new design task on a closed proposal", async () => {
      const proposal = await w.newProposal([await w.newIdea()], { status: "pending" });
      await closeProposal(proposal, w.person.actorUuid, "no");
      await expect(newTask(proposal)).rejects.toMatchObject({ status: 400 });
    });

    it("never gains an idea link later, even after its proposal is deleted", async () => {
      const idea = await w.newIdea();
      const proposal = await w.newProposal([idea]);
      const design = await newTask(proposal);
      await expect(updateTask(design, { ideaUuid: idea }, actor())).rejects.toMatchObject({ status: 400 });
      await deleteProposal(proposal, w.companyUuid);
      await expect(updateTask(design, { ideaUuid: idea }, actor())).rejects.toMatchObject({ status: 400 });
    });

    it("chorus_create_tasks refuses the whole batch, and accepts a design task on a draft proposal", async () => {
      const idea = await w.newIdea();
      const proposal = await w.newProposal([idea]);
      const agent = await adminAgent(w);
      const { call } = mcpTools((server) => registerPublicTools(server, agent));
      const criteria = { acceptanceCriteriaItems: [{ description: "drawn" }] };
      const tasks = [{ title: "Plain", ...criteria }, { title: "Design", isDesign: true, ...criteria }];
      expect(await call("chorus_create_tasks", { projectUuid: w.projectUuid, tasks })).toMatchObject({ isError: true, text: expect.stringContaining("proposalUuid") });
      expect(await call("chorus_create_tasks", { projectUuid: w.projectUuid, ideaUuid: idea, tasks })).toMatchObject({ isError: true });
      const otherProject = await w.newProject("second");
      expect(await call("chorus_create_tasks", { projectUuid: otherProject, proposalUuid: proposal, tasks })).toMatchObject({ isError: true });
      const closed = await w.newProposal([idea], { status: "closed" });
      expect(await call("chorus_create_tasks", { projectUuid: w.projectUuid, proposalUuid: closed, tasks })).toMatchObject({ isError: true, text: expect.stringContaining("closed") });
      expect(await db.task.count({ where: { companyUuid: w.companyUuid } })).toBe(0);

      expect((await call("chorus_create_tasks", { projectUuid: w.projectUuid, proposalUuid: proposal, tasks: [tasks[1]] })).isError).toBe(false);
      const { uuid } = await db.task.findFirstOrThrow({ where: { proposalUuid: proposal } });
      expect(JSON.parse((await call("chorus_get_task", { taskUuid: uuid })).text)).toMatchObject({ isDesign: true });
    });
  });

  describe("closing, deleting and moving", () => {
    const designTasksIn = async (proposal: string) => {
      const uuids: Record<string, string> = {};
      for (const status of ["open", "assigned", "in_progress", "to_verify", "done", "closed"]) {
        uuids[status] = await newTask(proposal);
        await db.task.update({ where: { uuid: uuids[status] }, data: { status } });
      }
      return uuids;
    };
    const statuses = async (uuids: Record<string, string>) =>
      Object.fromEntries(await Promise.all(Object.entries(uuids).map(async ([was, uuid]) => [was, (await task(uuid)).status])));
    const AFTER = { open: "closed", assigned: "closed", in_progress: "closed", to_verify: "closed", done: "done", closed: "closed" };

    it("closing a proposal closes only its unfinished design tasks", async () => {
      const proposal = await w.newProposal([await w.newIdea()], { status: "pending" });
      const other = await newTask(await w.newProposal([await w.newIdea()]));
      const build = await newTask(proposal, { isDesign: false });
      const design = await designTasksIn(proposal);
      await closeProposal(proposal, w.person.actorUuid, "no");
      expect(await statuses(design)).toEqual(AFTER);
      expect((await task(design.open)).proposalUuid).toBe(proposal);
      expect((await task(build)).status).toBe("open");
      expect((await task(other)).status).toBe("open");
    });

    it("deleting an approved proposal does the same and leaves its build tasks untouched", async () => {
      const proposal = await w.newProposal([await w.newIdea()]);
      const design = await designTasksIn(proposal);
      const build = await approve(proposal);
      await setStatus(build, "in_progress");
      const before = await db.task.findUniqueOrThrow({ where: { uuid: build } });
      await deleteProposal(proposal, w.companyUuid);
      expect(await statuses(design)).toEqual(AFTER);
      for (const uuid of Object.values(design)) expect((await task(uuid)).proposalUuid).toBeNull();
      expect(await db.task.findUniqueOrThrow({ where: { uuid: build } })).toEqual(before);
    });

    it("moving the idea takes the design task along", async () => {
      const idea = await w.newIdea();
      const proposal = await w.newProposal([idea]);
      const design = await newTask(proposal);
      const target = await w.newProject("target");
      await moveIdea(w.companyUuid, idea, target, w.person.actorUuid);
      expect(await task(design)).toEqual({ status: "open", proposalUuid: proposal, projectUuid: target, isDesign: true });
    });
  });

  describe("verifying", () => {
    const REFUSED = "only once its proposal is approved";
    const verify = async (taskUuid: string) => {
      const agent = await adminAgent(w);
      return mcpTools((server) => registerAdminTools(server, agent)).call("chorus_admin_verify_task", { taskUuid });
    };

    it("waits for the approval, for an agent and for a person", async () => {
      const proposal = await w.newProposal([await w.newIdea()]);
      const design = await newTask(proposal);
      await db.acceptanceCriterion.create({ data: { taskUuid: design, description: "Design reviewed", status: "passed" } });
      await setStatus(design, "to_verify");
      const refused = async () => {
        await expect(verify(design)).rejects.toThrow(REFUSED);
        await expect(setStatus(design, "done")).rejects.toThrow(REFUSED);
        expect((await task(design)).status).toBe("to_verify");
        expect(await db.activity.count({ where: { targetUuid: design, action: "verified" } })).toBe(0);
      };
      await refused(); // draft
      await submitProposal(proposal, w.companyUuid, actor());
      await refused(); // pending
      await approveProposal(proposal, w.companyUuid, w.person.actorUuid);
      expect((await verify(design)).isError).toBe(false);
      expect((await task(design)).status).toBe("done");
    });

    it("refuses one without a proposal, and leaves every other task alone", async () => {
      const proposal = await w.newProposal([await w.newIdea()]);
      const [orphan, build] = [await newTask(proposal), await newTask(proposal, { isDesign: false })];
      await db.task.update({ where: { uuid: orphan }, data: { status: "to_verify", proposalUuid: null } });
      await expect(setStatus(orphan, "done")).rejects.toThrow(REFUSED);
      await setStatus(build, "to_verify");
      await db.acceptanceCriterion.create({ data: { taskUuid: build, description: "Build verified", status: "passed" } });
      expect((await verify(build)).isError).toBe(false);
      expect((await task(build)).status).toBe("done");
    });
  });

  describe("role presets", () => {
    const developerTools = (auth: AgentAuthContext) => mcpTools((server) => {
      registerDeveloperTools(server, auth);
      registerPublicTools(server, auth);
    });

    it("a designer reads the project and claims, reports and submits a design task", async () => {
      const designer = await w.newAgent("Designer", ["designer_agent"]);
      const design = await newTask(await w.newProposal([await w.newIdea()]));
      const { call } = developerTools(designer);
      const steps: [string, Record<string, unknown>][] = [
        ["chorus_get_project", { projectUuid: w.projectUuid }],
        ["chorus_claim_task", { taskUuid: design }],
        ["chorus_update_task", { taskUuid: design, status: "in_progress" }],
        ["chorus_report_work", { taskUuid: design, report: "Drawn" }],
        ["chorus_submit_for_verify", { taskUuid: design, summary: "Done" }],
      ];
      for (const [name, input] of steps) expect(await call(name, input), name).toMatchObject({ isError: false });
      expect((await task(design)).status).toBe("to_verify");
    });

    it("a developer lists links and reads image, tokens and code, with or without a stored design:read; a PM without one cannot", async () => {
      const proposal = await w.newProposal([await w.newIdea()]);
      const linked = await linkDesign(w.person, { proposalUuid: proposal, providerId: "fake", urlOrId: "https://fake-design.example/frame/f1/edit" });
      if (!linked.ok) throw new Error("link failed");
      const captured = await refreshLink(w.person, linked.link.uuid);
      if (!captured.ok) throw new Error("capture failed");
      const read = async (auth: AgentAuthContext) => {
        const { names, call } = mcpTools((server) => registerDesignTools(server, auth));
        const image = await getSnapshotImage(auth, captured.snapshot.uuid);
        const { tokens, code } = await getSnapshot(auth, captured.snapshot.uuid);
        expect(image).toMatchObject({ mime: "image/png" });
        expect(tokens).toMatchObject({ source: "f1" });
        expect(code).toContain("data-design");
        expect(names).not.toContain("chorus_design_link");
        expect((await call("chorus_design_list_links", { proposalUuid: proposal })).text).toContain(linked.link.uuid);
      };
      await read(await w.newAgent("New", ["developer_agent"]));

      await read(await w.newAgent("Existing", ["developer_agent"], []));

      const pm = await w.newAgent("Existing PM", ["pm_agent"], []);
      expect(pm.permissions.filter((permission) => permission.startsWith("design:"))).toEqual([]);
      expect(mcpTools((server) => registerDesignTools(server, pm)).names).toEqual([]);
      await expect(getSnapshot(pm, captured.snapshot.uuid)).rejects.toMatchObject({ status: 403 });
      await expect(getSnapshotImage(pm, captured.snapshot.uuid)).rejects.toMatchObject({ status: 403 });
    });
  });
});

describe("design gate migration", () => {
  it("adds its columns to a database that already has rows, and changes nothing else in them", async () => {
    const database = new PGlite();
    const migrations = await migrationSql();
    const at = migrations.findIndex(({ name }) => name.endsWith("_design_gate"));
    for (const { sql } of migrations.slice(0, at)) await database.exec(sql);
    const now = "'2026-01-01T00:00:00Z'";
    await database.exec(`
      INSERT INTO "Company" ("uuid", "name", "updatedAt") VALUES ('c', 'Company', ${now});
      INSERT INTO "Project" ("uuid", "companyUuid", "name", "updatedAt") VALUES ('p', 'c', 'Project', ${now});
      INSERT INTO "Idea" ("uuid", "companyUuid", "projectUuid", "title", "createdByUuid", "updatedAt") VALUES ('i', 'c', 'p', 'Idea', 'u', ${now});
      INSERT INTO "Proposal" ("uuid", "companyUuid", "projectUuid", "title", "inputType", "inputUuids", "createdByUuid", "updatedAt") VALUES ('r', 'c', 'p', 'Proposal', 'idea', '["i"]', 'u', ${now});
      INSERT INTO "Task" ("uuid", "companyUuid", "projectUuid", "title", "createdByUuid", "updatedAt") VALUES ('t', 'c', 'p', 'Task', 'u', ${now});
    `);
    const added: Record<string, Record<string, unknown>> = {
      Project: { requireDesign: false, designerAgentUuid: null },
      Idea: { includesUi: null, includesUiSetByType: null },
      Proposal: { designWaivedByUuid: null, designWaivedAt: null, designWaiverReason: null },
      Task: { isDesign: false },
    };
    const row = async (table: string) => (await database.query(`SELECT * FROM "${table}"`)).rows[0] as Record<string, unknown>;
    const before: Record<string, Record<string, unknown>> = {};
    for (const table of Object.keys(added)) before[table] = await row(table);
    await database.exec(migrations[at].sql);
    for (const [table, columns] of Object.entries(added)) expect(await row(table)).toEqual({ ...before[table], ...columns });

    // Verify the following completion migration separately from the design gate.
    await database.exec(`
      INSERT INTO "Task" ("uuid", "companyUuid", "projectUuid", "title", "createdByUuid", "updatedAt", "status", "isDesign")
      VALUES ('d', 'c', 'p', 'Done', 'u', ${now}, 'done', true), ('x', 'c', 'p', 'Closed', 'u', ${now}, 'closed', false);
    `);
    const completion = migrations.findIndex(({ name }) => name.endsWith("_task_completed_at_done_window"));
    expect(completion).toBeGreaterThan(at);
    for (const { sql } of migrations.slice(at + 1, completion + 1)) await database.exec(sql);
    expect(await row("Project")).toEqual({ ...before.Project, ...added.Project, doneVisibleDays: 7 });
    expect((await database.query(`SELECT "uuid", "isDesign", "completedAt" FROM "Task" ORDER BY "uuid"`)).rows).toEqual([
      { uuid: "d", isDesign: true, completedAt: before.Task.updatedAt },
      { uuid: "t", isDesign: false, completedAt: null },
      { uuid: "x", isDesign: false, completedAt: before.Task.updatedAt },
    ]);
    await database.close();
  }, 60_000);
});
