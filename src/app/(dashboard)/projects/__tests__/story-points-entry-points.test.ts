// Every call that saves the story points of a task or a task draft refuses a value that is not null or a number from 0 to 1000.
// Runs the real actions, routes, tools and services on an in-memory database.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../../generated/prisma/client";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../../../generated/prisma/client"));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { POST as createProposalRoute } from "@/app/api/projects/[uuid]/proposals/route";
import { POST as createTaskRoute } from "@/app/api/projects/[uuid]/tasks/route";
import { TASK_STORY_POINTS_ERROR } from "@/lib/task-story-points";
import { registerPmTools } from "@/mcp/tools/pm";
import { registerPublicTools } from "@/mcp/tools/public";
import { adminAgent, callRoute, createWorld, mcpTools, startDatabase, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import type { TaskDraft } from "@/services/proposal.service";
import { createTasksFromProposal } from "@/services/task.service";
import type { AgentAuthContext } from "@/types/auth";
import { createScheduledTaskInTx } from "@/services/scheduled-task.service";
import { createProposalAction } from "../[uuid]/proposals/actions";
import { addTaskDraftAction, approveProposalAction, submitProposalAction, updateTaskDraftAction } from "../[uuid]/proposals/[proposalUuid]/actions";
import { createTaskAction, updateTaskFieldsAction } from "../[uuid]/tasks/[taskUuid]/actions";

let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;
let world: World;
let agent: AgentAuthContext;
let tools: ReturnType<typeof mcpTools>;
let ideaUuid: string;
let proposalUuid: string; // holds task draft t1 ("Build"), stored with 3 story points
let taskUuid: string; // "Existing", stored with 3 story points

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
  world = await createWorld(db);
  state.auth = world.person;
  agent = await adminAgent(world);
  tools = mcpTools((server) => {
    registerPublicTools(server, agent);
    registerPmTools(server, agent);
  });
}, 60_000);
afterAll(() => stop?.());
beforeEach(async () => {
  await db.task.deleteMany({ where: { companyUuid: world.companyUuid } });
  await db.proposal.deleteMany({ where: { companyUuid: world.companyUuid } });
  ideaUuid = await world.newIdea({ includesUi: false });
  await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "user", assigneeUuid: world.person.actorUuid } });
  proposalUuid = await world.newProposal([ideaUuid]);
  await storeDraftPoints(3);
  taskUuid = (await db.task.create({ data: {
    companyUuid: world.companyUuid, projectUuid: world.projectUuid, title: "Existing", storyPoints: 3, createdByUuid: world.person.actorUuid,
  } })).uuid;
});

const criteria = [{ description: "works" }];
const draftsOf = async (uuid = proposalUuid) => (await db.proposal.findUniqueOrThrow({ where: { uuid } })).taskDrafts as unknown as TaskDraft[];
const storeDraftPoints = async (storyPoints: unknown) => db.proposal.update({
  where: { uuid: proposalUuid }, data: { taskDrafts: (await draftsOf()).map((draft) => ({ ...draft, storyPoints })) as never },
});
/** Everything a refused call must leave as it was. */
const saved = async () => ({
  tasks: await db.task.findMany({ where: { companyUuid: world.companyUuid }, orderBy: { id: "asc" }, select: { title: true, storyPoints: true } }),
  proposals: await db.proposal.findMany({ where: { companyUuid: world.companyUuid }, orderBy: { id: "asc" }, select: { title: true, taskDrafts: true } }),
});
const newProposal = (storyPoints: unknown) => ({
  title: "New", inputType: "idea" as const, inputUuids: [ideaUuid], taskDrafts: [{ title: "Draft", storyPoints, acceptanceCriteriaItems: criteria }],
});

type EntryPoint = {
  /** Saves the story points and returns the stored value, or the refusal text. */
  save: (storyPoints: unknown) => Promise<{ refusal: string } | { stored: unknown }>;
  /** The tool's input schema refuses a value that is not a number before this check runs, so that case is left out. */
  schemaChecksType?: true;
};
const newestTask = async () => (await db.task.findFirstOrThrow({ where: { companyUuid: world.companyUuid }, orderBy: { id: "desc" } })).storyPoints;
const existingTask = async () => (await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } })).storyPoints;
const draft = async (index: number, uuid = proposalUuid) => (await draftsOf(uuid))[index].storyPoints;
const newestProposal = async () => (await db.proposal.findFirstOrThrow({ where: { companyUuid: world.companyUuid }, orderBy: { id: "desc" } })).uuid;
const action = async (result: { success: boolean; error?: string }, stored: () => Promise<unknown>) =>
  result.success ? { stored: await stored() } : { refusal: result.error ?? "" };
const rest = async (handler: unknown, input: unknown, stored: (data: { uuid: string }) => Promise<unknown>) => {
  const { status, body } = await callRoute(handler, { uuid: world.projectUuid }, input);
  if (status === 200) return { stored: await stored(body.data) };
  expect({ status, details: body.error.details }).toEqual({ status: 422, details: { storyPoints: TASK_STORY_POINTS_ERROR } });
  return { refusal: body.error.details.storyPoints };
};
const tool = async (name: string, input: Record<string, unknown>, stored: () => Promise<unknown>) => {
  // The MCP server answers an error that a tool lets through as an error result with its message.
  const { isError, text } = await tools.call(name, input).catch((error: Error) => ({ isError: true, text: error.message }));
  return isError ? { refusal: text } : { stored: await stored() };
};

