// A dashboard action answers a refusal with its own text. Any other error is logged and answered with a general text.
// Runs the real actions, routes, tools and services on an in-memory database; `state.fail` makes a service call throw.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../../generated/prisma/client";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown, fail: null as Error | null }));
const failing = vi.hoisted(() => <T extends object>(actual: T, names: (keyof T & string)[]) => ({
  ...actual,
  ...Object.fromEntries(names.map((name) => [name, async (...args: unknown[]) => {
    if (state.fail) throw state.fail;
    return (actual[name] as (...values: unknown[]) => unknown)(...args);
  }])),
}));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../../../generated/prisma/client"));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/services/proposal.service", async (original) => failing(await original<typeof import("@/services/proposal.service")>(), [
  "createProposal", "addDocumentDraft", "addTaskDraft", "updateDocumentDraft", "updateTaskDraft", "removeDocumentDraft", "removeTaskDraft",
]));
vi.mock("@/services/task.service", async (original) => failing(await original<typeof import("@/services/task.service")>(), [
  "updateTask", "addTaskDependency", "removeTaskDependency",
]));
vi.mock("@/services/idea.service", async (original) => failing(await original<typeof import("@/services/idea.service")>(), [
  "moveIdea", "moveIdeaPreview", "setIdeaParent",
]));
vi.mock("@/services/elaboration.service", async (original) => failing(await original<typeof import("@/services/elaboration.service")>(), [
  "getElaboration", "answerElaboration", "verifyElaboration", "skipElaboration",
]));
vi.mock("@/services/reference-artifact.service", async (original) => failing(await original<typeof import("@/services/reference-artifact.service")>(), [
  "createReference", "updateReference", "deleteReference",
]));
vi.mock("@/services/document.service", async (original) => failing(await original<typeof import("@/services/document.service")>(), ["deleteDocument"]));

import { PATCH as setParentRoute } from "@/app/api/ideas/[uuid]/parent/route";
import { POST as createProposalRoute } from "@/app/api/projects/[uuid]/proposals/route";
import { POST as createReferenceRoute } from "@/app/api/references/route";
import { PATCH as updateReferenceRoute } from "@/app/api/references/[uuid]/route";
import { POST as addDependencyRoute } from "@/app/api/tasks/[uuid]/dependencies/route";
import { ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE } from "@/lib/acceptance-criteria";
import logger from "@/lib/logger";
import { registerPmTools } from "@/mcp/tools/pm";
import { adminAgent, callRoute, createWorld, mcpTools, startDatabase, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import { getElaboration, skipElaboration } from "@/services/elaboration.service";
import { setIdeaParent } from "@/services/idea.service";
import { CONTAINER_PROPOSAL_BLOCKED_MESSAGE } from "@/services/proposal.service";
import { createReference, deleteReference, updateReference } from "@/services/reference-artifact.service";
import { addTaskDependency, removeTaskDependency } from "@/services/task.service";
import {
  getElaborationAction as getPanelElaborationAction, moveIdeaAction, moveIdeaPreviewAction, setIdeaParentAction,
} from "../[uuid]/dashboard/panels/actions";
import { deleteDocumentAction } from "../[uuid]/documents/actions";
import {
  getElaborationAction, skipElaborationAction, submitElaborationAnswersAction, verifyElaborationAction,
} from "../[uuid]/ideas/[ideaUuid]/elaboration-actions";
import { createProposalAction } from "../[uuid]/proposals/actions";
import {
  addDocumentDraftAction, addTaskDraftAction, removeDocumentDraftAction, removeTaskDraftAction, updateDocumentDraftAction, updateTaskDraftAction,
} from "../[uuid]/proposals/[proposalUuid]/actions";
import { createReferenceAction, deleteReferenceAction, updateReferenceAction } from "../[uuid]/references-actions";
import { updateTaskFieldsAction } from "../[uuid]/tasks/[taskUuid]/actions";
import { addTaskDependencyAction, removeTaskDependencyAction } from "../[uuid]/tasks/[taskUuid]/dependency-actions";

let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;
let world: World;
let otherProject: string;
let idea: string; // assigned to the person, elaborating, without rounds
let proposal: string; // a draft with document draft d1 and task draft t1
let task: string;
let reference: string;
let document: string;
const logged = vi.spyOn(logger, "error").mockImplementation(() => undefined);

const newTask = async (projectUuid = world.projectUuid) =>
  (await db.task.create({ data: { companyUuid: world.companyUuid, projectUuid, title: "Task", createdByUuid: world.person.actorUuid } })).uuid;
const newRound = async (status: string) => (await db.questionRound.create({ data: {
  companyUuid: world.companyUuid, targetType: "idea", targetUuid: idea, roundNumber: 1, status, createdByType: "user", createdByUuid: world.person.actorUuid,
  questions: { create: [{ questionId: "q1", text: "Which?", category: "scope", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }] },
} })).uuid;
const taskDraft = { title: "One", acceptanceCriteriaItems: [{ description: "works" }] };
const documentDraft = { type: "prd", title: "PRD", content: "Text" };
const link = () => ({ targetType: "task", targetUuid: task, type: "docs", url: "https://example.com", title: "Docs" });
const newProposal = (over: object = {}) => ({ title: "New", inputType: "idea" as const, inputUuids: [idea], ...over });
const answer = (over: object = {}) => [{ questionId: "q1", selectedOptionId: "a", customText: null, ...over }];

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
  world = await createWorld(db);
  otherProject = await world.newProject("other");
}, 60_000);
afterAll(() => stop?.());
beforeEach(async () => {
  state.fail = null;
  state.auth = world.person;
  idea = await world.newIdea({ includesUi: false });
  await db.idea.update({ where: { uuid: idea }, data: {
    assigneeType: "user", assigneeUuid: world.person.actorUuid, status: "elaborating", elaborationStatus: null,
  } });
  proposal = await world.newProposal([idea]);
  task = await newTask();
  reference = (await createReference({ companyUuid: world.companyUuid, ...link(), createdByType: "user", createdByUuid: world.person.actorUuid })).uuid;
  document = (await db.document.create({ data: {
    companyUuid: world.companyUuid, projectUuid: world.projectUuid, type: "prd", title: "PRD", createdByUuid: world.person.actorUuid,
  } })).uuid;
  logged.mockClear();
});

