// What the proposal draft entry points store, and what approval makes of it.
// Runs the real actions, route and services on an in-memory database.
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

import { POST } from "@/app/api/projects/[uuid]/proposals/route";
import { callRoute, createWorld, startDatabase, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import { addDocumentDraft, addTaskDraft, approveProposal, submitProposal, validateProposal, type DocumentDraft, type TaskDraft } from "@/services/proposal.service";
import { ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE } from "@/lib/acceptance-criteria";
import { createProposalAction } from "../[uuid]/proposals/actions";
import {
  addDocumentDraftAction, addTaskDraftAction, approveProposalAction, submitProposalAction, updateDocumentDraftAction, updateTaskDraftAction,
} from "../[uuid]/proposals/[proposalUuid]/actions";

const REPEATED = "Draft UUIDs must be unique within a proposal";
const criteria = (description: string) => [{ description, required: true }];
const document = { type: "prd", title: "PRD", content: "x".repeat(120) };
const everyTaskField = {
  title: "Full", description: "d", storyPoints: 2, priority: "high", isDeploy: true, acceptanceCriteria: "legacy",
  acceptanceCriteriaItems: criteria("full"), dependsOnDraftUuids: ["t1"], kind: "docs" as const,
};

let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;
let world: World;
let ideaUuid: string;
let proposalUuid: string; // holds document draft d1 and task draft t1 ("Build", criterion "works")

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
  world = await createWorld(db);
  state.auth = world.person;
}, 60_000);
afterAll(() => stop?.());
beforeEach(async () => {
  ideaUuid = await world.newIdea({ includesUi: false });
  await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "user", assigneeUuid: world.person.actorUuid } });
  proposalUuid = await world.newProposal([ideaUuid]);
});

async function drafts(uuid = proposalUuid) {
  const stored = await db.proposal.findUniqueOrThrow({ where: { uuid } });
  return { documents: stored.documentDrafts as unknown as DocumentDraft[], tasks: stored.taskDrafts as unknown as TaskDraft[] };
}
async function approvedTasks(uuid = proposalUuid) {
  expect(await submitProposalAction(uuid)).toEqual({ success: true });
  expect(await approveProposalAction(uuid)).toEqual({ success: true });
  const tasks = await db.task.findMany({
    where: { proposalUuid: uuid }, orderBy: { id: "asc" },
    include: { acceptanceCriteriaItems: true, dependsOn: { include: { dependsOn: true } } },
  });
  return tasks.map((task) => ({
    title: task.title,
    criteria: task.acceptanceCriteriaItems.map((item) => item.description),
    dependsOn: task.dependsOn.map((edge) => edge.dependsOn.title),
  }));
}