const entryPoints: Record<string, EntryPoint> = {
  "dashboard: create a task": {
    save: async (storyPoints) => action(await createTaskAction({ projectUuid: world.projectUuid, title: "New", storyPoints: storyPoints as number }), newestTask),
  },
  "dashboard: create a task with criteria": {
    save: async (storyPoints) => action(
      await createTaskAction({ projectUuid: world.projectUuid, title: "New", storyPoints: storyPoints as number, acceptanceCriteriaItems: criteria }), newestTask,
    ),
  },
  "dashboard: edit a task": {
    save: async (storyPoints) => action(
      await updateTaskFieldsAction({ taskUuid, projectUuid: world.projectUuid, storyPoints: storyPoints as number }), existingTask,
    ),
  },
  "dashboard: add a task draft": {
    save: async (storyPoints) => action(
      await addTaskDraftAction(proposalUuid, { title: "Draft", storyPoints: storyPoints as number, acceptanceCriteriaItems: criteria }), () => draft(1),
    ),
  },
  "dashboard: edit a task draft": {
    save: async (storyPoints) => action(await updateTaskDraftAction(proposalUuid, "t1", { storyPoints: storyPoints as number }), () => draft(0)),
  },
  "dashboard: create a proposal with a task draft": {
    save: async (storyPoints) => action(
      await createProposalAction(world.projectUuid, newProposal(storyPoints) as never), async () => draft(0, await newestProposal()),
    ),
  },
  "REST: create a task": {
    save: (storyPoints) => rest(createTaskRoute, { title: "New", storyPoints }, newestTask),
  },
  "REST: create a proposal with a task draft": {
    save: (storyPoints) => rest(createProposalRoute, newProposal(storyPoints), ({ uuid }) => draft(0, uuid)),
  },
  "MCP: chorus_create_tasks": {
    schemaChecksType: true,
    save: (storyPoints) => tool(
      "chorus_create_tasks", { projectUuid: world.projectUuid, tasks: [{ title: "New", storyPoints, acceptanceCriteriaItems: criteria }] }, newestTask,
    ),
  },
  "MCP: chorus_update_task": {
    schemaChecksType: true,
    save: (storyPoints) => tool("chorus_update_task", { taskUuid, storyPoints }, existingTask),
  },
  "MCP: chorus_pm_add_task_draft": {
    schemaChecksType: true,
    save: (storyPoints) => tool(
      "chorus_pm_add_task_draft", { proposalUuid, title: "Draft", storyPoints, acceptanceCriteriaItems: criteria }, () => draft(1),
    ),
  },
  "MCP: chorus_pm_update_task_draft": {
    schemaChecksType: true,
    save: (storyPoints) => tool("chorus_pm_update_task_draft", { proposalUuid, draftUuid: "t1", storyPoints }, () => draft(0)),
  },
};

const refusedCases = Object.entries(entryPoints).flatMap(([name, { save, schemaChecksType }]) =>
  [-1, 1000.5, ...(schemaChecksType ? [] : ["5"])].map((storyPoints) => ({ name, save, storyPoints })));
const savedCases = Object.entries(entryPoints).flatMap(([name, { save }]) => [0, 0.5, 1000].map((storyPoints) => ({ name, save, storyPoints })));

it.each(refusedCases)("$name refuses story points $storyPoints and saves nothing", async ({ save, storyPoints }) => {
  const before = await saved();
  expect(await save(storyPoints)).toEqual({ refusal: expect.stringContaining(TASK_STORY_POINTS_ERROR) });
  expect(await saved()).toEqual(before);
});

it.each(savedCases)("$name saves story points $storyPoints", async ({ save, storyPoints }) => {
  expect(await save(storyPoints)).toEqual({ stored: storyPoints });
});

describe("approving a proposal", () => {
  it.each([
    ["0", 0, 0],
    ["no value", undefined, null],
    ["an empty text", "", null],
  ])("makes the task of a draft that stores %s", async (_name, stored, expected) => {
    await storeDraftPoints(stored);
    expect(await submitProposalAction(proposalUuid)).toEqual({ success: true });
    expect(await approveProposalAction(proposalUuid)).toEqual({ success: true });
    expect(await db.task.findMany({ where: { proposalUuid }, select: { storyPoints: true } })).toEqual([{ storyPoints: expected }]);
  });

  it("keeps 0 and no value apart in createTasksFromProposal too", async () => {
    const { tasks } = await createTasksFromProposal(
      world.companyUuid, world.projectUuid, proposalUuid, world.person.actorUuid, [{ title: "Zero", storyPoints: 0 }, { title: "None" }],
    );
    expect(tasks.map((task) => [task.title, task.storyPoints])).toEqual([["Zero", 0], ["None", null]]);
  });
});

