// A task or proposal call that sends a value of the wrong type is refused with a 4xx, and nothing is saved.
// Runs the real routes, actions and services on an in-memory database.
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
import { PATCH as updateTaskRoute } from "@/app/api/tasks/[uuid]/route";
import { ACCEPTANCE_CRITERIA_SHAPE_MESSAGE } from "@/lib/acceptance-criteria";
import { TASK_STORY_POINTS_ERROR } from "@/lib/task-story-points";
import { callRoute, createWorld, startDatabase, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import { validateProposal } from "@/services/proposal.service";
import { createTaskBatch, updateTask } from "@/services/task.service";
import { createProposalAction } from "../[uuid]/proposals/actions";
import {
  addDocumentDraftAction, addTaskDraftAction, submitProposalAction, updateDocumentDraftAction, updateTaskDraftAction,
} from "../[uuid]/proposals/[proposalUuid]/actions";
import { createTaskAction, updateTaskFieldsAction } from "../[uuid]/tasks/[taskUuid]/actions";

let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;
let world: World;
let ideaUuid: string;
let taskUuid: string; // "Existing", with the criterion "works"

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
  world = await createWorld(db);
  state.auth = world.person;
}, 60_000);
afterAll(() => stop?.());
beforeEach(async () => {
  await db.task.deleteMany({ where: { companyUuid: world.companyUuid } });
  await db.proposal.deleteMany({ where: { companyUuid: world.companyUuid } });
  ideaUuid = await world.newIdea({ includesUi: false });
  await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "user", assigneeUuid: world.person.actorUuid } });
  taskUuid = (await db.task.create({ data: {
    companyUuid: world.companyUuid, projectUuid: world.projectUuid, title: "Existing", createdByUuid: world.person.actorUuid,
    acceptanceCriteriaItems: { create: [{ description: "works", required: true, sortOrder: 0 }] },
  } })).uuid;
});

/** Every task and proposal row, with its criteria and the time of its last change. */
const saved = async () => ({
  tasks: await db.task.findMany({
    where: { companyUuid: world.companyUuid }, orderBy: { id: "asc" }, include: { acceptanceCriteriaItems: { orderBy: { sortOrder: "asc" } } },
  }),
  proposals: await db.proposal.findMany({ where: { companyUuid: world.companyUuid }, orderBy: { id: "asc" } }),
});
const proposal = (over: object) => ({ title: "New", inputType: "idea", inputUuids: [ideaUuid], ...over });

describe.each<[string, unknown]>([
  ["null", null], ["an empty list", []], ["a list of objects", [{ title: "New" }]], ["text", "New"], ["a number", 5], ["true", true],
])("a JSON body that is %s", (_kind, body) => {
  const refusal = { status: 400, body: { success: false, error: { code: "BAD_REQUEST", message: "Request body must be a JSON object" } } };

  it.each<[string, () => Promise<unknown>]>([
    ["POST /api/projects/[uuid]/tasks", () => callRoute(createTaskRoute, { uuid: world.projectUuid }, body)],
    ["PATCH /api/tasks/[uuid]", () => callRoute(updateTaskRoute, { uuid: taskUuid }, body, "PATCH")],
    ["POST /api/projects/[uuid]/proposals", () => callRoute(createProposalRoute, { uuid: world.projectUuid }, body)],
  ])("is refused by %s, which saves nothing", async (_route, call) => {
    const before = await saved();
    expect(await call()).toEqual(refusal);
    expect(await saved()).toEqual(before);
  });
});