describe("an unexpected error", () => {
  it.each<[string, () => Promise<unknown>, string]>([
    ["proposals: create", () => createProposalAction(world.projectUuid, newProposal()), "Failed to create proposal"],
    ["proposal: add document draft", () => addDocumentDraftAction(proposal, documentDraft), "Failed to add document draft"],
    ["proposal: add task draft", () => addTaskDraftAction(proposal, taskDraft), "Failed to add task draft"],
    ["proposal: update document draft", () => updateDocumentDraftAction(proposal, "d1", { title: "New" }), "Failed to update document draft"],
    ["proposal: update task draft", () => updateTaskDraftAction(proposal, "t1", { title: "New" }), "Failed to update task draft"],
    ["proposal: remove document draft", () => removeDocumentDraftAction(proposal, "d1"), "Failed to remove document draft"],
    ["proposal: remove task draft", () => removeTaskDraftAction(proposal, "t1"), "Failed to remove task draft"],
    ["task: update fields", () => updateTaskFieldsAction({ taskUuid: task, projectUuid: world.projectUuid, title: "New" }), "Failed to update task"],
    ["task: add dependency", async () => addTaskDependencyAction(task, await newTask()), "Failed to add dependency"],
    ["task: remove dependency", async () => removeTaskDependencyAction(task, await newTask()), "Failed to remove dependency"],
    ["panels: move idea", () => moveIdeaAction(idea, otherProject), "Failed to move idea"],
    ["panels: preview move", () => moveIdeaPreviewAction(idea, otherProject), "Failed to preview move"],
    ["panels: set parent", () => setIdeaParentAction(idea, null), "Failed to set parent"],
    ["panels: get elaboration", () => getPanelElaborationAction(idea), "Failed to get elaboration"],
    ["idea: get elaboration", () => getElaborationAction(idea), "Failed to get elaboration"],
    ["idea: submit answers", () => submitElaborationAnswersAction(idea, "round", answer()), "Failed to submit answers"],
    ["idea: verify elaboration", () => verifyElaborationAction(idea), "Failed to verify elaboration"],
    ["idea: skip elaboration", () => skipElaborationAction(idea, "clear"), "Failed to skip elaboration"],
    ["references: create", () => createReferenceAction(link()), "Failed to add reference"],
    ["references: update", () => updateReferenceAction({ uuid: reference, title: "New" }), "Failed to update reference"],
    ["references: delete", () => deleteReferenceAction(reference), "Failed to delete reference"],
    ["documents: delete", () => deleteDocumentAction(document), "Failed to delete document"],
  ])("%s: is logged and answered with a general text", async (_action, call, error) => {
    state.fail = new Error("Invalid `prisma.create()` invocation in /srv/chorus/.next/server/chunks/1.js");
    expect(await call()).toEqual({ success: false, error });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ err: state.fail }), error);
  });
});

