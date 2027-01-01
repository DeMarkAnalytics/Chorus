// The feature branch choice of an idea: the rule, who may change it, and how a start fixes it. With
// RESEARCH_DATABASE_URL this runs on PostgreSQL too, where two calls really overlap; PGlite has one connection.
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import type { AgentAuthContext, AuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({ ...await original<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus, controlEventName: (id: string) => `control:${id}` }));

import { createProject as createProjectAction } from "@/actions/project";
import { updateIdeaAction } from "@/app/(dashboard)/projects/[uuid]/ideas/actions";
import { GET as getIdeaRoute, PATCH as patchIdeaRoute } from "@/app/api/ideas/[uuid]/route";
import { POST as postIdeaRoute } from "@/app/api/projects/[uuid]/ideas/route";
import { GET as getProjectRoute, PATCH as patchProjectRoute } from "@/app/api/projects/[uuid]/route";
import { POST as postProjectRoute } from "@/app/api/projects/route";
import { registerAdminTools } from "@/mcp/tools/admin";
import { registerPmTools } from "@/mcp/tools/pm";
import { registerPublicTools } from "@/mcp/tools/public";
import { deleteAgent } from "@/services/agent.service";
import { getIdeaFeatureBranch } from "@/services/idea-feature-branch.service";
import { createIdea, deleteIdea, listIdeas, moveIdea, setIdeaParent, updateIdea } from "@/services/idea.service";
import { approveProposal, revokeProposal } from "@/services/proposal.service";
import { updateProjectWithAgentCwds } from "@/services/project-agent-cwd.service";
import { handoffTask, releaseInProgressTask } from "@/services/task-handoff.service";
import { claimTask, deleteTask, updateTask } from "@/services/task.service";
import {
  adminAgent, callRoute, countLockWaits, createWorld, isOperation, mcpTools, migrationSql, overlapOnLock, pauseAtQuery, startDatabase,
  startPostgresDatabase, type PausePoint, type QueryCall, type World,
} from "../design-plugins/__tests__/design-database-kit";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `idea-feature-branch-${process.pid}`;
const backends = [
  { name: "PGlite", start: startDatabase, overlaps: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "idea_feature_branch", APP), overlaps: true }] : []),
];
const FIXED = { code: "CONFLICT", status: 409, details: { reason: "feature_branch_fixed" } };
const PERSONS_CHOICE = { code: "CONFLICT", status: 409, details: undefined };