describe("POST /api/projects/[uuid]/proposals", () => {
  const wrongTypes: [string, unknown][] = [["a number", 5], ["zero", 0], ["an object", {}], ["a list", ["New"]], ["true", true], ["false", false]];
  const create = (over: object) => callRoute(createProposalRoute, { uuid: world.projectUuid }, proposal(over));
  const refuses = async (over: object, details: object) => {
    const { status, body } = await create(over);
    expect({ status, details: body.error.details }).toEqual({ status: 422, details });
    expect((await saved()).proposals).toEqual([]);
  };

  it.each(wrongTypes)("refuses a title that is %s and saves nothing", async (_kind, title) => {
    await refuses({ title }, { title: "Title must be a string" });
  });

  it.each(wrongTypes)("refuses a description that is %s and saves nothing", async (_kind, description) => {
    await refuses({ description }, { description: "Description must be a string" });
  });

  it.each<[string, unknown[]]>([
    ["a number", [5]], ["null", [null]], ["an object", [{ not: "x" }]], ["a list", [[]]], ["a number after the idea", ["idea", 5]],
  ])("refuses an input that is %s and saves nothing", async (_kind, inputs) => {
    await refuses({ inputUuids: inputs.map((input) => input === "idea" ? ideaUuid : input) }, { inputUuids: "Input UUIDs must be strings" });
  });

  it.each<[string, unknown]>([["missing", undefined], ["null", null], ["an empty list", []], ["text", "idea"], ["an object", {}]])(
    "asks for inputs that are %s", async (_kind, inputUuids) => {
      await refuses({ inputUuids }, { inputUuids: "Input UUIDs are required" });
    },
  );

  it.each<[string, object]>([["missing", { title: undefined }], ["null", { title: null }], ["empty", { title: "" }], ["blank", { title: " \n" }]])(
    "asks for a title that is %s", async (_kind, over) => {
      await refuses(over, { title: "Title is required" });
    },
  );

  it.each<[string, object, string | null]>([
    ["text", { description: " Why \n" }, "Why"], ["missing", {}, null], ["null", { description: null }, null], ["blank", { description: "  " }, null],
  ])("stores the trimmed title, and a description that is %s", async (_kind, over, description) => {
    expect(await create({ title: " New ", ...over })).toMatchObject({ status: 200, body: { success: true } });
    expect((await saved()).proposals).toMatchObject([{ title: "New", description }]);
  });
});

describe("acceptance criteria of the wrong shape", () => {
  const wrong: [string, unknown][] = [
    ["a numeric description", [{ description: 5 }]],
    ["no description", [{}]],
    ["a null description", [{ description: null }]],
    ["a criterion that is null", [null]],
    ["a criterion that is text", ["works"]],
    ["a wrong criterion after a good one", [{ description: "builds" }, { description: 5 }]],
    ["a required that is not a boolean", [{ description: "builds", required: "no" }]],
    ["criteria that are text", "builds"],
    ["criteria that are an object", { description: "builds" }],
    ["criteria that are zero", 0],
    ["criteria that are empty text", ""],
    ["criteria that are false", false],
  ];
  const refusal = { success: false, error: ACCEPTANCE_CRITERIA_SHAPE_MESSAGE };
  const serviceRefusal = { code: "VALIDATION_ERROR", status: 422, message: ACCEPTANCE_CRITERIA_SHAPE_MESSAGE };

  it.each(wrong)("%s: the dashboard refuses to create the task and saves nothing", async (_kind, acceptanceCriteriaItems) => {
    const before = await saved();
    expect(await createTaskAction({ projectUuid: world.projectUuid, title: "New", acceptanceCriteriaItems: acceptanceCriteriaItems as never })).toEqual(refusal);
    expect(await saved()).toEqual(before);
  });

  it.each(wrong)("%s: the dashboard refuses to edit the task and saves nothing", async (_kind, acceptanceCriteriaItems) => {
    const before = await saved();
    const input = { taskUuid, projectUuid: world.projectUuid, title: "Renamed", acceptanceCriteriaItems: acceptanceCriteriaItems as never };
    expect(await updateTaskFieldsAction(input)).toEqual(refusal);
    expect(await saved()).toEqual(before);
  });

  it.each(wrong)("%s: the task service answers 422 and saves nothing", async (_kind, acceptanceCriteriaItems) => {
    const before = await saved();
    const task = { companyUuid: world.companyUuid, projectUuid: world.projectUuid, title: "New", createdByUuid: world.person.actorUuid };
    await expect(createTaskBatch([{ ...task, acceptanceCriteriaItems: acceptanceCriteriaItems as never }])).rejects.toMatchObject(serviceRefusal);
    await expect(updateTask(taskUuid, { title: "Renamed" }, undefined, undefined, { criteria: acceptanceCriteriaItems as never }))
      .rejects.toMatchObject(serviceRefusal);
    expect(await saved()).toEqual(before);
  });

  it("the task service keeps the stored criteria when none are sent", async () => {
    await updateTask(taskUuid, { title: "Renamed" }, undefined, undefined, { criteria: undefined });
    expect((await saved()).tasks).toMatchObject([{ title: "Renamed", acceptanceCriteriaItems: [{ description: "works" }] }]);
  });

  it.each<[string, unknown]>([["left out", undefined], ["null", null]])("a required that is %s is saved as required", async (_kind, required) => {
    const acceptanceCriteriaItems = [{ description: " builds ", required }] as never;
    expect(await createTaskAction({ projectUuid: world.projectUuid, title: "New", acceptanceCriteriaItems })).toMatchObject({ success: true });
    expect(await updateTaskFieldsAction({ taskUuid, projectUuid: world.projectUuid, acceptanceCriteriaItems })).toEqual({ success: true });
    const stored = (await saved()).tasks.map((task) => task.acceptanceCriteriaItems.map(({ description, required }) => ({ description, required })));
    expect(stored).toEqual([[{ description: "builds", required: true }], [{ description: "builds", required: true }]]);
  });

  it.each<[string, unknown]>([["left out", undefined], ["null", null], ["an empty list", []]])(
    "the dashboard still creates a task whose criteria are %s", async (_kind, acceptanceCriteriaItems) => {
      expect(await createTaskAction({ projectUuid: world.projectUuid, title: "New", acceptanceCriteriaItems: acceptanceCriteriaItems as never }))
        .toMatchObject({ success: true });
      expect((await saved()).tasks.map((task) => [task.title, task.acceptanceCriteriaItems.length])).toEqual([["Existing", 1], ["New", 0]]);
    },
  );
});

