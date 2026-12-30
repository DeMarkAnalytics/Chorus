// The sets of a proposal's task drafts, from the draft to approval and back, on PGlite, and on PostgreSQL when RESEARCH_DATABASE_URL is set.
import { PGlite } from "@electric-sql/pglite";
import { createTranslator } from "next-intl";
import { MAX_TASK_DRAFTS_PER_SET } from "@/types/task-set";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import en from "../../../messages/en.json";
import { PUT as putTaskSets } from "@/app/api/proposals/[uuid]/task-sets/route";
import {
  adminAgent, callRoute, createWorld, isOperation, mcpTools, migrationSql, overlapCalls, startDatabase, startPostgresDatabase, type World,
} from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as object | null }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), getAuthContext: async () => state.auth && { ...state.auth } }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth && { ...state.auth } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getTranslations: async (namespace: "proposalValidation") => createTranslator({ locale: "en", messages: en, namespace }) }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = "task-set-drafts";
const backends = [
  { name: "PGlite", start: startDatabase, concurrent: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "task_set_drafts", APP), concurrent: true }] : []),
];

type Input = { title: string; reason?: string; taskDraftUuids: string[] };
const task = (uuid: string, dependsOnDraftUuids: string[] = []) =>
  ({ uuid, title: `Task ${uuid}`, description: "d", dependsOnDraftUuids, acceptanceCriteriaItems: [{ description: "works" }] });
const TASKS = [task("a"), task("b", ["a"]), task("c", ["b"])];
const TWO: Input[] = [
  { title: "Library", taskDraftUuids: ["a", "b"] },
  { title: "App", reason: "Needs the published library", taskDraftUuids: ["c"] },
];