describe("a refusal keeps its text and is not logged as an error", () => {
  // The REST routes log every refusal themselves, so only the logs of this call count.
  const refuses = async (call: () => Promise<unknown>, error: string) => {
    logged.mockClear();
    expect(await call()).toMatchObject({ success: false, error });
    expect(logged).not.toHaveBeenCalled();
  };

  it("a proposal from a container idea", async () => {
    await db.idea.update({ where: { uuid: idea }, data: { isContainer: true } });
    await refuses(() => createProposalAction(world.projectUuid, newProposal()), CONTAINER_PROPOSAL_BLOCKED_MESSAGE);
    expect(await callRoute(createProposalRoute, { uuid: world.projectUuid }, newProposal()))
      .toEqual({ status: 400, body: { success: false, error: { code: "BAD_REQUEST", message: CONTAINER_PROPOSAL_BLOCKED_MESSAGE } } });
  });

  it("a draft that is not there, or that has no criteria", async () => {
    await refuses(() => updateDocumentDraftAction(proposal, "none", { title: "New" }), "Document draft not found");
    await refuses(() => updateTaskDraftAction(proposal, "none", { title: "New" }), "Task draft not found");
    await refuses(() => addTaskDraftAction(proposal, { title: "One" }), ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE);
    await refuses(() => updateTaskDraftAction(proposal, "t1", { acceptanceCriteriaItems: [] }), ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE);
  });

  it("a draft change on a proposal that is not a draft", async () => {
    await db.proposal.update({ where: { uuid: proposal }, data: { status: "pending" } });
    for (const call of [
      () => addDocumentDraftAction(proposal, documentDraft), () => addTaskDraftAction(proposal, taskDraft),
      () => updateDocumentDraftAction(proposal, "d1", { title: "New" }), () => updateTaskDraftAction(proposal, "t1", { title: "New" }),
      () => removeDocumentDraftAction(proposal, "d1"), () => removeTaskDraftAction(proposal, "t1"),
    ]) await refuses(call, "Proposal not found or not in draft status");
  });

  it("a task edit", async () => {
    await refuses(() => updateTaskFieldsAction({ taskUuid: task, projectUuid: world.projectUuid, title: 5 as never }), "Title must be a string");
  });

  it("a dependency on itself, in another project, or in a circle", async () => {
    const [next, foreign] = [await newTask(), await newTask(otherProject)];
    const post = (dependsOnUuid: string) => callRoute(addDependencyRoute, { uuid: task }, { dependsOnUuid });
    await refuses(() => addTaskDependencyAction(task, task), "A task cannot depend on itself");
    expect(await post(task)).toMatchObject({ status: 400, body: { error: { message: "A task cannot depend on itself" } } });
    await refuses(() => addTaskDependencyAction(task, foreign), "Tasks must belong to the same project");
    expect(await post(foreign)).toMatchObject({ status: 400, body: { error: { message: "Tasks must belong to the same project" } } });
    expect(await addTaskDependencyAction(next, task)).toEqual({ success: true });
    await refuses(() => addTaskDependencyAction(task, next), "Adding this dependency would create a cycle");
    expect(await post(next)).toMatchObject({ status: 409, body: { error: { message: "Adding this dependency would create a cycle" } } });
  });

  it("a move to the project the idea is in", async () => {
    await refuses(() => moveIdeaAction(idea, world.projectUuid), "Idea is already in the target project");
    await refuses(() => moveIdeaPreviewAction(idea, world.projectUuid), "Idea is already in the target project");
  });

  it("a parent that is the idea itself, in another project, or below it", async () => {
    const [child, foreign] = [await world.newIdea(), await world.newIdea()];
    await db.idea.update({ where: { uuid: child }, data: { parentUuid: idea } });
    await db.idea.update({ where: { uuid: foreign }, data: { projectUuid: otherProject } });
    for (const [parent, text] of [
      [idea, "An idea cannot be its own parent"], [foreign, "Parent idea must be in the same project"], [child, "Cannot set parent: would create a cycle"],
    ]) {
      await refuses(() => setIdeaParentAction(idea, parent), text);
      expect(await callRoute(setParentRoute, { uuid: idea }, { parentUuid: parent }, "PATCH")).toMatchObject({ status: 400, body: { error: { message: text } } });
    }
  });

  it("answers that do not fit the round", async () => {
    await refuses(() => submitElaborationAnswersAction(idea, "none", answer()), "Elaboration round not found");
    const round = await newRound("pending_answers");
    await refuses(() => submitElaborationAnswersAction(idea, round, answer({ questionId: "q9" })), "Question 'q9' not found in round");
    await refuses(() => submitElaborationAnswersAction(idea, round, answer({ selectedOptionId: "z" })), "Invalid option 'z' for question 'q1'");
    await refuses(() => submitElaborationAnswersAction(idea, round, answer({ selectedOptionId: null })),
      "Question 'q1': custom text is required when no option is selected");
    await db.questionRound.update({ where: { uuid: round }, data: { status: "answered" } });
    await refuses(() => submitElaborationAnswersAction(idea, round, answer()), "Round is 'answered', expected 'pending_answers'");
    await db.questionRound.update({ where: { uuid: round }, data: { status: "withdrawn" } });
    await refuses(() => submitElaborationAnswersAction(idea, round, answer()), "Round is 'withdrawn' and no longer accepts answers");
  });

  it("an elaboration that cannot be verified or skipped yet", async () => {
    await refuses(() => verifyElaborationAction(idea), "Cannot resolve: the Idea has no elaboration rounds");
    await newRound("pending_answers");
    await refuses(() => verifyElaborationAction(idea), "Cannot resolve: 1 round(s) still have unanswered questions");
    await db.idea.update({ where: { uuid: idea }, data: { status: "open" } });
    await refuses(() => skipElaborationAction(idea, "clear"), "Cannot skip elaboration from status 'open'");
    await db.idea.update({ where: { uuid: idea }, data: { assigneeUuid: world.outsider.actorUuid } });
    await refuses(() => skipElaborationAction(idea, "clear"), "Only the assigned agent or an idea:admin gateway can skip elaboration");
  });

  it("a reference with a wrong type or link", async () => {
    for (const [over, text] of [
      [{ type: "book" }, "Invalid reference type: book"], [{ url: "file:///etc" }, "Invalid reference url: file:///etc"],
    ] as const) {
      await refuses(() => createReferenceAction({ ...link(), ...over }), text);
      await refuses(() => updateReferenceAction({ uuid: reference, ...over }), text);
      const refusal = { status: 400, body: { error: { message: text } } };
      expect(await callRoute(createReferenceRoute, {}, { ...link(), ...over })).toMatchObject(refusal);
      expect(await callRoute(updateReferenceRoute, { uuid: reference }, over, "PATCH")).toMatchObject(refusal);
    }
  });
});