describe("updateTaskFieldsAction", () => {
  const edit = (over: object) => updateTaskFieldsAction({ taskUuid, projectUuid: world.projectUuid, ...over });

  // `{ set: … }` is how Prisma itself writes a field, so an unchecked object of that shape would be saved.
  it.each<[string, unknown[], string]>([
    ["title", [5, null, true, ["New"], { set: "New" }], "Title must be a string"],
    ["title", ["", " \n"], "Title cannot be empty"],
    ["description", [5, false, ["New"], { set: "New" }], "Description must be a string"],
    ["priority", [5, null, ["high"], { set: "high" }], "Priority must be a string"],
    ["priority", ["", "urgent", "High"], "Priority must be low, medium, or high"],
    ["storyPoints", ["3", true, { set: 3 }], TASK_STORY_POINTS_ERROR],
    ["isDeploy", ["yes", 1, null, { set: true }], "isDeploy must be a boolean"],
    ["acceptanceCriteria", [5, false, { set: "New" }], "Acceptance criteria must be a string"],
    ["ideaUuid", [5, { set: "idea" }], "Invalid arguments"],
    ["loaded", [5, "Existing", true, []], "Invalid arguments"],
    ["projectUuid", [5, null, "", {}], "Invalid arguments"],
  ])("refuses a wrong %s with a readable text (%j) and saves nothing", async (field, values, error) => {
    const before = await saved();
    for (const value of values) {
      const other = field === "description" ? { priority: "high" } : { description: "Changed" };
      expect(await edit({ ...other, [field]: value }), JSON.stringify(value)).toEqual({ success: false, error });
    }
    expect(await saved()).toEqual(before);
  });

  it("keeps the texts that are meant for the user", async () => {
    expect(await edit({ title: "Renamed", loaded: { title: "Older" } })).toEqual({
      success: false, reason: "changedSinceLoaded", error: "Task changed after it was loaded. Reload it and make the change again.",
    });
    expect(await edit({ acceptanceCriteriaItems: [] })).toEqual({ success: false, error: "At least one acceptance criterion with a non-empty description is required." });
    expect(await edit({ ideaUuid: randomUUID() })).toEqual({ success: false, error: "Idea not found" });
    await expect(updateTask(randomUUID(), {}, undefined, undefined, { criteria: [{ description: "builds" }] }))
      .rejects.toMatchObject({ code: "NOT_FOUND", status: 404, message: "Task not found" });
  });

  it("saves every field, and null clears a description", async () => {
    expect(await edit({ title: "Renamed", description: "Why", priority: "high", storyPoints: 2, isDeploy: true, acceptanceCriteria: "legacy", loaded: null }))
      .toEqual({ success: true });
    expect((await saved()).tasks).toMatchObject([
      { title: "Renamed", description: "Why", priority: "high", storyPoints: 2, isDeploy: true, acceptanceCriteria: "legacy" },
    ]);
    expect(await edit({ description: null, acceptanceCriteria: null })).toEqual({ success: true });
    expect((await saved()).tasks).toMatchObject([{ title: "Renamed", description: null, acceptanceCriteria: null }]);
  });
});