describe.each(backends)("sets of task drafts on $name", { timeout: 30_000 }, ({ start, concurrent }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let ideaUuid: string;
  let draft: string;
  let proposals: typeof import("../proposal.service");
  let actions: typeof import("@/app/(dashboard)/projects/[uuid]/proposals/[proposalUuid]/actions");
  let registerPmTools: typeof import("@/mcp/tools/pm").registerPmTools;
  let ideas: typeof import("../idea.service");
  let evaluateSets: typeof import("../task-set.service").evaluateSets;
  let patchIdea: unknown;

  beforeAll(async () => {
    backend = start();
    ({ db } = await backend);
    state.db = db;
    proposals = await import("../proposal.service");
    actions = await import("@/app/(dashboard)/projects/[uuid]/proposals/[proposalUuid]/actions");
    ({ registerPmTools } = await import("@/mcp/tools/pm"));
    ideas = await import("../idea.service");
    ({ evaluateSets } = await import("../task-set.service"));
    ({ PATCH: patchIdea } = await import("@/app/api/ideas/[uuid]/route"));
  }, 60_000);
  afterAll(async () => { await (await backend?.catch(() => undefined))?.stop(); }, 60_000);

  const newDraft = async (inputUuids = [ideaUuid], tasks: object[] = TASKS) => {
    const uuid = await w.newProposal(inputUuids, { status: "draft" });
    await db.proposal.update({ where: { uuid }, data: { taskDrafts: tasks as never } });
    return uuid;
  };
  beforeEach(async () => {
    w = await createWorld(db);
    ideaUuid = await w.newIdea();
    await db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: true } });
    draft = await newDraft();
    state.auth = w.person;
    vi.clearAllMocks();
  });

  const tools = async (roles = ["pm_agent"]) => {
    const agent = await w.newAgent("Planner", roles);
    return mcpTools((server) => registerPmTools(server, agent));
  };
  const set = (sets: Input[], proposalUuid = draft) => proposals.setProposalTaskSets(proposalUuid, w.companyUuid, w.projectUuid, sets);
  const stored = async (proposalUuid = draft) =>
    (await proposals.getProposal(w.companyUuid, proposalUuid))!.taskSetDrafts.map(({ title, reason, taskDraftUuids }) => ({ title, reason, taskDraftUuids }));
  const TWO_STORED = [{ ...TWO[0], reason: null }, TWO[1]];
  const setIssues = async (proposalUuid = draft) =>
    (await proposals.validateProposal(w.companyUuid, proposalUuid)).issues.filter(({ id }) => id.includes("-SET-"));
  const approve = (proposalUuid = draft) => proposals.approveProposal(proposalUuid, w.companyUuid, w.person.actorUuid, null, "user");
  const makePending = (...uuids: string[]) => db.proposal.updateMany({ where: { uuid: { in: uuids } }, data: { status: "pending" } });
  const rows = (proposalUuid = draft) => db.taskSet.findMany({ where: { proposalUuid }, orderBy: { position: "asc" } });

  describe("the tool", () => {
    it("replaces all sets, and removes them with an empty list", async () => {
      const { call } = await tools();
      const result = await call("chorus_pm_set_task_sets", { proposalUuid: draft, sets: [{ ...TWO[0], title: " Library " }, TWO[1]] });
      expect(JSON.parse(result.text)).toMatchObject({ proposalUuid: draft, taskSetDrafts: TWO_STORED });
      expect(await stored()).toEqual(TWO_STORED);
      expect(bus.emitChange).toHaveBeenLastCalledWith(expect.objectContaining({ entityType: "proposal", entityUuid: draft, action: "updated" }));
      await call("chorus_pm_set_task_sets", { proposalUuid: draft, sets: [{ title: "Other", taskDraftUuids: ["a", "a"] }] });
      expect(await stored()).toEqual([{ title: "Other", reason: null, taskDraftUuids: ["a"] }]);
      await call("chorus_pm_set_task_sets", { proposalUuid: draft, sets: [] });
      expect(await stored()).toEqual([]);
      expect(await setIssues()).toEqual([]);
    });

    it("takes the longest title and reason and ten sets", async () => {
      const longest = Array.from({ length: 10 }, () => ({ title: "t".repeat(80), reason: "r".repeat(200), taskDraftUuids: [] }));
      await set(longest);
      expect(await stored()).toEqual(longest);
    });

    it("accepts the task draft UUID limit and refuses one extra UUID over MCP and REST", async () => {
      const { call } = await tools();
      const taskDraftUuids = Array.from({ length: MAX_TASK_DRAFTS_PER_SET }, (_, index) => `task-${index}`);
      const sets = [{ title: "Library", taskDraftUuids }];
      expect(await call("chorus_pm_set_task_sets", { proposalUuid: draft, sets })).toMatchObject({ isError: false });
      expect(await callRoute(putTaskSets, { uuid: draft }, { sets }, "PUT")).toMatchObject({ status: 200 });

      const oversized = [{ title: "Too large", taskDraftUuids: [...taskDraftUuids, taskDraftUuids[0]] }];
      await expect(call("chorus_pm_set_task_sets", { proposalUuid: draft, sets: oversized }))
        .rejects.toThrow(/taskDraftUuids[\s\S]*1000/);
      expect(await callRoute(putTaskSets, { uuid: draft }, { sets: oversized }, "PUT")).toMatchObject({
        status: 422, body: { error: { code: "VALIDATION_ERROR", message: expect.stringContaining("taskDraftUuids in set 1 can have up to 1000 entries") } },
      });
      expect(await stored()).toEqual([{ ...sets[0], reason: null }]);
    });

    it("keeps the saved sets when the authorized project has changed", async () => {
      await set(TWO);
      const destination = await w.newProject("Destination");
      await db.proposal.update({ where: { uuid: draft }, data: { projectUuid: destination } });
      await expect(set([])).rejects.toMatchObject({ status: 409, code: "CONFLICT", message: expect.stringContaining("changed projects") });
      expect(await stored()).toEqual(TWO_STORED);
    });

    it.each<[string, Input[], string]>([
      ["a title of 81 characters", [{ ...TWO[0], title: "t".repeat(81) }], "80 characters"],
      ["a reason of 201 characters", [TWO[0], { ...TWO[1], reason: "r".repeat(201) }], "200 characters"],
      ["an empty title", [{ ...TWO[0], title: "  " }], "needs a title"],
      ["eleven sets", Array.from({ length: 11 }, () => TWO[0]), "up to 10 sets"],
    ])("refuses %s and keeps the sets", async (_name, sets, message) => {
      await set(TWO);
      expect(await (await tools()).call("chorus_pm_set_task_sets", { proposalUuid: draft, sets })).toEqual({ isError: true, text: expect.stringContaining(message) });
      await expect(set(sets)).rejects.toMatchObject({ status: 422 });
      expect(await stored()).toEqual(TWO_STORED);
    });

    it.each(["pending", "approved", "closed"])("is refused when the proposal is %s", async (status) => {
      await set(TWO);
      await db.proposal.update({ where: { uuid: draft }, data: { status } });
      expect(await (await tools()).call("chorus_pm_set_task_sets", { proposalUuid: draft, sets: [] })).toEqual({ isError: true, text: expect.stringContaining("not in draft status") });
      expect(await stored()).toEqual(TWO_STORED);
    });

    it("needs proposal:write, and a proposal of the same company", async () => {
      expect((await tools(["developer_agent"])).names).not.toContain("chorus_pm_set_task_sets");
      await expect(proposals.setProposalTaskSets(draft, (await createWorld(db)).companyUuid, w.projectUuid, TWO)).rejects.toThrow("not found");
      expect(await stored()).toEqual([]);
    });
  });

  it("returns the sets in every section and in the list", async () => {
    await set(TWO);
    for (const section of ["basic", "documents", "tasks", "full"] as const) {
      expect(await proposals.getProposalSection(w.companyUuid, draft, section)).toMatchObject({ section, taskSetDrafts: TWO_STORED });
    }
    expect(await actions.getProposalDraftsAction(draft)).toMatchObject({ status: "draft", taskSetDrafts: TWO_STORED });
    const { proposals: listed } = await proposals.listProposals({ companyUuid: w.companyUuid, projectUuid: w.projectUuid, skip: 0, take: 10 });
    expect(listed.find(({ uuid }) => uuid === draft)).toMatchObject({ taskSetDrafts: TWO_STORED });
  });

  it("takes a removed task draft out of its set", async () => {
    await set(TWO);
    await proposals.removeTaskDraft(draft, w.companyUuid, "b");
    expect(await stored()).toEqual([{ ...TWO_STORED[0], taskDraftUuids: ["a"] }, TWO_STORED[1]]);
    await proposals.removeTaskDraft(draft, w.companyUuid, "c");
    expect(await setIssues()).toMatchObject([{ id: "E-SET-EMPTY", field: "App", params: { position: "2" } }, { id: "W-SET-NO-DEP" }]);
  });

  describe("the submission check", () => {
    const refused = async (issue: object) => {
      const issues = await setIssues();
      expect(issues.filter(({ level }) => level === "error")).toMatchObject([issue]);
      await expect(proposals.submitProposal(draft, w.companyUuid)).rejects.toBeInstanceOf(proposals.ProposalValidationError);
      expect(await db.proposal.findUnique({ where: { uuid: draft } })).toMatchObject({ status: "draft" });
    };

    it("finds nothing wrong with two good sets", async () => {
      await set(TWO);
      expect(await setIssues()).toEqual([]);
      await proposals.submitProposal(draft, w.companyUuid);
      expect(await db.proposal.findUnique({ where: { uuid: draft } })).toMatchObject({ status: "pending" });
    });

    it.each<[string, Input[], object]>([
      ["a single set", [{ ...TWO[0], taskDraftUuids: ["a", "b", "c"] }], { id: "E-SET-COUNT" }],
      ["a later set without a reason", [TWO[0], { ...TWO[1], reason: " " }], { id: "E-SET-REASON", field: "App", params: { position: "2" } }],
      ["a set without tasks", [...TWO, { title: "Later", reason: "r", taskDraftUuids: [] }], { id: "E-SET-EMPTY", field: "Later", params: { position: "3" } }],
      ["a task in no set", [{ ...TWO[0], taskDraftUuids: ["a"] }, TWO[1]], { id: "E-SET-TASK", field: "Task b", params: { problem: "none" } }],
      ["a task in two sets", [TWO[0], { ...TWO[1], taskDraftUuids: ["b", "c"] }], { id: "E-SET-TASK", field: "Task b", params: { problem: "several" } }],
      ["an unknown draft", [TWO[0], { ...TWO[1], taskDraftUuids: ["c", "gone"] }], { id: "E-SET-TASK", field: "App", params: { problem: "unknown", position: "2" } }],
      ["a task that depends on a later set", [{ ...TWO[0], taskDraftUuids: ["a", "c"] }, { ...TWO[1], taskDraftUuids: ["b"] }],
        { id: "E-SET-ORDER", field: "Task c", params: { position: "1", other: "Task b", otherPosition: "2" } }],
    ])("refuses %s", async (_name, sets, issue) => {
      await set(sets);
      await refused(issue);
    });

    it.each(["pending", "approved"])("refuses sets when a %s proposal of the idea has sets", async (status) => {
      const other = await newDraft();
      await set(TWO, other);
      await set(TWO);
      expect(await setIssues()).toEqual([]);
      await makePending(other);
      if (status === "approved") await approve(other);
      await refused({ id: "E-SET-OTHER" });
      await set([]);
      expect(await setIssues()).toEqual([]);
    });

    it("counts only the first input idea of the other proposal, and only its sets", async () => {
      const second = await newDraft([await w.newIdea(), ideaUuid]);
      await set(TWO, second);
      await makePending(second, await newDraft());
      await set(TWO);
      expect(await setIssues()).toEqual([]);
    });

    it.each<[string, () => Promise<unknown>, string]>([
      ["no task in a later set depends on an earlier one", () => db.proposal.update({ where: { uuid: draft }, data: { taskDrafts: [task("a"), task("b", ["a"]), task("c")] } }), "W-SET-NO-DEP"],
      ["the idea doesn't use its own branch", () => db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: false } }), "W-SET-OFF"],
      ["the idea is gone", () => db.idea.delete({ where: { uuid: ideaUuid } }), "W-SET-OFF"],
      ["the idea is in another project", async () => db.idea.update({ where: { uuid: ideaUuid }, data: { projectUuid: await w.newProject("elsewhere") } }), "W-SET-OFF"],
    ])("only warns when %s", async (_name, change, id) => {
      await set(TWO);
      await change();
      expect(await setIssues()).toMatchObject([{ id, level: "warning" }]);
      await proposals.submitProposal(draft, w.companyUuid);
    });
  });

  describe("approval", () => {
    it("creates the sets in order and links every task to its set", async () => {
      await set(TWO);
      await makePending(draft);
      await approve();
      const [first, second] = await rows();
      expect(await rows()).toMatchObject([
        { position: 1, title: "Library", reason: null, status: "active", companyUuid: w.companyUuid },
        { position: 2, title: "App", reason: "Needs the published library", status: "active" },
      ]);
      const tasks = await db.task.findMany({ where: { proposalUuid: draft }, orderBy: { title: "asc" }, select: { title: true, taskSetUuid: true } });
      expect(tasks).toEqual([
        { title: "Task a", taskSetUuid: first.uuid }, { title: "Task b", taskSetUuid: first.uuid }, { title: "Task c", taskSetUuid: second.uuid },
      ]);
    });

    it("creates no set for a proposal without sets", async () => {
      await makePending(draft);
      await approve();
      expect(await rows()).toEqual([]);
      expect(await db.task.count({ where: { proposalUuid: draft, taskSetUuid: null } })).toBe(3);
    });

    it("leaves neither tasks nor sets when it fails later", async () => {
      await set(TWO);
      await db.proposal.update({ where: { uuid: draft }, data: { status: "pending", taskDrafts: [TASKS[0], TASKS[1], { ...TASKS[2], acceptanceCriteriaItems: [{ description: 7 }] }] as never } });
      await expect(approve()).rejects.toThrow("acceptanceCriteriaItems");
      expect(await rows()).toEqual([]);
      expect(await db.task.count({ where: { proposalUuid: draft } })).toBe(0);
      expect(await db.proposal.findUnique({ where: { uuid: draft } })).toMatchObject({ status: "pending" });
    });

    it("approves only the first of two pending proposals with sets, and says why", async () => {
      const other = await newDraft();
      for (const uuid of [draft, other]) await set(TWO, uuid);
      await makePending(draft, other);
      await approve();
      expect(await actions.approveProposalAction(other)).toEqual({ success: false, error: en.proposalValidation["E-SET-OTHER"] });
      await expect(approve(other)).rejects.toMatchObject({ status: 409, code: "TASK_SET_CHECK_FAILED", details: { issues: [{ id: "E-SET-OTHER" }] } });
      expect(await rows(other)).toEqual([]);
      expect(await db.task.count({ where: { proposalUuid: other } })).toBe(0);
    });

    it("returns the code and the issues over MCP", async () => {
      const other = await newDraft();
      for (const uuid of [draft, other]) await set(TWO, uuid);
      await makePending(draft, other);
      await approve();
      const agent = await adminAgent(w);
      const { registerAdminTools } = await import("@/mcp/tools/admin");
      const { isError, text } = await mcpTools((server) => registerAdminTools(server, agent)).call("chorus_admin_approve_proposal", { proposalUuid: other });
      expect(isError).toBe(true);
      expect(JSON.parse(text)).toEqual({ error: {
        code: "TASK_SET_CHECK_FAILED", message: expect.stringContaining("already has sets"), issues: [expect.objectContaining({ id: "E-SET-OTHER", level: "error" })],
      } });
      expect(await db.proposal.findUnique({ where: { uuid: other } })).toMatchObject({ status: "pending" });
    });

    // Proposals of one project wait for the project's lock. In two projects only the lock on the idea keeps them apart.
    it.runIf(concurrent).each(["one project", "two projects"])("lets one of two win at the same moment in %s", async (where) => {
      const other = await newDraft();
      for (const uuid of [draft, other]) await set(TWO, uuid);
      await makePending(draft, other);
      if (where === "two projects") await db.proposal.update({ where: { uuid: other }, data: { projectUuid: await w.newProject("other") } });
      const [first, second] = await overlapCalls(
        db, APP, (client) => { state.db = client; }, () => approve(), { after: isOperation("TaskSet", "createMany") }, () => approve(other),
      ).finally(() => { state.db = db; });
      expect(first.error).toBeUndefined();
      expect(second.error).toMatchObject({ code: "TASK_SET_CHECK_FAILED" });
      expect([(await rows()).length, (await rows(other)).length]).toEqual([2, 0]);
    });
  });

  describe("keeping the idea's own branch on", () => {
    const choice = async (uuid = ideaUuid) => {
      const { useFeatureBranch, useFeatureBranchSetByType } = await db.idea.findUniqueOrThrow({ where: { uuid } });
      return [useFeatureBranch, useFeatureBranchSetByType];
    };
    /** The idea has no choice of its own and uses a branch because its project says so. */
    const inherit = async (uuid = ideaUuid) => {
      await db.project.update({ where: { uuid: w.projectUuid }, data: { featureBranchPerIdea: true } });
      await db.idea.update({ where: { uuid }, data: { useFeatureBranch: null, useFeatureBranchSetByType: null } });
    };
    const approveSets = async (proposalUuid = draft, approver = { uuid: w.person.actorUuid, type: "user" }) => {
      await set(TWO, proposalUuid);
      await makePending(proposalUuid);
      await proposals.approveProposal(proposalUuid, w.companyUuid, approver.uuid, null, approver.type);
    };
    const secondWaits = async (proposalUuid = draft) => (await evaluateSets(db as never, proposalUuid))[1]?.state === "waiting";
    const byAgent = (agent: { actorUuid: string }) => ({ actorType: "agent", actorUuid: agent.actorUuid });
    const newTheme = async (useFeatureBranch: boolean | null = null) => {
      const uuid = await w.newIdea({ title: "Theme" });
      await db.idea.update({ where: { uuid }, data: { isContainer: true, useFeatureBranch } });
      return uuid;
    };
    const KEPT = { status: 409, code: "CONFLICT", details: { reason: "feature_branch_kept_for_sets" } };

    it("approval saves the choice of an idea that only inherits it, as the choice of the person who approved", async () => {
      await inherit();
      await approveSets();
      expect(await choice()).toEqual([true, "user"]);
      expect(await secondWaits()).toBe(true);
    });

    it("an agent that approves is saved as the one who set it", async () => {
      await inherit();
      const admin = await adminAgent(w);
      await approveSets(draft, { uuid: admin.actorUuid, type: "agent" });
      expect(await choice()).toEqual([true, "agent"]);
    });

    it("leaves a stored choice, an idea whose branch is off, and an idea whose proposal has no sets as they are", async () => {
      await approveSets();
      expect(await choice()).toEqual([true, null]);

      const off = await w.newIdea({ title: "Off" });
      await approveSets(await newDraft([off]));
      expect(await choice(off)).toEqual([null, null]);

      const plainIdea = await w.newIdea({ title: "Plain" });
      await inherit(plainIdea);
      const plain = await newDraft([plainIdea]);
      await makePending(plain);
      await approve(plain);
      expect(await choice(plainIdea)).toEqual([null, null]);
    });

    it.each<[string, (agent: { actorUuid: string }) => Promise<unknown>]>([
      ["a parent whose default is off", async (agent) =>
        ideas.setIdeaParent(ideaUuid, await newTheme(false), w.companyUuid, byAgent(agent))],
      ["a move to a project whose default is off", async (agent) =>
        ideas.moveIdea(w.companyUuid, ideaUuid, await w.newProject("elsewhere"), agent.actorUuid, "agent")],
    ])("after that, %s leaves the second set waiting", async (_name, change) => {
      await inherit();
      await approveSets();
      await change(await adminAgent(w));
      expect(await secondWaits()).toBe(true);
    });

    it.each<[string, { useFeatureBranch?: boolean | null; isContainer?: boolean }]>([
      ["turn the option off", { useFeatureBranch: false }],
      ["clear the choice", { useFeatureBranch: null }],
      ["make the idea a theme", { isContainer: true }],
    ])("an agent can't %s while the sets are active, also when an agent approved them", async (_name, change) => {
      const admin = await adminAgent(w);
      await approveSets(draft, { uuid: admin.actorUuid, type: "agent" });
      const theme = await newTheme();
      const { call } = await tools();
      // Over MCP it is refused before the new parent is saved.
      expect(await call("chorus_edit_idea", { ideaUuid, parentUuid: theme, ...change })).toEqual({ isError: true, text: expect.stringContaining("Ask a person") });
      await expect(ideas.updateIdea(ideaUuid, w.companyUuid, change, byAgent(admin))).rejects.toMatchObject(KEPT);
      expect(await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } }))
        .toMatchObject({ parentUuid: null, isContainer: false, useFeatureBranch: true, useFeatureBranchSetByType: null });
      expect(await secondWaits()).toBe(true);
    });

    it("an agent can't move another input idea of the proposal, which would take the proposal away from its idea; a person can", async () => {
      const second = await w.newIdea({ title: "Second input" });
      const both = await newDraft([ideaUuid, second]);
      await approveSets(both);
      const elsewhere = await w.newProject("elsewhere");
      const admin = await adminAgent(w);
      await expect(ideas.moveIdea(w.companyUuid, second, elsewhere, admin.actorUuid, "agent"))
        .rejects.toMatchObject({ status: 409, code: "CONFLICT", details: { reason: "task_sets_leave_idea" } });
      expect(await db.proposal.findUniqueOrThrow({ where: { uuid: both } })).toMatchObject({ projectUuid: w.projectUuid });
      expect(await secondWaits(both)).toBe(true);

      // A person's move takes the proposal along and leaves its idea behind, so no set waits any more.
      await ideas.moveIdea(w.companyUuid, second, elsewhere, w.person.actorUuid, "user");
      expect(await db.proposal.findUniqueOrThrow({ where: { uuid: both } })).toMatchObject({ projectUuid: elsewhere });
      expect(await secondWaits(both)).toBe(false);
    });

    it("an agent can move the proposal's own idea, which takes the proposal along, and the sets go on waiting", async () => {
      const second = await w.newIdea({ title: "Second input" });
      const both = await newDraft([ideaUuid, second]);
      await approveSets(both);
      const elsewhere = await w.newProject("elsewhere");
      await ideas.moveIdea(w.companyUuid, ideaUuid, elsewhere, (await adminAgent(w)).actorUuid, "agent");
      expect(await db.proposal.findUniqueOrThrow({ where: { uuid: both } })).toMatchObject({ projectUuid: elsewhere });
      expect(await secondWaits(both)).toBe(true);
    });

    it.each(["without sets", "whose sets were deleted by a revoke"])("an agent can move another input idea of a proposal %s", async (which) => {
      const second = await w.newIdea({ title: "Second input" });
      const both = await newDraft([ideaUuid, second]);
      if (which === "without sets") {
        await makePending(both);
        await approve(both);
      } else {
        await approveSets(both);
        await proposals.revokeProposal(both, w.companyUuid, w.person.actorUuid);
      }
      expect(await db.taskSet.count({ where: { proposalUuid: both } })).toBe(0);
      const elsewhere = await w.newProject("elsewhere");
      await ideas.moveIdea(w.companyUuid, second, elsewhere, (await adminAgent(w)).actorUuid, "agent");
      expect(await db.idea.findUniqueOrThrow({ where: { uuid: second } })).toMatchObject({ projectUuid: elsewhere });
      expect(await db.proposal.findUniqueOrThrow({ where: { uuid: both } })).toMatchObject({ projectUuid: elsewhere });
    });

    it("an agent can move the proposal back into the project of its idea, and the sets wait again", async () => {
      const second = await w.newIdea({ title: "Second input" });
      const both = await newDraft([ideaUuid, second]);
      await approveSets(both);
      const elsewhere = await w.newProject("elsewhere");
      await ideas.moveIdea(w.companyUuid, second, elsewhere, w.person.actorUuid, "user");
      expect(await secondWaits(both)).toBe(false);
      await ideas.moveIdea(w.companyUuid, second, w.projectUuid, (await adminAgent(w)).actorUuid, "agent");
      expect(await db.proposal.findUniqueOrThrow({ where: { uuid: both } })).toMatchObject({ projectUuid: w.projectUuid });
      expect(await secondWaits(both)).toBe(true);
    });

    it("saves nothing on an idea in another project than the proposal, where no set waits, and refuses nothing there", async () => {
      await inherit();
      await db.idea.update({ where: { uuid: ideaUuid }, data: { projectUuid: await w.newProject("elsewhere") } });
      await db.project.updateMany({ where: { companyUuid: w.companyUuid }, data: { featureBranchPerIdea: true } });
      await approveSets();
      expect(await choice()).toEqual([null, null]);
      expect(await secondWaits()).toBe(false);
      await ideas.updateIdea(ideaUuid, w.companyUuid, { useFeatureBranch: false }, byAgent(await adminAgent(w)));
      expect(await choice()).toEqual([false, "agent"]);
    });

    it("saves nothing on a theme, whose choice is the default of its child ideas", async () => {
      await inherit();
      await db.idea.update({ where: { uuid: ideaUuid }, data: { isContainer: true, featureBranchAtStart: true } });
      await approveSets();
      expect(await choice()).toEqual([null, null]);
    });

    it.runIf(concurrent)("an agent's change that arrives while the approval runs waits for it and is refused", async () => {
      await set(TWO);
      await makePending(draft);
      const admin = await adminAgent(w);
      const [approved, changed] = await overlapCalls(
        db, APP, (client) => { state.db = client; }, () => approve(),
        // The approval holds the idea's row and is about to save the sets.
        { before: isOperation("TaskSet", "createMany") },
        () => ideas.updateIdea(ideaUuid, w.companyUuid, { useFeatureBranch: false }, byAgent(admin)),
      ).finally(() => { state.db = db; });
      expect(approved.error).toBeUndefined();
      expect(changed.error).toMatchObject(KEPT);
      expect(await choice()).toEqual([true, null]);
      expect(await secondWaits()).toBe(true);
    });

    it("the refusal reaches REST, and the stored values are accepted", async () => {
      await approveSets();
      const admin = await adminAgent(w);
      state.auth = admin;
      expect(await callRoute(patchIdea, { uuid: ideaUuid }, { useFeatureBranch: false }, "PATCH"))
        .toMatchObject({ status: 409, body: { success: false, error: { code: "CONFLICT", details: KEPT.details } } });
      expect(await callRoute(patchIdea, { uuid: ideaUuid }, { useFeatureBranch: true }, "PATCH")).toMatchObject({ status: 200 });
      const { call } = await tools();
      expect((await call("chorus_edit_idea", { ideaUuid, useFeatureBranch: true, isContainer: false })).isError).toBe(false);
      expect(await secondWaits()).toBe(true);
    });

    it("a person can still change both before work starts", async () => {
      await approveSets();
      const person = { actorType: "user", actorUuid: w.person.actorUuid };
      await ideas.updateIdea(ideaUuid, w.companyUuid, { useFeatureBranch: false }, person);
      expect(await choice()).toEqual([false, "user"]);
      expect(await secondWaits()).toBe(false);
      await ideas.updateIdea(ideaUuid, w.companyUuid, { useFeatureBranch: true, isContainer: true }, person);
      expect(await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).toMatchObject({ isContainer: true, useFeatureBranch: true });
    });

    it("after a revoke a choice that was saved as a person's stays, and an agent still can't change it", async () => {
      await inherit();
      await approveSets();
      await proposals.revokeProposal(draft, w.companyUuid, w.person.actorUuid);
      await expect(ideas.updateIdea(ideaUuid, w.companyUuid, { useFeatureBranch: false }, byAgent(await adminAgent(w))))
        .rejects.toMatchObject({ status: 409, message: expect.stringContaining("A person set") });
      expect(await choice()).toEqual([true, "user"]);
    });

    it("after a revoke the refusal ends, and an idea without sets behaves as before", async () => {
      await approveSets();
      const admin = await adminAgent(w);
      await expect(ideas.updateIdea(ideaUuid, w.companyUuid, { useFeatureBranch: false }, byAgent(admin))).rejects.toMatchObject(KEPT);
      await proposals.revokeProposal(draft, w.companyUuid, w.person.actorUuid);
      await ideas.updateIdea(ideaUuid, w.companyUuid, { useFeatureBranch: false }, byAgent(admin));
      expect(await choice()).toEqual([false, "agent"]);

      const plainIdea = await w.newIdea({ title: "Plain" });
      const plain = await newDraft([plainIdea]);
      await makePending(plain);
      await approve(plain);
      const { call } = await tools();
      expect((await call("chorus_edit_idea", { ideaUuid: plainIdea, useFeatureBranch: true })).isError).toBe(false);
      expect((await call("chorus_edit_idea", { ideaUuid: plainIdea, useFeatureBranch: null, isContainer: true })).isError).toBe(false);
      expect(await db.idea.findUniqueOrThrow({ where: { uuid: plainIdea } })).toMatchObject({ isContainer: true, useFeatureBranch: null });
    });
  });

  describe("afterwards", () => {
    beforeEach(async () => {
      await set(TWO);
      await makePending(draft);
      await approve();
    });

    it("revoking deletes the sets, takes the tasks out of them, and keeps the grouping for the next approval", async () => {
      const unrelated = await newDraft([await w.newIdea()]);
      await set(TWO, unrelated);
      await makePending(unrelated);
      await approve(unrelated);
      await proposals.revokeProposal(draft, w.companyUuid, w.person.actorUuid);
      expect(await rows()).toEqual([]);
      expect(await db.task.count({ where: { proposalUuid: draft, status: "closed", taskSetUuid: null } })).toBe(3);
      expect(await rows(unrelated)).toHaveLength(2);
      expect(await db.task.count({ where: { proposalUuid: unrelated, taskSetUuid: null } })).toBe(0);
      expect(await stored()).toEqual(TWO_STORED);
      await makePending(draft);
      await approve();
      expect(await rows()).toHaveLength(2);
    });

    it("deleting the proposal deletes its sets", async () => {
      await db.proposal.update({ where: { uuid: draft }, data: { status: "closed" } });
      await proposals.deleteProposal(draft, w.companyUuid);
      expect(await rows()).toEqual([]);
    });

    it("deleting the project deletes its sets", async () => {
      const { deleteProject } = await import("../project.service");
      expect(await deleteProject(w.companyUuid, w.projectUuid, w.person)).toBe(true);
      expect(await rows()).toEqual([]);
    });
  });
});

