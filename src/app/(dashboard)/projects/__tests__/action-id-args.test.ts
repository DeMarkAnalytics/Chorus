// Server actions refuse an ID that is not a string before they read anything: the guards are real here,
// and any use of the database client is recorded.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { INVALID_ARGS } from "@/lib/action-args";

const db = vi.hoisted(() => ({ used: [] as string[] }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy({}, {
    get: (_target, key) => {
      db.used.push(String(key));
      throw new Error(`unexpected database use: ${String(key)}`);
    },
  }),
}));
vi.mock("@/lib/auth-server", () => ({
  getServerAuthContext: vi.fn(async () => ({ type: "user", companyUuid: "c", actorUuid: "u" })),
}));
vi.mock("@/lib/logger", () => {
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  return { default: { ...log, child: () => log } };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import * as project from "../[uuid]/actions";
import * as panels from "../[uuid]/dashboard/panels/actions";
import * as documents from "../[uuid]/documents/actions";
import * as documentDetail from "../[uuid]/documents/[documentUuid]/actions";
import * as ideas from "../[uuid]/ideas/actions";
import * as idea from "../[uuid]/ideas/[ideaUuid]/actions";
import * as ideaActivity from "../[uuid]/ideas/[ideaUuid]/activity-actions";
import * as research from "../[uuid]/ideas/[ideaUuid]/research-actions";
import * as stage from "../[uuid]/ideas/[ideaUuid]/stage-advance-actions";
import * as proposals from "../[uuid]/proposals/actions";
import * as proposal from "../[uuid]/proposals/[proposalUuid]/actions";
import * as references from "../[uuid]/references-actions";
import * as sessions from "../[uuid]/tasks/session-actions";
import * as task from "../[uuid]/tasks/[taskUuid]/actions";
import * as taskActivity from "../[uuid]/tasks/[taskUuid]/activity-actions";
import * as criteria from "../[uuid]/tasks/[taskUuid]/criteria-actions";
import * as dependencies from "../[uuid]/tasks/[taskUuid]/dependency-actions";
import * as source from "../[uuid]/tasks/[taskUuid]/source-actions";
import * as comments from "../comment-actions";
import * as pending from "../../pending/actions";
import * as settings from "../../settings/actions";
import * as projectMutations from "@/actions/project";

type Case = [name: string, act: (id: string) => Promise<unknown>, expected?: unknown];

const NO_INSTANCES = { canPin: false, instances: [], resolvedTarget: null };
const NO_ACTIVITY = { activities: [], total: 0 };
const NO_DRAFTS = { status: null, documentDrafts: [], taskDrafts: [] };
const NO_DEPENDENCIES = { dependsOn: [], dependedBy: [] };
const UNKNOWN = { success: false, errorCode: "unknown" };
const BAD_PROJECT_ARGS = { success: false, error: { code: "VALIDATION_ERROR", message: INVALID_ARGS.error } };
const cwds = (upserts: unknown, clears: unknown) => ({ agentCwds: { upserts, clears } }) as never;

// The ID the guard receives.
const guarded: Case[] = [
  ["project delete", (id) => project.deleteProjectAction(id)],
  ["project update", (id) => project.updateProjectAction(id, cwds([], [])), BAD_PROJECT_ARGS],
  ["project rename", (id) => projectMutations.updateProject(id, {})],
  ["project removal", (id) => projectMutations.deleteProject(id)],
  ["idea read", (id) => panels.getIdeaAction(id)],
  ["task read", (id) => panels.getTaskAction(id)],
  ["idea move", (id) => panels.moveIdeaAction(id, "p")],
  ["idea move preview", (id) => panels.moveIdeaPreviewAction(id, "p")],
  ["proposals of an idea", (id) => panels.getProposalsForIdeaAction(id, "i")],
  ["reports of an idea", (id) => panels.getReportsForIdeaAction(id, "i")],
  ["idea picker", (id) => panels.getProjectIdeasForPickerAction(id)],
  ["idea parent, child", (id) => panels.setIdeaParentAction(id, null)],
  ["document create", (id) => documents.createDocumentAction({ projectUuid: id, title: "t", type: "prd", content: "" })],
  ["document delete", (id) => documents.deleteDocumentAction(id), { success: false, error: "forbidden" }],
  ["document update", (id) => documentDetail.updateDocumentAction(id, "p", "")],
  ["idea create", (id) => ideas.createIdeaAction({ projectUuid: id, title: "t" })],
  ["idea update", (id) => ideas.updateIdeaAction({ ideaUuid: id, projectUuid: "p", title: "t", content: null })],
  ["idea delete", (id) => ideas.deleteIdeaAction(id, "p")],
  ["idea list", (id) => ideas.fetchIdeasAction(id)],
  ["idea claim", (id) => idea.claimIdeaAction(id)],
  ["idea release", (id) => idea.releaseIdeaAction(id)],
  ["idea activity", (id) => ideaActivity.getIdeaActivitiesAction(id), NO_ACTIVITY],
  ["research eligibility", (id) => research.researchEligibilityAction(id), { eligible: false, reason: "unauthorized" }],
  ["research", (id) => research.researchIdeaAction(id), UNKNOWN],
  ["start development", (id) => stage.startDevelopmentAction(id), UNKNOWN],
  ["yolo", (id) => stage.yoloRequestedAction(id), UNKNOWN],
  ["proposal list", (id) => proposals.fetchProposalsAction(id)],
  ["proposal create", (id) => proposals.createProposalAction(id, { title: "t", inputType: "idea", inputUuids: ["i"] })],
  ["proposal approve", (id) => proposal.approveProposalAction(id)],
  ["proposal submit", (id) => proposal.submitProposalAction(id)],
  ["proposal reject", (id) => proposal.rejectProposalAction(id)],
  ["proposal close", (id) => proposal.closeProposalAction(id, "")],
  ["proposal revoke", (id) => proposal.revokeProposalAction(id)],
  ["proposal delete", (id) => proposal.deleteProposalAction(id, "p")],
  ["proposal drafts", (id) => proposal.getProposalDraftsAction(id), NO_DRAFTS],
  ["document draft removal", (id) => proposal.removeDocumentDraftAction(id, "d")],
  ["task draft removal", (id) => proposal.removeTaskDraftAction(id, "d")],
  ["reference list", (id) => references.listReferencesAction("task", id)],
  ["reference create", (id) => references.createReferenceAction({ targetType: "task", targetUuid: id, type: "link", url: "u", title: "t" })],
  ["task sessions", (id) => sessions.getTaskSessionsAction(id)],
  ["task claim", (id) => task.claimTaskAction(id)],
  ["task release", (id) => task.releaseTaskAction(id)],
  ["task release with a reason", (id) => task.releaseInProgressTaskAction(id, "why")],
  ["task hand-off", (id) => task.handoffTaskAction(id, "a", "why")],
  ["task hand-off agents", (id) => task.getHandoffAgentsAction(id), { agents: [] }],
  ["task status", (id) => task.updateTaskStatusAction(id, "open")],
  ["task verify", (id) => task.verifyTaskAction(id)],
  ["task delete", (id) => task.deleteTaskAction(id, "p")],
  ["task create, project", (id) => task.createTaskAction({ projectUuid: id, title: "t" })],
  ["task update, task", (id) => task.updateTaskFieldsAction({ taskUuid: id, projectUuid: "p", title: "t" })],
  ["task idea options", (id) => task.getTaskIdeaOptionsAction(id), { success: false, data: [], hasMore: false, error: "Forbidden" }],
  ["task activity", (id) => taskActivity.getTaskActivitiesAction(id), NO_ACTIVITY],
  ["criteria mark", (id) => criteria.markCriteriaAction(id, [])],
  ["criteria self-check", (id) => criteria.selfCheckCriteriaAction(id, [])],
  ["dependency list", (id) => dependencies.getTaskDependenciesAction(id), NO_DEPENDENCIES],
  ["dependency add, task", (id) => dependencies.addTaskDependencyAction(id, "t")],
  ["dependency removal, task", (id) => dependencies.removeTaskDependencyAction(id, "t")],
  ["dependency candidates", (id) => dependencies.getProjectTasksForDependencyAction(id), { tasks: [] }],
  ["proposal source", (id) => source.getTaskSourceAction(id), null],
  ["idea source", (id) => source.getTaskIdeaSourceAction(id), null],
  ["comment list", (id) => comments.getCommentsAction("task", id)],
  ["comment create", (id) => comments.createCommentAction("task", id, "text")],
  ["comment delete", (id) => comments.deleteCommentAction(id)],
  ["pending approve", (id) => pending.approveProposalFromPending(id, "v")],
  ["pending verify", (id) => pending.verifyTaskFromPending(id, "v")],
  ["pending proposal scope", (id) => pending.getProposalScopeAction(id)],
  ["pending task scope", (id) => pending.getTaskAcceptanceScopeAction(id)],
];

// IDs the guard never sees, or sees too late.
const secondary: Case[] = [
  ["tasks of a proposal", (id) => panels.getTasksForProposalAction("p", id)],
  ["tasks of an idea", (id) => panels.getTasksForIdeaAction("p", id)],
  ["idea to agent", (id) => idea.claimIdeaToAgentAction("i", id)],
  ["idea to user", (id) => idea.claimIdeaToUserAction("i", id)],
  ["idea repin, agent", (id) => idea.reassignIdeaInstanceNoWakeAction("i", id, "n")],
  ["idea repin, instance", (id) => idea.reassignIdeaInstanceNoWakeAction("i", "a", id)],
  ["idea agent instances", (id) => idea.getAgentInstancesAction(id), NO_INSTANCES],
  ["task to agent", (id) => task.claimTaskToAgentAction("t", id)],
  ["task to user", (id) => task.claimTaskToUserAction("t", id)],
  ["task hand-off, agent", (id) => task.handoffTaskAction("t", id, "why")],
  ["task repin, agent", (id) => task.reassignTaskInstanceNoWakeAction("t", id, "n")],
  ["task repin, instance", (id) => task.reassignTaskInstanceNoWakeAction("t", "a", id)],
  ["task agent instances", (id) => task.getAgentInstancesAction(id), NO_INSTANCES],
  ["criterion reset", (id) => criteria.resetCriterionAction("t", id)],
  ["reference update", (id) => references.updateReferenceAction({ uuid: id })],
  ["reference delete", (id) => references.deleteReferenceAction(id)],
  ["worker counts, one task", (id) => sessions.getBatchWorkerCountsAction(["t", id])],
  ["proposal inputs", (id) => proposals.createProposalAction("p", { title: "t", inputType: "idea", inputUuids: ["i", id] })],
  ["project directory, agent", (id) => project.updateProjectAction("p", cwds([{ agentUuid: id, validationRequestUuid: "v" }], [])), BAD_PROJECT_ARGS],
  ["project directory, validation", (id) => project.updateProjectAction("p", cwds([{ agentUuid: "a", validationRequestUuid: id }], [])), BAD_PROJECT_ARGS],
  ["project directory, cleared agent", (id) => project.updateProjectAction("p", cwds([], [id])), BAD_PROJECT_ARGS],
  ["research directory, agent", (id) => research.researchIdeaAction("i", { agentUuid: id, validationRequestUuid: "v" }), UNKNOWN],
  ["research directory, validation", (id) => research.researchIdeaAction("i", { agentUuid: "a", validationRequestUuid: id }), UNKNOWN],
  ["research selection, agent", (id) => research.researchIdeaAction("i", undefined, { agentUuid: id }), UNKNOWN],
  ["start development directory, agent", (id) => stage.startDevelopmentAction("i", { agentUuid: id, validationRequestUuid: "v" }), UNKNOWN],
  ["start development directory, validation", (id) => stage.startDevelopmentAction("i", { agentUuid: "a", validationRequestUuid: id }), UNKNOWN],
  ["yolo directory, agent", (id) => stage.yoloRequestedAction("i", { agentUuid: id, validationRequestUuid: "v" }), UNKNOWN],
  ["yolo directory, validation", (id) => stage.yoloRequestedAction("i", { agentUuid: "a", validationRequestUuid: id }), UNKNOWN],
  ["API key delete", (id) => settings.deleteApiKeyAction(id)],
  ["agent sessions", (id) => settings.getAgentSessionsAction(id)],
  ["session close", (id) => settings.closeSessionAction(id)],
  ["session reopen", (id) => settings.reopenSessionAction(id)],
  ["agent update", (id) => settings.updateAgentAction({ agentUuid: id })],
];

// Optional IDs: omitted, null and "" mean "none", so only other types are refused.
const optional: Case[] = [
  ["idea to agent, instance", (id) => idea.claimIdeaToAgentAction("i", "a", id)],
  ["task to agent, instance", (id) => task.claimTaskToAgentAction("t", "a", id)],
  ["task hand-off, instance", (id) => task.handoffTaskAction("t", "a", "why", id)],
  ["task agent instances, task", (id) => task.getAgentInstancesAction("a", undefined, id), NO_INSTANCES],
  ["task create, idea", (id) => task.createTaskAction({ projectUuid: "p", title: "t", ideaUuid: id })],
  ["task update, idea", (id) => task.updateTaskFieldsAction({ taskUuid: "t", projectUuid: "p", title: "t", ideaUuid: id })],
  ["research selection, instance", (id) => research.researchIdeaAction("i", undefined, { agentUuid: "a", instanceUuid: id }), UNKNOWN],
  ["comment cursor", (id) => comments.getCommentsAction("task", "t", { cursor: id })],
];

const notStrings = [["a number", 42], ["zero", 0], ["an object", {}], ["an array", ["x"]]] as const;
const malformed = [...notStrings, ["null", null], ["undefined", undefined], ["an empty string", ""]] as const;

async function expectRefused(act: Case[1], value: unknown, expected: unknown = INVALID_ARGS) {
  expect(await act(value as string)).toEqual(expected);
  expect(db.used).toEqual([]);
}

beforeEach(() => { db.used.length = 0; });

describe.each(malformed)("an ID that is %s", (_label, value) => {
  it.each([...guarded, ...secondary])("is refused before any lookup: %s", (_name, act, expected) => expectRefused(act, value, expected));
});

describe.each(notStrings)("an optional ID that is %s", (_label, value) => {
  it.each(optional)("is refused before any lookup: %s", (_name, act, expected) => expectRefused(act, value, expected));
});

// The second guard call of an action: the first one is let through.
describe.each(malformed)("a second guarded ID that is %s", (_label, value) => {
  it.each([
    ["idea move", (id: string) => panels.moveIdeaAction("i", id)],
    ["idea move preview", (id: string) => panels.moveIdeaPreviewAction("i", id)],
    ["dependency add", (id: string) => dependencies.addTaskDependencyAction("t", id)],
    ["dependency removal", (id: string) => dependencies.removeTaskDependencyAction("t", id)],
  ])("is refused: %s", async (_name, act) => {
    const access = await import("@/services/project-access.service");
    const first = vi.spyOn(access, "requireEntityAccess").mockResolvedValueOnce({ projectUuid: "p", accessLevel: "editor" });
    await expectRefused(act, value);
    expect(first).toHaveBeenCalledOnce();
    first.mockRestore();
  });
});

const missingArgument: [name: string, act: (input: never) => Promise<unknown>][] = [
  ["project rename", (data) => projectMutations.updateProject("p", data)],
  ["document create", (input) => documents.createDocumentAction(input)],
  ["idea create", (input) => ideas.createIdeaAction(input)],
  ["idea update", (input) => ideas.updateIdeaAction(input)],
  ["proposal create", (data) => proposals.createProposalAction("p", data)],
  ["reference create", (input) => references.createReferenceAction(input)],
  ["reference update", (input) => references.updateReferenceAction(input)],
  ["task create", (input) => task.createTaskAction(input)],
  ["task update", (input) => task.updateTaskFieldsAction(input)],
  ["agent update", (input) => settings.updateAgentAction(input)],
  ["agent create", (input) => settings.createAgentAndKeyAction(input)],
  ["comment text", (content) => comments.createCommentAction("task", "t", content)],
  ["worker counts", (ids) => sessions.getBatchWorkerCountsAction(ids)],
];

describe.each([["null", null], ["undefined", undefined]])("a required argument that is %s", (_label, value) => {
  it.each(missingArgument)("is refused before any lookup: %s", (_name, act) => expectRefused((input) => act(input as never), value));
});

const optionalObject: [name: string, act: (value: never) => Promise<unknown>][] = [
  ["research directory", (value) => research.researchIdeaAction("i", value)],
  ["research selection", (value) => research.researchIdeaAction("i", undefined, value)],
  ["start development directory", (value) => stage.startDevelopmentAction("i", value)],
  ["yolo directory", (value) => stage.yoloRequestedAction("i", value)],
];

describe("an optional argument object", () => {
  it.each(optionalObject.flatMap(([name, act]) => ["", 0, false, {}].map((value) => [name, value, act] as const)))(
    "is refused before any lookup: %s = %j",
    (_name, value, act) => expectRefused((v) => act(v as never), value, UNKNOWN),
  );

  it.each(optionalObject.flatMap(([name, act]) => [undefined, null].map((value) => [name, value, act] as const)))(
    "may be left out: %s = %s",
    async (_name, value, act) => {
      await act(value as never).catch(() => {});
      expect(db.used).not.toEqual([]);
    },
  );
});

describe("omitted and well-formed IDs", () => {
  it.each(optional.flatMap(([name, act]) => [undefined, null, "", "x"].map((id) => [name, id, act] as const)))(
    "still reach the lookup: %s = %j",
    async (_name, id, act) => {
      await act(id as string).catch(() => {});
      expect(db.used).not.toEqual([]);
    },
  );

  it("a parent idea may be null, but not another empty value", async () => {
    await panels.setIdeaParentAction("i", null).catch(() => {});
    expect(db.used).not.toEqual([]);
    db.used.length = 0;
    for (const value of [undefined, "", 0, {}]) {
      await expectRefused((id) => panels.setIdeaParentAction("i", id), value);
    }
  });

  it.each([["no list", undefined], ["a missing entry", { upserts: [null], clears: [] }], ["no cleared list", { upserts: [] }]])(
    "project directories need both lists: %s",
    (_name, agentCwds) => expectRefused(() => project.updateProjectAction("p", { agentCwds } as never), "p", BAD_PROJECT_ARGS),
  );

  it.each([["a set", new Set(["i"])], ["an empty string", ""], ["zero", 0]])("proposal inputs must be a list, not %s", (_name, inputUuids) =>
    expectRefused(() => proposals.createProposalAction("p", { title: "t", inputType: "idea", inputUuids: inputUuids as never }), "p"));
});