describe("createProposalAction", () => {
  const create = (over: object) => createProposalAction(world.projectUuid, proposal(over) as never);

  it.each<[string, unknown[], string]>([
    ["title", [5, 0, true, false, {}, ["New"]], "Title must be a string"],
    ["title", [undefined, null, "", " \n"], "Title is required"],
    ["description", [5, 0, true, false, {}, ["New"]], "Description must be a string"],
    ["inputType", [undefined, null, "", "proposal", 5, {}, ["idea"]], "Invalid input type"],
  ])("refuses a wrong %s and creates nothing (%j)", async (field, values, error) => {
    for (const value of values) expect(await create({ [field]: value }), JSON.stringify(value)).toEqual({ success: false, error });
    expect((await saved()).proposals).toEqual([]);
  });

  it.each<[unknown, string | null]>([[" Why \n", "Why"], [undefined, null], [null, null], ["  ", null]])(
    "stores the trimmed title and the description %j as %j", async (description, stored) => {
      expect(await create({ title: " New ", description })).toMatchObject({ success: true });
      expect((await saved()).proposals).toMatchObject([{ title: "New", description: stored }]);
    },
  );
});

it("createProposalAction refuses a task as input, also one the caller can read", async () => {
  expect(await createProposalAction(world.projectUuid, proposal({ inputType: "task", inputUuids: [taskUuid] }) as never))
    .toEqual({ success: false, error: "Invalid input type" });
  expect((await saved()).proposals).toEqual([]);
});

describe("the shape of a draft", () => {
  const task = { title: "One", acceptanceCriteriaItems: [{ description: "works" }] };

  it("an isDeploy that is not true or false is refused on every path, and nothing is saved", async () => {
    const proposalUuid = await world.newProposal([ideaUuid]);
    const before = await saved();
    for (const isDeploy of ["yes", 1, 0, null, {}]) {
      const draft = { ...task, isDeploy } as never;
      for (const answer of [
        await addTaskDraftAction(proposalUuid, draft), await updateTaskDraftAction(proposalUuid, "t1", { isDeploy } as never),
        await createProposalAction(world.projectUuid, proposal({ taskDrafts: [draft] }) as never),
      ]) expect(answer, JSON.stringify(isDeploy)).toEqual({ success: false, error: "Task draft isDeploy must be a boolean" });
    }
    expect(await saved()).toEqual(before);
  });

  it.each([true, false])("an isDeploy of %s is stored", async (isDeploy) => {
    const proposalUuid = await world.newProposal([ideaUuid]);
    expect(await addTaskDraftAction(proposalUuid, { ...task, isDeploy } as never)).toMatchObject({ success: true });
    expect(await updateTaskDraftAction(proposalUuid, "t1", { isDeploy } as never)).toMatchObject({ success: true });
    expect((await saved()).proposals[0].taskDrafts).toMatchObject([{ uuid: "t1", isDeploy }, { title: "One", isDeploy }]);
  });

  it("a draft or an update that is not an object is refused, and nothing is saved", async () => {
    const proposalUuid = await world.newProposal([ideaUuid]);
    const before = await saved();
    for (const value of ["text", "", 5, true, null, undefined, [], [task]] as never[]) {
      for (const answer of [
        await addDocumentDraftAction(proposalUuid, value), await addTaskDraftAction(proposalUuid, value),
        await updateDocumentDraftAction(proposalUuid, "d1", value), await updateTaskDraftAction(proposalUuid, "t1", value),
      ]) expect(answer, JSON.stringify(value)).toEqual({ success: false, error: "Invalid arguments" });
    }
    expect(await saved()).toEqual(before);
  });
});