// The access check of an action answers for a missing item first, so only an item deleted meanwhile reaches these.
it("the services answer 404 for an item that is gone", async () => {
  const [gone, { companyUuid }, actor] = [randomUUID(), world, { actorUuid: world.person.actorUuid, actorType: "user" }];
  for (const [call, message] of [
    [() => addTaskDependency(companyUuid, gone, task), "Task not found"],
    [() => addTaskDependency(companyUuid, task, gone), "Dependency task not found"],
    [() => removeTaskDependency(companyUuid, gone, task), "Task not found"],
    [() => setIdeaParent(gone, null, companyUuid), "Idea not found"],
    [() => setIdeaParent(idea, gone, companyUuid), "Parent idea not found"],
    [() => getElaboration({ companyUuid, ideaUuid: gone }), "Idea not found"],
    [() => skipElaboration({ companyUuid, ideaUuid: gone, reason: "clear", ...actor }), "Idea not found"],
    [() => createReference({ companyUuid, ...link(), targetUuid: gone, createdByType: "user", createdByUuid: actor.actorUuid }), `Target task with UUID ${gone} not found`],
    [() => updateReference(companyUuid, gone, {}), `Reference with UUID ${gone} not found`],
    [() => deleteReference(companyUuid, gone), `Reference with UUID ${gone} not found`],
  ] as const) await expect(call(), message).rejects.toMatchObject({ code: "NOT_FOUND", status: 404, message });
});

it("the MCP tools answer the same texts as before", async () => {
  const agent = await adminAgent(world);
  state.auth = agent;
  const { call } = mcpTools((server) => registerPmTools(server, agent));
  for (const [tool, input, text] of [
    ["chorus_pm_update_document_draft", { proposalUuid: proposal, draftUuid: "none", title: "New" }, "Failed to update document draft: Document draft not found"],
    ["chorus_pm_add_task_draft", { proposalUuid: proposal, title: "One" }, `Failed to add task draft: ${ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE}`],
    ["chorus_update_reference", { uuid: reference, url: "ftp://x" }, "Failed to update reference: Invalid reference url: ftp://x"],
  ] as const) expect(await call(tool, input)).toEqual({ isError: true, text });
});