describe("a task draft's story points in the dashboard", () => {
  it("are cleared by null: the draft then stores no value, and its task gets none", async () => {
    expect(await updateTaskDraftAction(proposalUuid, "t1", { storyPoints: null })).toMatchObject({ success: true });
    expect(await draftsOf()).toEqual([{ uuid: "t1", title: "Build", description: "d", acceptanceCriteriaItems: [{ description: "works" }] }]);
    expect(await submitProposalAction(proposalUuid)).toEqual({ success: true });
    expect(await approveProposalAction(proposalUuid)).toEqual({ success: true });
    expect(await db.task.findMany({ where: { proposalUuid }, select: { storyPoints: true } })).toEqual([{ storyPoints: null }]);
  });

  it("stay as stored when a save does not send them", async () => {
    expect(await updateTaskDraftAction(proposalUuid, "t1", { title: "Renamed", priority: "high" })).toMatchObject({ success: true });
    expect(await draftsOf()).toMatchObject([{ uuid: "t1", title: "Renamed", storyPoints: 3 }]);
  });

  it("are cleared by null while the other fields of the same save are stored", async () => {
    expect(await updateTaskDraftAction(proposalUuid, "t1", { title: "Renamed", storyPoints: null })).toMatchObject({ success: true });
    expect(await draftsOf()).toEqual([{ uuid: "t1", title: "Renamed", description: "d", acceptanceCriteriaItems: [{ description: "works" }] }]);
  });
});

describe("a task draft's description in the dashboard", () => {
  it("is cleared by null: the draft then stores none, and its task gets none", async () => {
    expect(await updateTaskDraftAction(proposalUuid, "t1", { description: null })).toMatchObject({ success: true });
    expect(await draftsOf()).toEqual([{ uuid: "t1", title: "Build", storyPoints: 3, acceptanceCriteriaItems: [{ description: "works" }] }]);
    expect(await submitProposalAction(proposalUuid)).toEqual({ success: true });
    expect(await approveProposalAction(proposalUuid)).toEqual({ success: true });
    expect(await db.task.findMany({ where: { proposalUuid }, select: { description: true } })).toEqual([{ description: null }]);
  });

  it("stays as stored when a save does not send it", async () => {
    expect(await updateTaskDraftAction(proposalUuid, "t1", { title: "Renamed", priority: "high" })).toMatchObject({ success: true });
    expect(await draftsOf()).toMatchObject([{ uuid: "t1", title: "Renamed", description: "d" }]);
  });

  it("is cleared together with the story points of the same save", async () => {
    expect(await updateTaskDraftAction(proposalUuid, "t1", { title: "Renamed", description: null, storyPoints: null })).toMatchObject({ success: true });
    expect(await draftsOf()).toEqual([{ uuid: "t1", title: "Renamed", acceptanceCriteriaItems: [{ description: "works" }] }]);
  });

  it("is stored when a save sends a text", async () => {
    expect(await updateTaskDraftAction(proposalUuid, "t1", { description: "new text" })).toMatchObject({ success: true });
    expect(await draftsOf()).toMatchObject([{ uuid: "t1", description: "new text", storyPoints: 3 }]);
  });
});

describe("a value that is already stored", () => {
  it("stays on a task whose other fields are edited", async () => {
    await db.task.update({ where: { uuid: taskUuid }, data: { storyPoints: 5000 } });
    expect(await updateTaskFieldsAction({ taskUuid, projectUuid: world.projectUuid, title: "Renamed" })).toEqual({ success: true });
    expect(await db.task.findUniqueOrThrow({ where: { uuid: taskUuid }, select: { title: true, storyPoints: true } }))
      .toEqual({ title: "Renamed", storyPoints: 5000 });
  });

  it("stays on a task draft whose other fields are edited, and approval still makes the task", async () => {
    await storeDraftPoints(5000);
    expect(await updateTaskDraftAction(proposalUuid, "t1", { title: "Renamed" })).toMatchObject({ success: true });
    expect(await draftsOf()).toMatchObject([{ uuid: "t1", title: "Renamed", storyPoints: 5000 }]);
    expect(await submitProposalAction(proposalUuid)).toEqual({ success: true });
    expect(await approveProposalAction(proposalUuid)).toEqual({ success: true });
    expect(await db.task.findMany({ where: { proposalUuid }, select: { title: true, storyPoints: true } }))
      .toEqual([{ title: "Renamed", storyPoints: 5000 }]);
  });

  it("still becomes a task when a scheduled run saves its stored template", async () => {
    const schedule = {
      uuid: randomUUID(), companyUuid: world.companyUuid, projectUuid: world.projectUuid, assigneeUuid: agent.actorUuid,
      createdByType: "user", createdByUuid: world.person.actorUuid, timezone: "UTC",
      template: { title: "Scheduled", storyPoints: 5000, acceptanceCriteriaItems: criteria },
    };
    const { taskUuid: made } = await db.$transaction((tx) => createScheduledTaskInTx(tx as never, schedule, new Date(), { scheduleName: "Nightly" }));
    expect((await db.task.findUniqueOrThrow({ where: { uuid: made } })).storyPoints).toBe(5000);
  });
});