describe("adding a draft", () => {
  it("stores the task draft fields under a new ID", async () => {
    const input = { ...everyTaskField, acceptanceCriteriaItems: [{ ...criteria("full")[0], extra: 1 }], uuid: "t1", extra: 1 };
    expect(await addTaskDraftAction(proposalUuid, input)).toMatchObject({ success: true });
    const added = (await drafts()).tasks[1];
    expect(added).toEqual({ ...everyTaskField, uuid: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  });

  it("stores the document draft fields under a new ID", async () => {
    const input = { ...document, uuid: "d1", extra: 1 };
    expect(await addDocumentDraftAction(proposalUuid, input)).toMatchObject({ success: true });
    const added = (await drafts()).documents[1];
    expect(added).toEqual({ ...document, uuid: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  });

  it("refuses an ID the proposal already has", async () => {
    const before = await drafts();
    await expect(addTaskDraft(proposalUuid, world.companyUuid, { uuid: "t1", title: "T", acceptanceCriteriaItems: criteria("c") })).rejects.toThrow(REPEATED);
    await expect(addDocumentDraft(proposalUuid, world.companyUuid, { uuid: "d1", ...document })).rejects.toThrow(REPEATED);
    expect(await drafts()).toEqual(before);
  });
});

describe("updating a draft", () => {
  it("keeps the ID of a task draft and stores only its fields", async () => {
    const updates = { ...everyTaskField, acceptanceCriteriaItems: [{ ...criteria("full")[0], extra: 1 }], uuid: "other", extra: 1 };
    expect(await updateTaskDraftAction(proposalUuid, "t1", updates)).toMatchObject({ success: true });
    expect((await drafts()).tasks).toEqual([{ ...everyTaskField, uuid: "t1" }]);
  });

  it("keeps the ID of a document draft and stores only its fields", async () => {
    const updates = { ...document, title: "New", uuid: "other", extra: 1 };
    expect(await updateDocumentDraftAction(proposalUuid, "d1", updates)).toMatchObject({ success: true });
    expect((await drafts()).documents).toEqual([{ ...document, title: "New", uuid: "d1" }]);
  });

  it("clears a field that the service gets as undefined, and keeps one that is not sent", async () => {
    await updateTaskDraftAction(proposalUuid, "t1", { description: undefined });
    expect((await drafts()).tasks).toEqual([{ uuid: "t1", title: "Build", acceptanceCriteriaItems: [{ description: "works" }] }]);
  });
});

const proposal = (over: object) => ({ title: "New", inputType: "idea" as const, inputUuids: [ideaUuid], documentDrafts: [document], ...over });
const repeatedTasks = { taskDrafts: ["One", "Two"].map((title) => ({ uuid: "a", title, acceptanceCriteriaItems: criteria(title) })) };
const repeatedDocuments = { documentDrafts: [{ uuid: "a", ...document }, { uuid: "a", ...document }] };

describe("creating a proposal with drafts", () => {
  it("keeps the given IDs, so that the drafts can depend on each other, and stores only the draft fields", async () => {
    const result = await createProposalAction(world.projectUuid, proposal({
      documentDrafts: [{ uuid: "a", ...document, extra: 1 }],
      taskDrafts: [
        { uuid: "a", title: "First", acceptanceCriteriaItems: [{ ...criteria("first")[0], extra: 1 }], extra: 1 },
        { uuid: "b", title: "Second", acceptanceCriteriaItems: criteria("second"), dependsOnDraftUuids: ["a"] },
      ],
    }));
    const { uuid } = (result as { proposal: { uuid: string } }).proposal;
    expect(await drafts(uuid)).toEqual({
      documents: [{ uuid: "a", ...document }],
      tasks: [
        { uuid: "a", title: "First", acceptanceCriteriaItems: criteria("first") },
        { uuid: "b", title: "Second", acceptanceCriteriaItems: criteria("second"), dependsOnDraftUuids: ["a"] },
      ],
    });
    expect(await approvedTasks(uuid)).toEqual([
      { title: "First", criteria: ["first"], dependsOn: [] },
      { title: "Second", criteria: ["second"], dependsOn: ["First"] },
    ]);
  });

  it.each([["task", repeatedTasks], ["document", repeatedDocuments]])("refuses repeated %s draft IDs", async (_kind, over) => {
    const count = await db.proposal.count();
    expect(await createProposalAction(world.projectUuid, proposal(over))).toEqual({ success: false, error: REPEATED });
    expect(await callRoute(POST, { uuid: world.projectUuid }, proposal(over))).toMatchObject({ status: 422, body: { success: false } });
    expect(await db.proposal.count()).toBe(count);
  });

  it.each(["taskDrafts", "documentDrafts"])("refuses an ID in %s that is not a string", async (list) => {
    const count = await db.proposal.count();
    const over = { [list]: [{ ...document, uuid: 1 }] };
    expect(await callRoute(POST, { uuid: world.projectUuid }, proposal(over))).toMatchObject({ status: 422, body: { success: false } });
    expect(await db.proposal.count()).toBe(count);
  });
});

describe("drafts of the wrong shape", () => {
  const lists = [
    ["a criterion that is null", { acceptanceCriteriaItems: [null] }],
    ["a criterion that is a list", { acceptanceCriteriaItems: [[]] }],
    ["a criterion whose required is not a boolean", { acceptanceCriteriaItems: [{ description: "works", required: "no" }] }],
    ["criteria that are not a list", { acceptanceCriteriaItems: "works" }],
    ["dependencies that are not a list", { dependsOnDraftUuids: "abc" }],
    ["a dependency that is not a string", { dependsOnDraftUuids: [5] }],
  ] as [string, object][];
  const task = (over: object) => ({ title: "One", acceptanceCriteriaItems: criteria("one"), ...over });

  it.each<[string, object]>([
    ...lists.map(([kind, over]): [string, object] => [kind, { taskDrafts: [task(over)] }]),
    ["a task draft that is null", { taskDrafts: [null] }],
    ["task drafts that are not a list", { taskDrafts: "abc" }],
    ["a document draft that is null", { documentDrafts: [null] }],
    ["document drafts that are not a list", { documentDrafts: {} }],
  ])("refuses %s in a new proposal", async (_kind, over) => {
    const count = await db.proposal.count();
    expect(await callRoute(POST, { uuid: world.projectUuid }, proposal(over))).toMatchObject({ status: 422, body: { success: false } });
    expect(await db.proposal.count()).toBe(count);
  });

  it.each(lists)("refuses %s when a draft is added or updated", async (_kind, over) => {
    const before = await drafts();
    const error = expect.stringMatching(/must be an array of/);
    expect(await addTaskDraftAction(proposalUuid, task(over) as never)).toEqual({ success: false, error });
    expect(await updateTaskDraftAction(proposalUuid, "t1", over as never)).toEqual({ success: false, error });
    expect(await drafts()).toEqual(before);
  });

  it.each([["no description", [{}]], ["a numeric description", [{ description: 5 }]]])("asks for a criterion when the only one has %s", async (_kind, items) => {
    const refusal = { success: false, error: ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE };
    expect(await addTaskDraftAction(proposalUuid, task({ acceptanceCriteriaItems: items }) as never)).toEqual(refusal);
    expect(await updateTaskDraftAction(proposalUuid, "t1", { acceptanceCriteriaItems: items } as never)).toEqual(refusal);
  });
});

it("approves a stored criterion whose required is not a boolean, as required", async () => {
  const stored = [{ uuid: "t1", title: "Build", acceptanceCriteriaItems: [{ description: "works", required: "no" }, { description: "nice", required: false }] }];
  await db.proposal.update({ where: { uuid: proposalUuid }, data: { taskDrafts: stored } });
  await approvedTasks();
  const rows = await db.acceptanceCriterion.findMany({ where: { task: { proposalUuid } }, orderBy: { sortOrder: "asc" }, select: { description: true, required: true } });
  expect(rows).toEqual([{ description: "works", required: true }, { description: "nice", required: false }]);
});

const dependent = (dependsOnDraftUuids: string[]) => ({ uuid: "b", title: "Second", acceptanceCriteriaItems: criteria("second"), dependsOnDraftUuids });
const first = { uuid: "a", title: "First", acceptanceCriteriaItems: criteria("first") };
const secondOnFirst = [{ title: "First", criteria: ["first"], dependsOn: [] }, { title: "Second", criteria: ["second"], dependsOn: ["First"] }];
async function createWith(taskDrafts: object[]) {
  const result = await createProposalAction(world.projectUuid, proposal({ taskDrafts }) as never);
  return (result as { proposal: { uuid: string } }).proposal.uuid;
}

describe("a repeated dependency", () => {
  it("is stored once when a proposal is created, and the proposal can be approved", async () => {
    const uuid = await createWith([first, dependent(["a", "a"])]);
    expect(await approvedTasks(uuid)).toEqual(secondOnFirst);
    expect((await drafts(uuid)).tasks[1].dependsOnDraftUuids).toEqual(["a"]);
  });

  it("is stored once when a draft is added or updated", async () => {
    await addTaskDraftAction(proposalUuid, dependent(["t1", "t1"]));
    const added = (await drafts()).tasks[1];
    expect(added.dependsOnDraftUuids).toEqual(["t1"]);
    await addTaskDraftAction(proposalUuid, first);
    const other = (await drafts()).tasks[2].uuid;
    await updateTaskDraftAction(proposalUuid, added.uuid, { dependsOnDraftUuids: [other, "t1", other, "t1"] });
    expect((await drafts()).tasks[1].dependsOnDraftUuids).toEqual([other, "t1"]);
    expect((await approvedTasks())[1].dependsOn.sort()).toEqual(["Build", "First"]);
  });

  it.each(["draft", "pending"])("does not block approval of a %s proposal that was stored with it", async (status) => {
    const uuid = await world.newProposal([ideaUuid], { status, taskDrafts: [first, dependent(["a", "a"])] } as never);
    if (status === "draft") expect(await submitProposalAction(uuid)).toEqual({ success: true });
    expect(await approveProposalAction(uuid)).toEqual({ success: true });
    const edges = await db.taskDependency.findMany({ where: { task: { proposalUuid: uuid } }, include: { task: true, dependsOn: true } });
    expect(edges.map((edge) => [edge.task.title, edge.dependsOn.title])).toEqual([["Second", "First"]]);
  });
});

const storeWith = (taskDrafts: object[], status = "draft") => world.newProposal([ideaUuid], { status, taskDrafts } as never);
const withoutText: Array<[string, unknown[]]> = [
  ["empty", [{ description: "" }]], ["whitespace", [{ description: " " }, { description: "\n" }]], ["missing", [{}]], ["numeric", [{ description: 5 }]],
];

describe.each([["created", createWith], ["stored earlier", storeWith]])("a proposal that is %s", (_kind, make) => {
  it.each(withoutText)("is refused on submit with E-AC, which names the draft, when a draft has only %s criteria", async (_text, acceptanceCriteriaItems) => {
    const uuid = await make([first, { uuid: "b", title: "Blank", acceptanceCriteriaItems }]);
    const submitted = await submitProposalAction(uuid);
    const approved = submitted.success ? await approveProposalAction(uuid) : "not submitted";
    expect({ submitted, approved }).toEqual({ submitted: { success: false, error: "Failed to submit proposal" }, approved: "not submitted" });
    const { issues } = await validateProposal(world.companyUuid, uuid); // the page lists these
    expect(issues.filter((issue) => issue.id === "E-AC")).toEqual([expect.objectContaining({ level: "error", field: "Blank" })]);
    await expect(submitProposal(uuid, world.companyUuid)).rejects.toThrow('Task draft "Blank" is missing acceptance criteria');
  });

  it("can be approved when one criterion has text, and only that one is kept", async () => {
    const acceptanceCriteriaItems = [...withoutText.flatMap(([, items]) => items), ...criteria("first")];
    const uuid = await make([{ ...first, acceptanceCriteriaItems }]);
    expect(await approvedTasks(uuid)).toEqual([{ title: "First", criteria: ["first"], dependsOn: [] }]);
  });
});

describe("approving", () => {
  it("gives every task its own criteria and dependencies", async () => {
    await addTaskDraftAction(proposalUuid, { title: "Dependent", acceptanceCriteriaItems: criteria("dependent"), dependsOnDraftUuids: ["t1"] });
    const third = { uuid: "t1", title: "Third", acceptanceCriteriaItems: criteria("third") };
    await addTaskDraftAction(proposalUuid, third);
    await updateTaskDraftAction(proposalUuid, (await drafts()).tasks[2].uuid, third);
    expect(await approvedTasks()).toEqual([
      { title: "Build", criteria: ["works"], dependsOn: [] },
      { title: "Dependent", criteria: ["dependent"], dependsOn: ["Build"] },
      { title: "Third", criteria: ["third"], dependsOn: [] },
    ]);
  });

  it.each([[[{}]], [{}], [{ description: "works" }], [{ length: 0 }], [5], [0], [""]])("refuses a pending proposal whose criteria are %j, and names the draft", async (items) => {
    const uuid = await storeWith([{ uuid: "b", title: "Blank", acceptanceCriteriaItems: items }], "pending");
    await expect(approveProposal(uuid, world.companyUuid, world.person.actorUuid)).rejects.toThrow('Task draft "Blank"');
  });

  it.each([[null], [[]]])("still approves a pending proposal stored with %j as its criteria", async (items) => {
    const uuid = await storeWith([{ uuid: "b", title: "Old", acceptanceCriteriaItems: items }], "pending");
    await approveProposal(uuid, world.companyUuid, world.person.actorUuid);
    expect(await db.task.count({ where: { proposalUuid: uuid } })).toBe(1);
  });

  it("refuses a stored proposal with repeated task draft IDs, and creates nothing", async () => {
    const uuid = await world.newProposal([ideaUuid], { status: "pending", ...repeatedTasks } as never);
    await expect(approveProposal(uuid, world.companyUuid, world.person.actorUuid)).rejects.toThrow(REPEATED);
    expect(await db.proposal.findUniqueOrThrow({ where: { uuid } })).toMatchObject({ status: "pending" });
    expect(await db.task.count({ where: { proposalUuid: uuid } })).toBe(0);
    expect(await db.document.count({ where: { proposalUuid: uuid } })).toBe(0);
  });
});
