/**
 * Saving an idea or a task from an edit form, on a real PostgreSQL. Use ONLY an isolated test database
 * with the current schema:
 * RESEARCH_DATABASE_URL=postgresql://postgres@127.0.0.1:5461/postgres \
 * pnpm exec vitest run src/__tests__/integration/edit-form-save.database.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../../generated/prisma/client";
import { computeEffectivePermissions } from "@/lib/authz/permissions";
import type { AgentAuthContext, UserAuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  getAuthContext: async () => state.auth,
}));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("@/lib/event-bus", () => ({
  eventBus: { emit: vi.fn(), emitChange: vi.fn(), on: vi.fn(), off: vi.fn() },
  controlEventName: (id: string) => `control:${id}`,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { PATCH as patchIdea } from "@/app/api/ideas/[uuid]/route";
import { PATCH as patchTask } from "@/app/api/tasks/[uuid]/route";
import { updateIdeaAction } from "@/app/(dashboard)/projects/[uuid]/ideas/actions";
import { updateTaskFieldsAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { buildMentionMarker } from "@/lib/mention-format";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPmTools } from "@/mcp/tools/pm";
import { registerPublicTools } from "@/mcp/tools/public";
import { callRoute, mcpTools } from "@/services/design-plugins/__tests__/design-database-kit";
import { getTask, markAcceptanceCriteria, reportCriteriaSelfCheck, updateTask } from "@/services/task.service";

const url = process.env.RESEARCH_DATABASE_URL;
const CHANGED = { success: false, reason: "changedSinceLoaded" };

// A row lock and a rollback need the real database.
describe.skipIf(!url)("saving an edit form — real PostgreSQL", () => {
  let db: PrismaClient;
  let pool: pg.Pool;
  let companyUuid: string;
  let projectUuid: string;
  let person: UserAuthContext;
  let agent: AgentAuthContext;
  let first: string;
  let second: string;

  const mention = (uuid: string) => buildMentionMarker("Bot", "agent", uuid);
  const tools = () => mcpTools((server) => {
    for (const register of [registerPublicTools, registerPmTools, registerDeveloperTools]) register(server, agent);
  });

  /** How often an agent was told about a mention. Mentions are delivered after the save returns. */
  const mentionsOf = async (uuid: string) => ({
    mentions: await db.mention.count({ where: { mentionedUuid: uuid } }),
    notifications: await db.notification.count({ where: { recipientUuid: uuid, action: "mentioned" } }),
  });
  const delivered = (uuid: string) =>
    vi.waitFor(async () => expect(await mentionsOf(uuid)).toEqual({ mentions: 1, notifications: 1 }), { timeout: 3000, interval: 20 });
  const notDelivered = async (uuid: string) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await mentionsOf(uuid)).toEqual({ mentions: 0, notifications: 0 });
  };
  const activities = (targetUuid: string) => db.activity.count({ where: { targetUuid } });

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: url });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
  });
  afterAll(async () => { await db.$disconnect(); await pool.end(); });

  beforeEach(async () => {
    state.db = db;
    companyUuid = (await db.company.create({ data: { name: `Edits ${randomUUID()}` } })).uuid;
    person = {
      type: "user", companyUuid,
      actorUuid: (await db.user.create({ data: { companyUuid, oidcSub: randomUUID() } })).uuid,
    } as UserAuthContext;
    state.auth = person;
    projectUuid = (await db.project.create({ data: { companyUuid, name: "P" } })).uuid;
    const newAgent = async () =>
      (await db.agent.create({ data: { companyUuid, name: `Agent ${randomUUID()}`, ownerUuid: person.actorUuid, roles: ["admin_agent"] } })).uuid;
    [first, second] = [await newAgent(), await newAgent()];
    const editor = await newAgent();
    agent = {
      type: "agent", companyUuid, actorUuid: editor, ownerUuid: person.actorUuid, agentName: "Editor",
      roles: ["admin_agent"], permissions: [...computeEffectivePermissions(["admin_agent"], [])],
    };
  });

  // Undelivered notifications would be picked up by other suites that share the database.
  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    await db.activity.deleteMany({ where: { companyUuid } });
  });

  describe("an idea", () => {
    const newIdea = async (content: string | null, extra = {}) =>
      (await db.idea.create({ data: { companyUuid, projectUuid, title: "Idea", content, createdByUuid: person.actorUuid, ...extra } })).uuid;
    const stored = (uuid: string) => db.idea.findUniqueOrThrow({ where: { uuid }, select: { title: true, content: true, isContainer: true } });
    const save = (ideaUuid: string, input: object) => updateIdeaAction({ ideaUuid, projectUuid, ...input } as Parameters<typeof updateIdeaAction>[0]);

    it("is not saved when its text changed after the form loaded it, and sends no mention", async () => {
      const loaded = { title: "Idea", content: `Ask ${mention(first)}` };
      const idea = await newIdea(loaded.content);
      await db.idea.update({ where: { uuid: idea }, data: { content: "Ask nobody" } });

      expect(await save(idea, { title: "Mine", content: `${loaded.content} today`, loaded })).toMatchObject(CHANGED);

      expect(await stored(idea)).toMatchObject({ title: "Idea", content: "Ask nobody" });
      await notDelivered(first);
      expect(await activities(idea)).toBe(0);
    });

    it("is not saved when its title changed after the form loaded it", async () => {
      const loaded = { title: "Idea", content: "Text" };
      const idea = await newIdea(loaded.content);
      await db.idea.update({ where: { uuid: idea }, data: { title: "Theirs" } });

      expect(await save(idea, { title: "Mine", content: "My text", loaded })).toMatchObject(CHANGED);

      expect(await stored(idea)).toMatchObject({ title: "Theirs", content: "Text" });
    });

    it("keeps a text that changed in the meantime when only the title is saved", async () => {
      const loaded = { title: "Idea", content: `Ask ${mention(first)}` };
      const idea = await newIdea(loaded.content);
      await db.idea.update({ where: { uuid: idea }, data: { content: "Ask nobody" } });

      expect(await save(idea, { title: "Mine", loaded })).toMatchObject({ success: true });

      expect(await stored(idea)).toMatchObject({ title: "Mine", content: "Ask nobody" });
      await notDelivered(first);
    });

    it("keeps the title and the text when only the theme switch is saved", async () => {
      const idea = await newIdea("Text");

      expect(await save(idea, { isContainer: true })).toMatchObject({ success: true });

      expect(await stored(idea)).toEqual({ title: "Idea", content: "Text", isContainer: true });
      expect(await activities(idea)).toBe(0);
    });

    it("is saved when nothing changed in the meantime, and tells only the agent the edit added", async () => {
      const loaded = { title: "Idea", content: `Ask ${mention(first)}` };
      const idea = await newIdea(loaded.content);

      expect(await save(idea, { content: `${loaded.content} and ${mention(second)}`, loaded })).toMatchObject({ success: true });

      expect((await stored(idea)).content).toBe(`${loaded.content} and ${mention(second)}`);
      await delivered(second);
      expect(await mentionsOf(first)).toEqual({ mentions: 0, notifications: 0 });
    });

    it("is saved when the idea had no text, and after an update that left the text alone", async () => {
      const idea = await newIdea(null);
      await db.idea.update({ where: { uuid: idea }, data: { status: "elaborating", assigneeType: "agent", assigneeUuid: first } });

      expect(await save(idea, { content: "Text", loaded: { title: "Idea", content: null } })).toMatchObject({ success: true });

      expect((await stored(idea)).content).toBe("Text");
    });

    it("is saved as before through the API and the edit tool, which load no version", async () => {
      const idea = await newIdea("Old", { createdByUuid: agent.actorUuid });

      expect((await callRoute(patchIdea, { uuid: idea }, { content: "From the API" }, "PATCH")).status).toBe(200);
      expect((await stored(idea)).content).toBe("From the API");

      expect(await tools().call("chorus_edit_idea", { ideaUuid: idea, content: "From the tool" })).toMatchObject({ isError: false });
      expect((await stored(idea)).content).toBe("From the tool");
    });
  });

  describe("a task", () => {
    const newTask = async (extra = {}) => (await db.task.create({ data: {
      companyUuid, projectUuid, title: "Task", description: "Text", createdByUuid: person.actorUuid,
      acceptanceCriteriaItems: { create: [{ description: "builds", sortOrder: 0 }, { description: "works", sortOrder: 1 }] },
      ...extra,
    } })).uuid;
    const stored = (uuid: string) => db.task.findUniqueOrThrow({
      where: { uuid },
      select: {
        title: true, description: true, status: true, priority: true,
        acceptanceCriteriaItems: { orderBy: { sortOrder: "asc" }, select: { description: true, required: true, status: true, devStatus: true, evidence: true } },
        dependsOn: { select: { dependsOnUuid: true } },
      },
    });
    /** What the edit form holds after it loaded the task. */
    const load = async (uuid: string) => {
      const task = (await getTask(companyUuid, uuid, person))!;
      return {
        title: task.title,
        description: task.description,
        criteria: task.acceptanceCriteriaItems.map(({ uuid, description, required, status, devStatus, markedAt, devMarkedAt }) => (
          { uuid, description, required, status, devStatus, markedAt, devMarkedAt })),
      };
    };
    const save = (taskUuid: string, input: object) =>
      updateTaskFieldsAction({ taskUuid, projectUuid, ...input } as Parameters<typeof updateTaskFieldsAction>[0]);
    const criteria = [{ description: "builds" }, { description: "works on a phone" }];
    const unchanged = [{ description: "builds" }, { description: "works" }];

    /** The database client, changing the task's status after the save has read the task and before it locks it. */
    const statusChangesAfterRead = (uuid: string, status: string) => {
      let changed = false;
      return db.$extends({ query: { task: { findUnique: async ({ args, query }) => {
        if (!changed) {
          changed = true;
          await db.task.update({ where: { uuid }, data: { status } });
        }
        return query(args);
      } } } });
    };
    /** The database client, failing when the criteria are saved. */
    const failingCriteria = () => db.$extends({ query: { acceptanceCriterion: { createMany: async () => {
      throw new Error("criteria could not be saved");
    } } } });

    it("is not saved when its text changed after the form loaded it, and sends no mention", async () => {
      const task = await newTask({ description: `Ask ${mention(first)}` });
      const loaded = await load(task);
      await db.task.update({ where: { uuid: task }, data: { description: "Ask nobody" } });

      expect(await save(task, { title: "Mine", description: `${loaded.description} today`, priority: "high", loaded })).toMatchObject(CHANGED);

      expect(await stored(task)).toMatchObject({ title: "Task", description: "Ask nobody", priority: "medium" });
      await notDelivered(first);
    });

    it("is not saved when its title changed after the form loaded it", async () => {
      const task = await newTask();
      const loaded = await load(task);
      await db.task.update({ where: { uuid: task }, data: { title: "Theirs" } });

      expect(await save(task, { title: "Mine", description: "My text", loaded })).toMatchObject(CHANGED);

      expect(await stored(task)).toMatchObject({ title: "Theirs", description: "Text" });
    });

    it.each([
      ["a criterion was verified", async (task: string, [{ uuid }]: { uuid: string }[]) => {
        await markAcceptanceCriteria(companyUuid, task, [{ uuid, status: "passed", evidence: "seen" }], person);
      }, [{ description: "builds", status: "passed", evidence: "seen" }, { description: "works", status: "pending" }]],
      ["a criterion was self-checked", async (task: string, [, { uuid }]: { uuid: string }[]) => {
        await reportCriteriaSelfCheck(companyUuid, task, [{ uuid, devStatus: "failed" }], agent);
      }, [{ description: "builds", devStatus: "pending" }, { description: "works", devStatus: "failed" }]],
      ["the criteria were replaced", async (task: string) => {
        await updateTask(task, {}, undefined, undefined, { criteria: [{ description: "theirs" }] });
      }, [{ description: "theirs" }]],
      ["a criterion's description was changed in place", async (_task: string, [{ uuid }]: { uuid: string }[]) => {
        await db.acceptanceCriterion.update({ where: { uuid }, data: { description: "theirs" } });
      }, [{ description: "theirs" }, { description: "works" }]],
      ["a criterion's required flag was changed in place", async (_task: string, [{ uuid }]: { uuid: string }[]) => {
        await db.acceptanceCriterion.update({ where: { uuid }, data: { required: false } });
      }, [{ description: "builds", required: false }, { description: "works", required: true }]],
    ])("does not replace its criteria when %s after the form loaded them", async (_name, change, kept) => {
      const task = await newTask();
      const loaded = await load(task);
      await change(task, loaded.criteria);

      expect(await save(task, { title: "Mine", acceptanceCriteriaItems: criteria, loaded })).toMatchObject(CHANGED);

      const after = await stored(task);
      expect(after.title).toBe("Task");
      expect(after.acceptanceCriteriaItems).toMatchObject(kept);
      expect(after.acceptanceCriteriaItems).toHaveLength(kept.length);
    });

    it("keeps a text and criteria that changed in the meantime when only other fields are saved", async () => {
      const task = await newTask({ description: `Ask ${mention(first)}` });
      const loaded = await load(task);
      await db.task.update({ where: { uuid: task }, data: { description: "Ask nobody" } });
      await markAcceptanceCriteria(companyUuid, task, [{ uuid: loaded.criteria[0].uuid, status: "passed" }], person);

      expect(await save(task, { title: "Mine", priority: "high", loaded })).toMatchObject({ success: true });

      expect(await stored(task)).toMatchObject({
        title: "Mine", description: "Ask nobody", priority: "high",
        acceptanceCriteriaItems: [{ description: "builds", status: "passed" }, { description: "works", status: "pending" }],
      });
      await notDelivered(first);
    });

    it("saves nothing from the form when its criteria are refused", async () => {
      const task = await newTask({ status: "to_verify" });
      const loaded = await load(task);
      state.db = statusChangesAfterRead(task, "in_progress");

      const result = await save(task, { title: "Mine", description: `Ask ${mention(first)}`, priority: "high", acceptanceCriteriaItems: criteria, loaded });

      expect(result).toMatchObject({ success: false });
      expect(await stored(task)).toMatchObject({ title: "Task", description: "Text", priority: "medium", acceptanceCriteriaItems: unchanged });
      await notDelivered(first);
    });

    it("saves nothing from the form when its criteria can't be saved", async () => {
      const task = await newTask();
      state.db = failingCriteria();

      const result = await save(task, { title: "Mine", description: `Ask ${mention(first)}`, acceptanceCriteriaItems: criteria, loaded: await load(task) });

      expect(result).toMatchObject({ success: false });
      expect(await stored(task)).toMatchObject({ title: "Task", description: "Text", acceptanceCriteriaItems: unchanged });
      await notDelivered(first);
    });

    describe("through chorus_update_task", () => {
      const assigned = () => newTask({ status: "assigned", assigneeType: "agent", assigneeUuid: agent.actorUuid });
      const call = async (task: string, extra = {}) => tools().call("chorus_update_task", {
        taskUuid: task, title: "Mine", description: `Ask ${mention(first)}`, status: "in_progress",
        addDependsOn: [await newTask({ status: "done" })], acceptanceCriteriaItems: criteria, ...extra,
      });
      const nothingSaved = async (task: string, status: string) => {
        expect(await stored(task)).toMatchObject({ title: "Task", description: "Text", status, acceptanceCriteriaItems: unchanged, dependsOn: [] });
        await notDelivered(first);
        expect(await activities(task)).toBe(0);
      };

      it("saves nothing when the criteria are refused", async () => {
        const task = await assigned();
        state.db = statusChangesAfterRead(task, "open");

        expect(await call(task, { status: undefined })).toMatchObject({ isError: true });

        await nothingSaved(task, "open");
      });

      it("saves nothing when the criteria can't be saved", async () => {
        const task = await assigned();
        state.db = failingCriteria();

        await expect(call(task)).rejects.toThrow("criteria could not be saved");

        await nothingSaved(task, "assigned");
      });

      it("saves the fields, the status, the criteria and the dependencies of one call", async () => {
        const task = await assigned();

        expect(await call(task)).toMatchObject({ isError: false });

        const after = await stored(task);
        expect(after).toMatchObject({
          title: "Mine", status: "in_progress",
          acceptanceCriteriaItems: [{ description: "builds" }, { description: "works on a phone" }],
        });
        expect(after.dependsOn).toHaveLength(1);
        await delivered(first);
        expect(await db.activity.count({ where: { targetUuid: task, action: "status_changed" } })).toBe(1);
      });

      it("replaces only the criteria, without a loaded version", async () => {
        const task = await newTask();
        const before = await db.task.findUniqueOrThrow({ where: { uuid: task }, select: { updatedAt: true } });

        expect(await tools().call("chorus_update_task", { taskUuid: task, acceptanceCriteriaItems: criteria })).toMatchObject({ isError: false });

        expect((await stored(task)).acceptanceCriteriaItems).toMatchObject([{ description: "builds" }, { description: "works on a phone" }]);
        expect(await db.task.findUniqueOrThrow({ where: { uuid: task }, select: { updatedAt: true } })).toEqual(before);
      });
    });

    it("is saved when nothing changed in the meantime, and tells only the agent the edit added", async () => {
      const task = await newTask({ description: `Ask ${mention(first)}` });
      const loaded = await load(task);

      const description = `${loaded.description} and ${mention(second)}`;
      expect(await save(task, { description, acceptanceCriteriaItems: criteria, loaded })).toMatchObject({ success: true });

      expect(await stored(task)).toMatchObject({
        title: "Task", description, acceptanceCriteriaItems: [{ description: "builds" }, { description: "works on a phone" }],
      });
      await delivered(second);
      expect(await mentionsOf(first)).toEqual({ mentions: 0, notifications: 0 });
    });

    it("is saved after an update that left the text and the criteria alone", async () => {
      const task = await newTask({ description: null });
      const loaded = await load(task);
      await db.task.update({ where: { uuid: task }, data: { status: "assigned", assigneeType: "agent", assigneeUuid: first, priority: "low" } });

      expect(await save(task, { title: "Mine", description: "My text", acceptanceCriteriaItems: criteria, loaded })).toMatchObject({ success: true });

      expect(await stored(task)).toMatchObject({
        title: "Mine", description: "My text", status: "assigned", priority: "low",
        acceptanceCriteriaItems: [{ description: "builds" }, { description: "works on a phone" }],
      });
    });

    it("is saved as before through the API, the update tool and a form call, which load no version", async () => {
      const task = await newTask();

      expect((await callRoute(patchTask, { uuid: task }, { description: "From the API" }, "PATCH")).status).toBe(200);
      expect((await stored(task)).description).toBe("From the API");

      expect(await tools().call("chorus_update_task", { taskUuid: task, description: "From the tool" })).toMatchObject({ isError: false });
      expect((await stored(task)).description).toBe("From the tool");

      expect(await save(task, { title: "Task", description: "From a call", acceptanceCriteriaItems: criteria })).toMatchObject({ success: true });
      expect(await stored(task)).toMatchObject({
        description: "From a call", acceptanceCriteriaItems: [{ description: "builds" }, { description: "works on a phone" }],
      });
    });
  });
});