describe.each(backends)("feature branch choice on $name", { timeout: 30_000 }, ({ start, overlaps }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let agent: AgentAuthContext;

  beforeAll(async () => {
    backend = start();
    ({ db } = await backend);
    state.db = db;
  }, 60_000);
  afterAll(async () => { await (await backend?.catch(() => undefined))?.stop(); }, 60_000);
  afterEach(() => { state.db = db; });
  beforeEach(async () => {
    w = await createWorld(db);
    agent = await adminAgent(w);
    bus.emitChange.mockClear();
  });

  type IdeaFields = Partial<Omit<Prisma.IdeaUncheckedCreateInput, "id">>;
  const idea = async (over: IdeaFields = {}) => (await db.idea.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Idea", status: "elaborated", createdByUuid: w.person.actorUuid, ...over,
  } })).uuid;
  const theme = (over: IdeaFields = {}) => idea({ title: "Theme", isContainer: true, ...over });
  const task = async (over: Partial<Prisma.TaskUncheckedCreateInput> = {}) => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Build", createdByUuid: w.person.actorUuid, ...over,
  } })).uuid;
  const projectDefault = (featureBranchPerIdea: boolean) => db.project.update({ where: { uuid: w.projectUuid }, data: { featureBranchPerIdea } });
  const actorOf = (auth: AuthContext) => ({ actorType: auth.type, actorUuid: auth.actorUuid, auth });
  const choose = (uuid: string, useFeatureBranch: boolean | null, auth: AuthContext = w.person, more: { isContainer?: boolean; title?: string } = {}) =>
    updateIdea(uuid, w.companyUuid, { useFeatureBranch, ...more }, actorOf(auth));
  const startTask = (uuid: string, readStatus?: string) => updateTask(uuid, { status: "in_progress" }, actorOf(w.person), readStatus);
  const link = (uuid: string, ideaUuid: string | null) => updateTask(uuid, { ideaUuid }, actorOf(w.person));
  const stored = (uuid: string) => db.idea.findUniqueOrThrow({
    where: { uuid }, select: { useFeatureBranch: true, useFeatureBranchSetByType: true, featureBranchAtStart: true },
  });
  const atStart = async (uuid: string) => (await stored(uuid)).featureBranchAtStart;
  const branchOf = (uuid: string) => getIdeaFeatureBranch(w.companyUuid, uuid);
  const ideaEvents = () => bus.emitChange.mock.calls.map(([event]) => event).filter((event) => event.entityType === "idea");

  describe("the rule", () => {
    const NOT_FIXED = { childDefault: null, theme: null, choice: null, setByType: null, fixed: false };

    it("follows the project, and no other company can read it", async () => {
      const uuid = await idea();
      expect(await branchOf(uuid)).toEqual({ ...NOT_FIXED, enabled: false, source: "project" });
      await projectDefault(true);
      expect(await branchOf(uuid)).toEqual({ ...NOT_FIXED, enabled: true, source: "project" });
      expect(await getIdeaFeatureBranch(randomUUID(), uuid)).toBeNull();
    });

    it("prefers the idea's own choice", async () => {
      const parentUuid = await theme({ useFeatureBranch: true, useFeatureBranchSetByType: "user" });
      const uuid = await idea({ parentUuid, useFeatureBranch: false, useFeatureBranchSetByType: "agent" });
      expect(await branchOf(uuid)).toEqual({ ...NOT_FIXED, enabled: false, source: "idea", choice: false, setByType: "agent" });
    });

    it("follows the nearest theme that has a choice, past ideas that are not themes", async () => {
      const top = await theme({ title: "Top", useFeatureBranch: true });
      const middle = await theme({ parentUuid: top });
      const plain = await idea({ parentUuid: middle, useFeatureBranch: false });
      const uuid = await idea({ parentUuid: plain });
      const fromTop = { ...NOT_FIXED, enabled: true, source: "theme", theme: { uuid: top, title: "Top" } };
      expect(await branchOf(uuid)).toEqual(fromTop);
      // A start of the theme does not change what it passes on.
      await db.idea.update({ where: { uuid: top }, data: { featureBranchAtStart: false } });
      expect(await branchOf(uuid)).toEqual(fromTop);
      await choose(middle, false);
      expect(await branchOf(uuid)).toMatchObject({ enabled: false, source: "theme", theme: { uuid: middle } });
    });

    it("ends a parent loop at the project's default", async () => {
      await projectDefault(true);
      const first = await theme();
      const second = await theme({ parentUuid: first });
      await db.idea.update({ where: { uuid: first }, data: { parentUuid: second } });
      expect(await branchOf(await idea({ parentUuid: second }))).toEqual({ ...NOT_FIXED, enabled: true, source: "project" });
      expect(await branchOf(first)).toMatchObject({ enabled: false, childDefault: true, source: "project" });
    });

    it.each([
      [true, true, "idea"], [false, false, "idea"], [false, true, "started"], [null, true, "started"], [null, false, "started"],
    ] as const)("keeps the fixed value of a started idea (choice %s, fixed %s)", async (choice, fixed, source) => {
      await projectDefault(!fixed);
      const parentUuid = await theme({ useFeatureBranch: !fixed });
      const setByType = choice === null ? null : "user";
      const uuid = await idea({ parentUuid, useFeatureBranch: choice, useFeatureBranchSetByType: setByType, featureBranchAtStart: fixed });
      expect(await branchOf(uuid)).toEqual({ enabled: fixed, childDefault: null, source, theme: null, choice, setByType, fixed: true });
    });

    it("gives a theme no branch, only a default for its children", async () => {
      const top = await theme({ title: "Top", useFeatureBranch: true });
      const own = await theme({ parentUuid: top, useFeatureBranch: false, useFeatureBranchSetByType: "user" });
      const follows = await theme({ parentUuid: top });
      expect(await branchOf(own)).toEqual({ enabled: false, childDefault: false, source: "idea", theme: null, choice: false, setByType: "user", fixed: false });
      expect(await branchOf(follows)).toEqual({ ...NOT_FIXED, enabled: false, childDefault: true, source: "theme", theme: { uuid: top, title: "Top" } });
      // One that started before it became a theme keeps its branch.
      expect(await branchOf(await theme({ parentUuid: top, featureBranchAtStart: true })))
        .toMatchObject({ enabled: true, childDefault: true, source: "theme", fixed: true });
      expect(await branchOf(await theme({ useFeatureBranch: true, featureBranchAtStart: false })))
        .toMatchObject({ enabled: false, childDefault: true, source: "idea", fixed: true });
    });
  });

  describe("changing the choice", () => {
    it("records who set it, and clears that with the choice", async () => {
      const create = (createdByType: string, useFeatureBranch: boolean | null) => createIdea({
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "New", createdByUuid: w.person.actorUuid, createdByType, useFeatureBranch,
      });
      expect(await stored((await create("user", null)).uuid)).toEqual({ useFeatureBranch: null, useFeatureBranchSetByType: null, featureBranchAtStart: null });
      const { uuid } = await create("agent", true);
      expect(await stored(uuid)).toMatchObject({ useFeatureBranch: true, useFeatureBranchSetByType: "agent" });
      await choose(uuid, true);
      expect(await stored(uuid)).toMatchObject({ useFeatureBranch: true, useFeatureBranchSetByType: "user" });
      await choose(uuid, null);
      expect(await stored(uuid)).toMatchObject({ useFeatureBranch: null, useFeatureBranchSetByType: null });
      await choose(uuid, false, agent);
      expect(await stored(uuid)).toMatchObject({ useFeatureBranch: false, useFeatureBranchSetByType: "agent" });
    });

    it.each([false, null])("refuses an agent that sets a person's choice to %s", async (value) => {
      for (const uuid of [await idea(), await theme()]) {
        await choose(uuid, true);
        await expect(choose(uuid, value, agent, { title: "Changed" })).rejects.toMatchObject(PERSONS_CHOICE);
        // The same value is no change.
        await choose(uuid, true, agent);
        expect(await stored(uuid)).toMatchObject({ useFeatureBranch: true, useFeatureBranchSetByType: "user" });
        expect((await db.idea.findUniqueOrThrow({ where: { uuid } })).title).not.toBe("Changed");
      }
    });

    it("refuses everyone after work has started, except on a theme", async () => {
      const started = { useFeatureBranch: true, useFeatureBranchSetByType: "agent", featureBranchAtStart: true };
      const uuid = await idea(started);
      for (const auth of [w.person, agent]) {
        await expect(choose(uuid, false, auth)).rejects.toMatchObject(FIXED);
        await expect(choose(uuid, null, auth)).rejects.toMatchObject(FIXED);
        await choose(uuid, true, auth);
      }
      expect(await stored(uuid)).toEqual(started);

      const themeUuid = await theme(started);
      await choose(themeUuid, false);
      expect(await stored(themeUuid)).toEqual({ useFeatureBranch: false, useFeatureBranchSetByType: "user", featureBranchAtStart: true });
      // The call decides what the idea is afterwards.
      await expect(choose(themeUuid, true, w.person, { isContainer: false })).rejects.toMatchObject(FIXED);
      await choose(uuid, false, w.person, { isContainer: true });
      expect(await stored(uuid)).toMatchObject({ useFeatureBranch: false, featureBranchAtStart: true });
    });

    it.runIf(overlaps)("never overwrites a person's choice that lands between the agent's read and write", async () => {
      const uuid = await idea();
      const written = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const person = db.$transaction(async (tx) => {
        await tx.idea.update({ where: { uuid }, data: { useFeatureBranch: true, useFeatureBranchSetByType: "user" } });
        written.resolve();
        await resume.promise;
      });
      const [, second] = await overlapOnLock(() => countLockWaits(db, APP), written.promise, resume.resolve, person, () => choose(uuid, false, agent));
      expect(second).toMatchObject({ error: PERSONS_CHOICE });
      expect(await stored(uuid)).toMatchObject({ useFeatureBranch: true, useFeatureBranchSetByType: "user" });
    });
  });

  describe("fixing the choice", () => {
    /** A task of an approved proposal made from these ideas. */
    const proposalTask = async (inputUuids: string[], over: Partial<Prisma.TaskUncheckedCreateInput> = {}) =>
      task({ proposalUuid: await w.newProposal(inputUuids, { status: "approved" }), ...over });

    it.each([
      ["a proposal task", (uuid: string) => proposalTask([uuid])],
      ["a linked quick task", (uuid: string) => task({ ideaUuid: uuid })],
    ])("happens when %s starts, and nothing changes it afterwards", async (_label, newTask) => {
      await projectDefault(true);
      const parentUuid = await theme();
      const uuid = await idea({ parentUuid });
      const { updatedAt } = await db.idea.findUniqueOrThrow({ where: { uuid } });
      const taskUuid = await newTask(uuid);
      await updateTask(taskUuid, { status: "assigned" }, actorOf(w.person));
      expect(await atStart(uuid)).toBeNull();
      expect(ideaEvents()).toEqual([]);

      await startTask(taskUuid);
      expect(await atStart(uuid)).toBe(true);
      expect(await atStart(parentUuid)).toBeNull();
      expect(ideaEvents()).toEqual([{ companyUuid: w.companyUuid, projectUuid: w.projectUuid, entityType: "idea", entityUuid: uuid, action: "updated" }]);
      expect((await db.idea.findUniqueOrThrow({ where: { uuid } })).updatedAt).toEqual(updatedAt);

      await projectDefault(false);
      await choose(parentUuid, false);
      await updateTask(taskUuid, { status: "to_verify" }, actorOf(w.person));
      await startTask(await newTask(uuid));
      expect(ideaEvents().filter((event) => event.entityUuid === uuid)).toHaveLength(1);
      await setIdeaParent(uuid, null, w.companyUuid);
      await moveIdea(w.companyUuid, uuid, await w.newProject("other"), w.person.actorUuid);
      expect(await branchOf(uuid)).toMatchObject({ enabled: true, source: "started", fixed: true });
    });

    it("fixes each input idea of the proposal at its own value", async () => {
      const [on, off] = [await idea({ useFeatureBranch: true }), await idea()];
      await startTask(await proposalTask([on, off]));
      expect([await atStart(on), await atStart(off)]).toEqual([true, false]);
    });

    it("fixes a theme that starts a leftover task as off", async () => {
      const uuid = await idea();
      const taskUuid = await proposalTask([uuid]);
      await choose(uuid, true, w.person, { isContainer: true });
      await startTask(taskUuid);
      expect(await branchOf(uuid)).toMatchObject({ enabled: false, childDefault: true, fixed: true });
    });

    it("ignores a design task", async () => {
      const uuid = await idea();
      await startTask(await proposalTask([uuid], { isDesign: true }));
      expect(await atStart(uuid)).toBeNull();
    });

    it("happens when a task that started now or earlier is linked, not for one that never did", async () => {
      await projectDefault(true);
      const [running, earlier, never, both] = [await idea(), await idea(), await idea(), await idea()];
      const runningTask = await task();
      await startTask(runningTask);
      await link(runningTask, running);
      expect(await atStart(running)).toBe(true);
      expect(ideaEvents().map((event) => event.entityUuid)).toEqual([running]);

      const earlierTask = await task();
      await startTask(earlierTask);
      await releaseInProgressTask({ companyUuid: w.companyUuid, taskUuid: earlierTask, reason: "Not now", actor: { type: "user", uuid: w.person.actorUuid } });
      await link(earlierTask, earlier);
      expect(await atStart(earlier)).toBe(true);

      const neverTask = await task();
      await link(neverTask, never);
      expect(await atStart(never)).toBeNull();
      await link(neverTask, null);

      // One call that links and starts belongs to the new idea.
      await updateTask(neverTask, { status: "in_progress", ideaUuid: both }, actorOf(w.person));
      expect([await atStart(both), await atStart(never)]).toEqual([true, null]);
    });

    describe("when a move brings an idea and started work together", () => {
      /** An idea in this project and one in another project, both inputs of a proposal here with one task. */
      const setUp = async (over: Partial<Prisma.TaskUncheckedCreateInput> = {}) => {
        await projectDefault(true);
        const other = await w.newProject("other");
        const [here, elsewhere] = [await idea(), await idea({ projectUuid: other })];
        const taskUuid = await proposalTask([here, elsewhere], over);
        return { other, here, elsewhere, taskUuid };
      };
      const move = (uuid: string, to = w.projectUuid) => moveIdea(w.companyUuid, uuid, to, w.person.actorUuid);
      const releaseTask = (taskUuid: string) =>
        releaseInProgressTask({ companyUuid: w.companyUuid, taskUuid, reason: "Not now", actor: { type: "user", uuid: w.person.actorUuid } });

      it.each([
        ["runs", async () => {}],
        ["was released", releaseTask],
        ["was closed", (uuid: string) => updateTask(uuid, { status: "closed" }, actorOf(w.person))],
      ])("fixes an input idea that moves in while the started task %s", async (_label, afterStart) => {
        const { here, elsewhere, taskUuid } = await setUp();
        const parentUuid = await theme({ projectUuid: (await db.idea.findUniqueOrThrow({ where: { uuid: elsewhere } })).projectUuid, useFeatureBranch: false });
        await setIdeaParent(elsewhere, parentUuid, w.companyUuid);
        await startTask(taskUuid);
        await afterStart(taskUuid);
        expect([await atStart(here), await atStart(elsewhere)]).toEqual([true, null]);
        bus.emitChange.mockClear();

        await move(elsewhere);
        // The value after the move: the theme stayed behind, so this project's default applies.
        expect(await branchOf(elsewhere)).toMatchObject({ enabled: true, source: "started", fixed: true });
        expect(ideaEvents()).toContainEqual({ companyUuid: w.companyUuid, projectUuid: w.projectUuid, entityType: "idea", entityUuid: elsewhere, action: "updated" });
        await expect(choose(elsewhere, false)).rejects.toMatchObject(FIXED);
      });

      it("fixes a child that moves in with its parent, and not the parent", async () => {
        const { other, elsewhere, taskUuid } = await setUp();
        const parentUuid = await idea({ projectUuid: other, useFeatureBranch: false });
        await setIdeaParent(elsewhere, parentUuid, w.companyUuid);
        await startTask(taskUuid);
        await move(parentUuid);
        expect([await atStart(elsewhere), await atStart(parentUuid)]).toEqual([true, null]);
      });

      it("fixes an input idea in the target when the started work moves there", async () => {
        const { other, here, elsewhere, taskUuid } = await setUp();
        await startTask(taskUuid);
        await move(here, other);
        expect([await atStart(here), await atStart(elsewhere)]).toEqual([true, false]);
      });

      it.each([
        ["never started", {}, false],
        ["is a design task", { isDesign: true }, true],
      ])("leaves the choice open when the task %s", async (_label, over, starts) => {
        const { elsewhere, taskUuid } = await setUp(over);
        if (starts) await startTask(taskUuid);
        await move(elsewhere);
        expect(await atStart(elsewhere)).toBeNull();
      });

      it("leaves the choice open when the move is refused", async () => {
        const { elsewhere, taskUuid } = await setUp();
        const blocked = await db.agent.create({ data: { companyUuid: w.companyUuid, ownerUuid: w.outsider.actorUuid, name: "Outside", roles: ["developer_agent"] } });
        await db.idea.update({ where: { uuid: elsewhere }, data: { assigneeType: "agent", assigneeUuid: blocked.uuid } });
        await startTask(taskUuid);
        await expect(move(elsewhere)).rejects.toThrow();
        expect(await atStart(elsewhere)).toBeNull();
      });
    });

    it("keeps the fixed value when the task is deleted, and fixes it then if nothing did before", async () => {
      const uuid = await idea({ useFeatureBranch: true });
      await deleteTask(await task({ ideaUuid: uuid, status: "done" }));
      expect(await atStart(uuid)).toBe(true);
    });

    it("rolls back with a start that fails", async () => {
      const uuid = await idea();
      const taskUuid = await task({ ideaUuid: uuid });
      await db.taskDependency.create({ data: { taskUuid, dependsOnUuid: await task({ title: "First" }) } });
      await expect(startTask(taskUuid)).rejects.toThrow();
      expect(await atStart(uuid)).toBeNull();
      expect(ideaEvents()).toEqual([]);
    });

    describe.runIf(overlaps)("while something else happens", () => {
      /** Runs `first` until the matching query, starts `second`, and lets `first` go on once `second` waits for a lock. */
      const overlap = async (first: () => Promise<unknown>, at: PausePoint, second: () => Promise<unknown>) => {
        const { client, reached, resume } = pauseAtQuery(db, at);
        state.db = client;
        const running = first();
        return overlapOnLock(() => countLockWaits(db, APP), reached, resume, running, () => { state.db = db; return second(); });
      };
      const ideaLock = ({ sql }: QueryCall) => /FROM "Idea"[\s\S]*FOR UPDATE/.test(sql);
      const CONFLICT = { error: { code: "CONFLICT", status: 409 } };

      /** An idea with a quick task, both assigned to an agent, in a project with the option on. */
      const setUp = async () => {
        await projectDefault(true);
        const assignee = { assigneeType: "agent", assigneeUuid: agent.actorUuid };
        const ideaUuid = await idea(assignee);
        const taskUuid = await task({ ideaUuid, status: "assigned", ...assignee });
        return { ideaUuid, taskUuid, begin: () => startTask(taskUuid, "assigned"), taskRow: () => db.task.findUniqueOrThrow({ where: { uuid: taskUuid } }) };
      };

      it("a move of the idea", async () => {
        const target = await w.newProject("target");
        const one = await setUp();
        const move = (uuid: string) => moveIdea(w.companyUuid, uuid, target, w.person.actorUuid);
        const [started, moved] = await overlap(one.begin, { after: ideaLock }, () => move(one.ideaUuid));
        expect([started, moved]).toEqual([{ value: expect.anything() }, { value: expect.anything() }]);
        expect(await one.taskRow()).toMatchObject({ status: "in_progress", projectUuid: target });
        expect(await atStart(one.ideaUuid)).toBe(true);

        const two = await setUp();
        const [movedFirst, refused] = await overlap(() => move(two.ideaUuid), { after: isOperation("Idea", "updateMany") }, two.begin);
        expect(movedFirst).toEqual({ value: expect.anything() });
        expect(refused).toMatchObject(CONFLICT);
        expect(await two.taskRow()).toMatchObject({ status: "assigned", projectUuid: target });
        expect(await atStart(two.ideaUuid)).toBeNull();
      });

      it.each(["the start", "the move"])("a move of another input idea into the project, %s first", async (first) => {
        await projectDefault(true);
        const elsewhere = await idea({ projectUuid: await w.newProject("other") });
        const taskUuid = await proposalTask([await idea(), elsewhere]);
        const start = () => startTask(taskUuid);
        const move = () => moveIdea(w.companyUuid, elsewhere, w.projectUuid, w.person.actorUuid);
        const results = first === "the start"
          ? await overlap(start, { after: ideaLock }, move)
          : await overlap(move, { after: isOperation("Idea", "updateMany") }, start);
        expect(results).toEqual([{ value: expect.anything() }, { value: expect.anything() }]);
        expect(await atStart(elsewhere)).toBe(true);
      });

      // Both lock the proposal first, and the move already holds its projects by then.
      it.each(["approve", "revoke"] as const)("a move of the idea and the %s of its proposal", async (action) => {
        const target = await w.newProject("target");
        const move = (uuid: string) => () => moveIdea(w.companyUuid, uuid, target, w.person.actorUuid);
        for (const first of ["the move", action]) {
          const ideaUuid = await idea();
          const proposalUuid = await w.newProposal([ideaUuid], { status: action === "approve" ? "pending" : "approved" });
          const review = () => action === "approve"
            ? approveProposal(proposalUuid, w.companyUuid, w.person.actorUuid, null, "user", w.person)
            : revokeProposal(proposalUuid, w.companyUuid, w.person.actorUuid, "Again", w.person);
          const results = first === action
            ? await overlap(review, { after: isOperation("Proposal", "update") }, move(ideaUuid))
            : await overlap(move(ideaUuid), { after: isOperation("Idea", "updateMany") }, review);
          expect(results).toEqual([{ value: expect.anything() }, { value: expect.anything() }]);
          expect(await db.proposal.findUniqueOrThrow({ where: { uuid: proposalUuid } }))
            .toMatchObject({ projectUuid: target, status: action === "approve" ? "approved" : "draft" });
          const tasks = await db.task.findMany({ where: { proposalUuid } });
          expect(tasks.map((row) => row.projectUuid)).toEqual(tasks.map(() => target));
        }
      });

      it("a delete of the idea", async () => {
        const one = await setUp();
        const results = await overlap(one.begin, { after: ideaLock }, () => deleteIdea(one.ideaUuid));
        expect(results).toEqual([{ value: expect.anything() }, { value: expect.anything() }]);
        expect(await one.taskRow()).toMatchObject({ status: "in_progress", ideaUuid: null });

        const two = await setUp();
        const [deleted, refused] = await overlap(() => deleteIdea(two.ideaUuid), { after: isOperation("Task", "updateMany") }, two.begin);
        expect(deleted).toEqual({ value: expect.anything() });
        expect(refused).toMatchObject(CONFLICT);
        expect(await two.taskRow()).toMatchObject({ status: "assigned", ideaUuid: null });
      });

      it("a delete of an input idea whose child is an input too", async () => {
        const [childUuid, parentUuid] = [randomUUID(), randomUUID()].sort();
        await idea({ uuid: parentUuid });
        await idea({ uuid: childUuid, parentUuid });
        const taskUuid = await proposalTask([parentUuid, childUuid]);
        const results = await overlap(() => deleteIdea(parentUuid), { before: isOperation("Idea", "updateMany") }, () => startTask(taskUuid));
        expect(results).toEqual([{ value: expect.anything() }, { value: expect.anything() }]);
        expect(await atStart(childUuid)).toBe(false);
      });

      it("a delete of the assigned agent", async () => {
        const one = await setUp();
        const results = await overlap(one.begin, { after: ideaLock }, () => deleteAgent(w.person, agent.actorUuid));
        expect(results).toEqual([{ value: expect.anything() }, { value: expect.anything() }]);
        expect(await one.taskRow()).toMatchObject({ status: "open", assigneeUuid: null });
        expect(await atStart(one.ideaUuid)).toBe(true);

        agent = await adminAgent(w);
        const two = await setUp();
        const [deleted, refused] = await overlap(() => deleteAgent(w.person, agent.actorUuid), { after: isOperation("Task", "update") }, two.begin);
        expect(deleted).toEqual({ value: expect.anything() });
        expect(refused).toMatchObject(CONFLICT);
        expect(await two.taskRow()).toMatchObject({ status: "open", assigneeUuid: null });
        expect(await atStart(two.ideaUuid)).toBeNull();
      });

      it.each(["the start", "the link"])("a link of the same quick task, %s first", async (first) => {
        await projectDefault(true);
        const ideaUuid = await idea();
        const taskUuid = await task({ status: "assigned" });
        const calls = [() => startTask(taskUuid, "assigned"), () => link(taskUuid, ideaUuid)];
        if (first === "the link") calls.reverse();
        const results = await overlap(calls[0], { before: isOperation("Task", "update") }, calls[1]);
        expect(results).toEqual([{ value: expect.anything() }, { value: expect.anything() }]);
        expect(await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } })).toMatchObject({ status: "in_progress", ideaUuid });
        expect(await atStart(ideaUuid)).toBe(true);
      });

      it("a delete of the idea that the same call links", async () => {
        const ideaUuid = await idea({ featureBranchAtStart: true });
        const taskUuid = await task();
        const both = () => updateTask(taskUuid, { status: "in_progress", ideaUuid }, actorOf(w.person));
        const [deleted, refused] = await overlap(() => deleteIdea(ideaUuid), { after: isOperation("Task", "updateMany") }, both);
        expect(deleted).toEqual({ value: expect.anything() });
        expect(refused).toMatchObject({ error: { code: "NOT_FOUND" } });
        expect(await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } })).toMatchObject({ status: "open", ideaUuid: null });
      });

      // A claim locks its agent and the task, so it can overlap a call that already holds the project and the idea.
      it("a claim of the task by another agent", async () => {
        const next = await adminAgent(w);
        const claim = (taskUuid: string) => () => claimTask({
          taskUuid, companyUuid: w.companyUuid, assigneeType: "agent", assigneeUuid: next.actorUuid,
          assignedByType: "user", assignedByUuid: w.person.actorUuid,
        });
        const taskLock = ({ sql }: QueryCall) => /FROM "Task"[\s\S]*FOR UPDATE/.test(sql);
        const BOTH = [{ value: expect.anything() }, { value: expect.anything() }];

        const one = await setUp();
        const [started, refused] = await overlap(one.begin, { before: isOperation("Task", "update") }, claim(one.taskUuid));
        expect(started).toEqual({ value: expect.anything() });
        expect(refused).toMatchObject({ error: { name: "AlreadyClaimedError" } });
        expect(await one.taskRow()).toMatchObject({ status: "in_progress", assigneeUuid: agent.actorUuid });

        const two = await setUp();
        expect(await overlap(claim(two.taskUuid), { after: taskLock }, two.begin)).toEqual(BOTH);
        expect(await two.taskRow()).toMatchObject({ status: "in_progress", assigneeUuid: next.actorUuid });
        expect([await atStart(one.ideaUuid), await atStart(two.ideaUuid)]).toEqual([true, true]);

        const target = await w.newProject("target");
        const three = await setUp();
        const move = () => moveIdea(w.companyUuid, three.ideaUuid, target, w.person.actorUuid);
        expect(await overlap(claim(three.taskUuid), { after: taskLock }, move)).toEqual(BOTH);
        expect(await three.taskRow()).toMatchObject({ status: "assigned", projectUuid: target, assigneeUuid: next.actorUuid });
        expect(await atStart(three.ideaUuid)).toBeNull();
      });

      // The hand-off locks the agent that gets the task, not the one that loses it, so the two first meet at the idea.
      it.each(["the hand-off", "the delete"])("a delete of the agent that hands over the task and owns the idea, %s first", async (first) => {
        const next = await adminAgent(w);
        const { ideaUuid, taskUuid, begin, taskRow } = await setUp();
        await begin();
        await db.idea.update({ where: { uuid: ideaUuid }, data: { featureBranchAtStart: null } });
        const calls = [() => handoffTask({
          companyUuid: w.companyUuid, taskUuid, agentUuid: next.actorUuid, reason: "Over to you", auth: w.person,
          actor: { type: "user", uuid: w.person.actorUuid },
        }), () => deleteAgent(w.person, agent.actorUuid)];
        if (first === "the delete") calls.reverse();
        const results = await overlap(calls[0], { after: ideaLock }, calls[1]);
        const isHandedOff = first === "the hand-off";
        expect(results).toMatchObject([{ value: expect.anything() }, isHandedOff ? { value: expect.anything() } : { error: { code: "TASK_NOT_IN_PROGRESS" } }]);
        expect(await taskRow()).toMatchObject(isHandedOff ? { status: "assigned", assigneeUuid: next.actorUuid } : { status: "open", assigneeUuid: null });
        expect(await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } }))
          .toMatchObject({ assigneeUuid: null, featureBranchAtStart: isHandedOff ? true : null });
      });

      it("a change of the choice", async () => {
        const { ideaUuid, begin } = await setUp();
        const [started, refused] = await overlap(begin, { before: isOperation("Task", "update") }, () => choose(ideaUuid, false));
        expect(started).toEqual({ value: expect.anything() });
        expect(refused).toMatchObject({ error: FIXED });
        expect(await stored(ideaUuid)).toEqual({ useFeatureBranch: null, useFeatureBranchSetByType: null, featureBranchAtStart: true });
      });

      it("a person who confirms an agent's choice", async () => {
        const { ideaUuid, begin } = await setUp();
        await choose(ideaUuid, false, agent);
        state.auth = w.person;
        const confirm = () => updateIdeaAction({ ideaUuid, projectUuid: w.projectUuid, useFeatureBranch: false });
        const [started, refused] = await overlap(begin, { before: isOperation("Task", "update") }, confirm);
        expect(started).toEqual({ value: expect.anything() });
        // The page reads the idea again then, because this refusal does not say that work has started.
        expect(refused).toMatchObject({ value: { success: false, reason: "changedDuringSave" } });
        expect(await stored(ideaUuid)).toEqual({ useFeatureBranch: false, useFeatureBranchSetByType: "agent", featureBranchAtStart: false });
      });

      it("a person who confirms an agent's choice and changes the UI mark", async () => {
        const { ideaUuid, begin } = await setUp();
        await choose(ideaUuid, false, agent);
        const save = () => updateIdea(ideaUuid, w.companyUuid, { includesUi: true, useFeatureBranch: false }, actorOf(w.person));
        const [started, refused] = await overlap(begin, { before: isOperation("Task", "update") }, save);
        expect(started).toEqual({ value: expect.anything() });
        expect(refused).toMatchObject({ error: { status: 409, message: "Idea changed during update. Refresh and try again." } });
        expect((await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).includesUi).toBeNull();
      });
    });
  });

  describe("REST and MCP", () => {
    const tools = (auth: AgentAuthContext = agent) => mcpTools((server) => { registerPmTools(server, auth); registerPublicTools(server, auth); });
    const as = (auth: AuthContext) => { state.auth = auth; };

    it("lets only a person who manages the project change its default", async () => {
      const params = { uuid: w.projectUuid };
      const patch = (body: unknown) => callRoute(patchProjectRoute, params, body, "PATCH");
      const read = async () => (await callRoute(getProjectRoute, params, undefined, "GET")).body.data.featureBranchPerIdea;
      as(w.person);
      expect(await read()).toBe(false);
      expect(await patch({ featureBranchPerIdea: true })).toMatchObject({ status: 200, body: { data: { featureBranchPerIdea: true } } });
      expect(await patch({ featureBranchPerIdea: "yes" })).toMatchObject({ status: 422 });
      expect(await patch({ name: "Renamed" })).toMatchObject({ status: 200, body: { data: { featureBranchPerIdea: true } } });
      as(agent);
      expect(await patch({ featureBranchPerIdea: false })).toMatchObject({ status: 403 });
      expect(await read()).toBe(true);
      expect(JSON.parse((await tools().call("chorus_get_project", { projectUuid: w.projectUuid })).text)).toMatchObject({ featureBranchPerIdea: true });
    });

    describe("a new project", () => {
      const post = async () => (await callRoute(postProjectRoute, {}, { name: "New" })).body.data.uuid as string;
      const ways: [string, () => AuthContext, () => Promise<string>][] = [
        ["the New project dialog, which posts to the REST API as a person", () => w.person, post],
        ["the REST API, as an agent", () => agent, post],
        ["the server action", () => w.person, async () => {
          const result = await createProjectAction("New");
          return result.success ? result.data.uuid : "";
        }],
        ["the MCP tool", () => agent, async () =>
          JSON.parse((await mcpTools((server) => registerAdminTools(server, agent)).call("chorus_admin_create_project", { name: "New" })).text).uuid],
      ];

      it.each(ways)("starts with the option on through %s, and its ideas follow it until a person turns it off", async (_way, actor, create) => {
        const existing = await idea();
        as(actor());
        const projectUuid = await create();
        const value = async (uuid: string) => (await db.project.findUniqueOrThrow({ where: { uuid } })).featureBranchPerIdea;
        expect(await value(projectUuid)).toBe(true);
        const uuid = await idea({ projectUuid });
        expect(await branchOf(uuid)).toMatchObject({ enabled: true, source: "project" });

        as(w.person);
        expect(await callRoute(patchProjectRoute, { uuid: projectUuid }, { featureBranchPerIdea: false }, "PATCH")).toMatchObject({ status: 200 });
        expect(await branchOf(uuid)).toMatchObject({ enabled: false, source: "project" });
        expect(await value(w.projectUuid)).toBe(false);
        expect(await branchOf(existing)).toMatchObject({ enabled: false, source: "project" });
      });
    });

    it("saves the default from the settings form", async () => {
      const save = (featureBranchPerIdea?: boolean) => updateProjectWithAgentCwds({
        companyUuid: w.companyUuid, userUuid: w.person.actorUuid, projectUuid: w.projectUuid, name: "Saved", featureBranchPerIdea,
        agentCwds: { upserts: [], clears: [] }, auth: w.person,
      });
      const value = async () => (await db.project.findUniqueOrThrow({ where: { uuid: w.projectUuid } })).featureBranchPerIdea;
      await save(true);
      expect(await value()).toBe(true);
      await save();
      expect(await value()).toBe(true);
    });

    it("creates, reads and changes an idea's choice over REST", async () => {
      as(w.person);
      const create = (useFeatureBranch: unknown) => callRoute(postIdeaRoute, { uuid: w.projectUuid }, { title: "New", useFeatureBranch });
      expect(await create("yes")).toMatchObject({ status: 422 });
      const { uuid } = (await create(true)).body.data;
      const read = async () => (await callRoute(getIdeaRoute, { uuid }, undefined, "GET")).body.data.featureBranch;
      const patch = (useFeatureBranch: unknown) => callRoute(patchIdeaRoute, { uuid }, { useFeatureBranch }, "PATCH");
      expect(await read()).toEqual({ enabled: true, childDefault: null, source: "idea", theme: null, choice: true, setByType: "user", fixed: false });
      expect(await patch(1)).toMatchObject({ status: 422 });
      as(agent);
      expect(await patch(null)).toMatchObject({ status: 409 });
      as(w.person);
      expect(await patch(null)).toMatchObject({ status: 200 });
      expect(await read()).toMatchObject({ enabled: false, source: "project", choice: null });
      await startTask(await task({ ideaUuid: uuid }));
      expect(await patch(true)).toMatchObject({ status: 409, body: { error: { details: { reason: "feature_branch_fixed" } } } });

      const { ideas } = await listIdeas({ companyUuid: w.companyUuid, projectUuid: w.projectUuid, skip: 0, take: 10, viewer: w.person });
      expect(ideas[0]).not.toHaveProperty("featureBranch");
    });

    it("saves the choice from the idea's page, and says why it refuses", async () => {
      const uuid = await idea();
      const save = (useFeatureBranch: unknown) => updateIdeaAction({ ideaUuid: uuid, projectUuid: w.projectUuid, useFeatureBranch: useFeatureBranch as boolean });
      as(w.person);
      expect(await save("yes")).toEqual({ success: false, error: "Invalid arguments" });
      expect(await save(true)).toMatchObject({ success: true });
      expect(await stored(uuid)).toMatchObject({ useFeatureBranch: true, useFeatureBranchSetByType: "user" });
      expect(await save(null)).toMatchObject({ success: true });
      expect(await stored(uuid)).toMatchObject({ useFeatureBranch: null, useFeatureBranchSetByType: null });
      as(w.outsider);
      expect(await save(true)).toMatchObject({ success: false });
      as(w.person);
      await startTask(await task({ ideaUuid: uuid }));
      expect(await save(true)).toMatchObject({ success: false, reason: "featureBranchFixed" });
      expect(await stored(uuid)).toMatchObject({ useFeatureBranch: null, featureBranchAtStart: false });
    });

    it("creates, reads and changes an idea's choice over MCP, and changes nothing when it refuses", async () => {
      const { call } = tools();
      const { uuid } = JSON.parse((await call("chorus_pm_create_idea", { projectUuid: w.projectUuid, title: "New", useFeatureBranch: true })).text);
      const read = async () => JSON.parse((await call("chorus_get_idea", { ideaUuid: uuid })).text);
      expect((await read()).featureBranch).toMatchObject({ enabled: true, choice: true, setByType: "agent" });
      expect(await call("chorus_edit_idea", { ideaUuid: uuid, useFeatureBranch: null })).toMatchObject({ isError: false });
      expect((await read()).featureBranch).toMatchObject({ enabled: false, choice: null, setByType: null });

      const parentUuid = await theme();
      const refusedEdit = { ideaUuid: uuid, parentUuid, title: "Changed", useFeatureBranch: false };
      await choose(uuid, true);
      expect(await call("chorus_edit_idea", refusedEdit)).toMatchObject({ isError: true, text: expect.stringContaining("Ask a person") });
      expect(await read()).toMatchObject({ title: "New", parentUuid: null });
      await startTask(await task({ ideaUuid: uuid }));
      expect(await call("chorus_edit_idea", refusedEdit)).toMatchObject({ isError: true, text: expect.stringContaining("has started") });
      expect(await read()).toMatchObject({ title: "New", parentUuid: null, featureBranch: { choice: true, fixed: true } });
    });
  });
});

