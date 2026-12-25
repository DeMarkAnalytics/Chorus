// A task or proposal call that sends a value of the wrong type is refused with a 4xx, and nothing is saved.
// Runs the real routes, actions and services on an in-memory database.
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
import { callRoute, createWorld, startDatabase, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import { createTaskBatch, updateTask } from "@/services/task.service";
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

  it.each(wrongTypes)("refuses a title that is %s and saves nothing", async (_kind, title) => {
    const { status, body } = await create({ title });
    expect({ status, details: body.error.details }).toEqual({ status: 422, details: { title: "Title must be a string" } });
    expect((await saved()).proposals).toEqual([]);
  });

  it.each(wrongTypes)("refuses a description that is %s and saves nothing", async (_kind, description) => {
    const { status, body } = await create({ description });
    expect({ status, details: body.error.details }).toEqual({ status: 422, details: { description: "Description must be a string" } });
    expect((await saved()).proposals).toEqual([]);
  });

  it.each<[string, unknown[]]>([
    ["a number", [5]], ["null", [null]], ["an object", [{ not: "x" }]], ["a list", [[]]], ["a number after the idea", ["idea", 5]],
  ])("refuses an input that is %s and saves nothing", async (_kind, inputs) => {
    const { status, body } = await create({ inputUuids: inputs.map((input) => input === "idea" ? ideaUuid : input) });
    expect({ status, details: body.error.details }).toEqual({ status: 422, details: { inputUuids: "Input UUIDs must be strings" } });
    expect((await saved()).proposals).toEqual([]);
  });

  it.each<[string, unknown]>([["missing", undefined], ["null", null], ["an empty list", []], ["text", "idea"], ["an object", {}]])(
    "asks for inputs that are %s", async (_kind, inputUuids) => {
      const { status, body } = await create({ inputUuids });
      expect({ status, details: body.error.details }).toEqual({ status: 422, details: { inputUuids: "Input UUIDs are required" } });
      expect((await saved()).proposals).toEqual([]);
    },
  );

  it.each<[string, object]>([["missing", { title: undefined }], ["null", { title: null }], ["empty", { title: "" }], ["blank", { title: " \n" }]])(
    "asks for a title that is %s", async (_kind, over) => {
      const { status, body } = await create(over);
      expect({ status, details: body.error.details }).toEqual({ status: 422, details: { title: "Title is required" } });
      expect((await saved()).proposals).toEqual([]);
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