describe("the migration", () => {
  it("keeps existing proposals, tasks and branches, without sets", async () => {
    const database = new PGlite();
    const migrations = await migrationSql();
    const at = migrations.findIndex(({ name }) => name.endsWith("_task_sets"));
    for (const { sql } of migrations.slice(0, at)) await database.exec(sql);
    await database.exec(`
      INSERT INTO "Proposal" ("uuid", "companyUuid", "projectUuid", "title", "inputType", "inputUuids", "taskDrafts", "createdByUuid", "updatedAt")
        VALUES ('p', 'c', 'x', 'Old', 'idea', '["i"]', '[{"uuid":"a"}]', 'u', now());
      INSERT INTO "Task" ("uuid", "companyUuid", "projectUuid", "title", "proposalUuid", "createdByUuid", "updatedAt") VALUES ('t', 'c', 'x', 'Old', 'p', 'u', now());
      INSERT INTO "IdeaBranch" ("uuid", "companyUuid", "repositoryUuid", "branch", "updatedAt") VALUES ('b', 'c', 'r', 'feat/old', now());
    `);
    await database.exec(migrations[at].sql);
    const read = async (sql: string) => (await database.query(sql)).rows;
    expect(await read(`SELECT "title", "taskDrafts", "taskSetDrafts" FROM "Proposal"`)).toEqual([{ title: "Old", taskDrafts: [{ uuid: "a" }], taskSetDrafts: null }]);
    expect(await read(`SELECT "title", "taskSetUuid" FROM "Task"`)).toEqual([{ title: "Old", taskSetUuid: null }]);
    expect(await read(`SELECT "branch", "closedNotifiedAt" FROM "IdeaBranch"`)).toEqual([{ branch: "feat/old", closedNotifiedAt: null }]);
    expect(await read(`SELECT * FROM "TaskSet"`)).toEqual([]);
    await database.close();
  }, 30_000);
});