describe("text fields of a draft", () => {
  const document = { type: "prd", title: "PRD", content: "x".repeat(120) };
  const task = { title: "One", acceptanceCriteriaItems: [{ description: "works" }] };
  const texts: [string, string, unknown[]][] = [
    ["Task", "title", [5, null, {}, ["One"]]],
    ["Task", "description", [5, 0, false, {}, ["One"]]],
    ["Task", "priority", [5, null, {}, ["high"]]],
    ["Task", "acceptanceCriteria", [5, null, {}]],
    ["Task", "kind", [5, null, {}]],
    ["Document", "type", [5, null, {}, ["prd"]]],
    ["Document", "title", [5, null, {}, ["PRD"]]],
    ["Document", "content", [5, null, {}, ["x"]]],
  ];
  const withDraft = (kind: string, over: object) => proposal(kind === "Task" ? { taskDrafts: [{ ...task, ...over }] } : { documentDrafts: [{ ...document, ...over }] });

  it.each(texts)("%s draft: a %s that is not text is refused on every path, and nothing is saved", async (kind, field, values) => {
    const proposalUuid = await world.newProposal([ideaUuid]); // holds document draft d1 and task draft t1
    const before = await saved();
    const error = `${kind} draft ${field} must be a string`;
    for (const value of values) {
      const over = { [field]: value };
      const { status, body } = await callRoute(createProposalRoute, { uuid: world.projectUuid }, withDraft(kind, over));
      expect({ status, error: body.error }, JSON.stringify(value)).toEqual({ status: 422, error: { code: "VALIDATION_ERROR", message: error } });
      const answers = kind === "Task"
        ? [await addTaskDraftAction(proposalUuid, { ...task, ...over } as never), await updateTaskDraftAction(proposalUuid, "t1", over as never)]
        : [await addDocumentDraftAction(proposalUuid, { ...document, ...over } as never), await updateDocumentDraftAction(proposalUuid, "d1", over as never)];
      for (const answer of [await createProposalAction(world.projectUuid, withDraft(kind, over) as never), ...answers]) {
        expect(answer, JSON.stringify(value)).toEqual({ success: false, error });
      }
    }
    expect(await saved()).toEqual(before);
  });

  it("a null description means none: it clears the stored one, and a new draft may send it", async () => {
    const proposalUuid = await world.newProposal([ideaUuid]);
    expect(await updateTaskDraftAction(proposalUuid, "t1", { description: "Why" })).toMatchObject({ success: true });
    expect(await updateTaskDraftAction(proposalUuid, "t1", { description: null })).toMatchObject({ success: true });
    expect((await saved()).proposals[0].taskDrafts).toEqual([expect.not.objectContaining({ description: expect.anything() })]);
    expect(await addTaskDraftAction(proposalUuid, { ...task, description: null } as never)).toMatchObject({ success: true });
    expect(await callRoute(createProposalRoute, { uuid: world.projectUuid }, withDraft("Task", { description: null }))).toMatchObject({ status: 200 });
  });
});

describe("draft criteria without text on proposal create", () => {
  const draft = (title: string, descriptions: unknown[]) => ({ uuid: title, title, acceptanceCriteriaItems: descriptions.map((description) => ({ description, required: false })) });
  const mixed = { documentDrafts: [{ type: "prd", title: "PRD", content: "x".repeat(120) }], taskDrafts: [draft("mixed", ["works", 5, "builds", null]), draft("bad", [5])] };

  it.each<[string, () => Promise<unknown>]>([
    ["POST /api/projects/[uuid]/proposals", async () => (await callRoute(createProposalRoute, { uuid: world.projectUuid }, proposal(mixed))).body],
    ["createProposalAction", () => createProposalAction(world.projectUuid, proposal(mixed) as never)],
  ])("%s leaves them out, keeps the others, and submit then asks for a criterion", async (_path, create) => {
    expect(await create()).toMatchObject({ success: true });
    const [{ uuid, taskDrafts }] = (await saved()).proposals;
    expect(taskDrafts).toEqual([draft("mixed", ["works", "builds"]), { ...draft("bad", []) }]);
    expect(await submitProposalAction(uuid)).toMatchObject({ success: false });
    const { issues } = await validateProposal(world.companyUuid, uuid);
    expect(issues.filter((issue) => issue.id === "E-AC").map((issue) => issue.field)).toEqual(["bad"]);
  });
});