describe("feature branch migration", () => {
  it("leaves the option off and fixes only ideas with started work", async () => {
    const database = new PGlite();
    try {
      const migrations = await migrationSql();
      const own = migrations.findIndex(({ name }) => name.endsWith("_idea_feature_branch"));
      for (const { sql } of migrations.slice(0, own)) await database.exec(sql);
      const insert = (table: string, row: Record<string, unknown>) => {
        const columns = Object.keys(row);
        return database.query(
          `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
          Object.values(row),
        );
      };
      const now = new Date();
      const base = { companyUuid: "company", createdByUuid: "person", updatedAt: now };
      const newIdea = (uuid: string, projectUuid = "project") => insert("Idea", { ...base, uuid, projectUuid, title: uuid });
      const newTask = (status: string, over: Record<string, unknown>) =>
        insert("Task", { ...base, uuid: randomUUID(), projectUuid: "project", title: "task", status, ...over });
      const newProposal = (uuid: string, inputUuids: unknown, inputType = "idea") => insert("Proposal", {
        ...base, uuid, projectUuid: "project", title: uuid, inputType, inputUuids: JSON.stringify(inputUuids),
      });
      await insert("Project", { uuid: "project", companyUuid: "company", name: "Old", updatedAt: now });

      const started = ["proposal-in-progress", "proposal-second-input", "proposal-to-verify", "quick-done", "earlier",
        "task-reopened", "input-reopened", "linked-after-start", "forced-back"];
      const notStarted = ["design-only", "not-started", "assigned", "closed-quick", "elsewhere-input", "document-input",
        "design-reopened", "only-assigned"];
      for (const uuid of [...started, ...notStarted]) await newIdea(uuid, uuid === "elsewhere-input" ? "elsewhere" : "project");
      await newProposal("p1", ["proposal-in-progress", "proposal-second-input", "elsewhere-input"]);
      await newTask("in_progress", { proposalUuid: "p1" });
      await newProposal("p2", ["proposal-to-verify"]);
      await newTask("to_verify", { proposalUuid: "p2" });
      await newProposal("p3", ["design-only"]);
      await newTask("in_progress", { proposalUuid: "p3", isDesign: true });
      await newProposal("p4", ["document-input"], "document");
      await newTask("in_progress", { proposalUuid: "p4" });
      await newProposal("p5", "not a list");
      await newTask("in_progress", { proposalUuid: "p5" });
      await newTask("done", { ideaUuid: "quick-done" });
      await newTask("assigned", { ideaUuid: "assigned" });
      await newTask("closed", { ideaUuid: "closed-quick" });
      await insert("Activity", {
        uuid: randomUUID(), companyUuid: "company", projectUuid: "project", targetType: "idea", targetUuid: "earlier",
        action: "execution_started", actorType: "system", actorUuid: "",
      });

      // Only the task's own history says that these started.
      const withHistory = async (action: string, value: unknown, task: Record<string, unknown>, status = "assigned") => {
        const uuid = randomUUID();
        await newTask(status, { uuid, ...task });
        await insert("Activity", {
          uuid: randomUUID(), companyUuid: "company", projectUuid: "project", targetType: "task", targetUuid: uuid,
          action, value: value === null ? null : JSON.stringify(value), actorType: "system", actorUuid: "",
        });
      };
      await withHistory("status_changed", { status: "in_progress" }, { ideaUuid: "task-reopened" }, "open");
      await newProposal("p6", ["input-reopened"]);
      await withHistory("submitted", null, { proposalUuid: "p6" }, "closed");
      await withHistory("execution_started", { from: "assigned", to: "in_progress" }, { ideaUuid: "linked-after-start" });
      await withHistory("force_status_change", { from: "to_verify", to: "open" }, { ideaUuid: "forced-back" }, "open");
      await withHistory("submitted", null, { ideaUuid: "design-reopened", isDesign: true });
      await withHistory("assigned", { status: "assigned", note: "in_progress" }, { ideaUuid: "only-assigned" });

      for (const { sql } of migrations.slice(own)) await database.exec(sql);
      await insert("Project", { uuid: "new", companyUuid: "company", name: "New", updatedAt: now });

      const { rows } = await database.query<{ uuid: string; useFeatureBranch: null; featureBranchAtStart: boolean | null }>(
        `SELECT "uuid", "useFeatureBranch", "featureBranchAtStart" FROM "Idea"`,
      );
      expect(rows.every((row) => row.useFeatureBranch === null)).toBe(true);
      const withValue = (value: boolean | null) => rows.filter((row) => row.featureBranchAtStart === value).map((row) => row.uuid).sort();
      expect(withValue(false)).toEqual(started.sort());
      expect(withValue(null)).toEqual(notStarted.sort());
      expect((await database.query(`SELECT DISTINCT "featureBranchPerIdea" AS value FROM "Project"`)).rows).toEqual([{ value: false }]);
    } finally {
      await database.close();
    }
  }, 60_000);
});
