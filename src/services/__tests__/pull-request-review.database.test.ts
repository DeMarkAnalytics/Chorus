// Pull requests that several tasks share: which ones belong together, their review state, recording a final review, and what the tools say.
// Runs the real services on PGlite, and on PostgreSQL when RESEARCH_DATABASE_URL is set.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AgentAuthContext, AuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
import {
  createWorld, isOperation, mcpTools, overlapCalls, startDatabase, startPostgresDatabase, type World,
} from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus, controlEventName: (id: string) => `control:${id}` }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), getAuthContext: async () => state.auth }));
// The background read after each recording would change the host fields that these tests set.
const startRefresh = vi.hoisted(() => vi.fn());
// Without the original, which imports the services that call it: they would get that one.
vi.mock("@/services/idea-branches/refresh", () => ({ startRefresh, refreshBranches: vi.fn(async () => {}), startIdleRefresh: vi.fn(), startIdeaRefresh: vi.fn() }));
// The messages run in the background and would write the same rows as these tests, at their own time.
// Not built from the original: loading it here would give the services that it imports the real functions.
vi.mock("@/services/pull-request-review-notice.service", () => ({ startReviewRefresh: vi.fn(), startReviewRefreshOfTasks: vi.fn(), refreshReviewState: vi.fn() }));
vi.mock("@/services/task-set-notice.service", () => ({ startSetRefresh: vi.fn(), startIdeaSetRefresh: vi.fn() }));

import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPmTools } from "@/mcp/tools/pm";
import { registerPublicTools } from "@/mcp/tools/public";
import { suggestBranchName } from "@/services/idea-branches/branch-name";
import { recordBranch, removeBranchRecord, updateBranchRecord } from "@/services/idea-branches/record.service";
import {
  getReviewScope, LARGE_PULL_REQUEST_FILES, LARGE_PULL_REQUEST_LINES, listReviewGroups, pullRequestsMerged, recordFinalReview, type ReviewGroup,
} from "@/services/pull-request-review.service";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = "pull-request-review";
const backends = [
  { name: "PGlite", start: startDatabase, concurrent: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "pr_review", APP), concurrent: true }] : []),
];

const WEB = "acme/web";
const API = "acme/api";
const PR = (number: number, repo = WEB) => `https://github.com/${repo}/pull/${number}`;
const sha = (digit: string) => digit.repeat(40);
const [A, B, C] = ["a", "b", "c"].map(sha);
const MISSING = "00000000-0000-4000-8000-000000000000";

describe.each(backends)("shared pull requests on $name", { timeout: 30_000 }, ({ start, concurrent }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let ideaUuid: string;
  let proposalUuid: string;
  let branch: string;
  let homer: AgentAuthContext;
  /** Two tasks of the proposal, without a set. */
  let tasks: string[];

  beforeAll(async () => {
    backend = start();
    ({ db } = await backend);
    state.db = db;
  }, 60_000);
  afterAll(async () => { await (await backend?.catch(() => undefined))?.stop(); }, 60_000);

  type TaskData = Partial<Parameters<PrismaClient["task"]["create"]>[0]["data"]>;
  const newTask = async (over: TaskData = {}) => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid, title: "Task", status: "done", createdByUuid: w.person.actorUuid, ...over,
  } as never })).uuid;
  const setStatus = (uuid: string, status: string) => db.task.update({ where: { uuid }, data: { status } });
  const editIdea = (data: object) => db.idea.update({ where: { uuid: ideaUuid }, data });
  type Input = Parameters<typeof recordBranch>[2] & object;
  const record = async (input: Input = {}, target: { taskUuid?: string; ideaUuid?: string } = { ideaUuid }) =>
    (await recordBranch(w.person, target, { repository: WEB, branch, ...input })).uuid;
  /** A pull request that the agent reported with everything that Chorus can use. */
  const report = (number: number, over: object = {}, target?: { taskUuid?: string; ideaUuid?: string }) =>
    record({ pullRequestUrl: PR(number), status: "open", headSha: A, canMerge: true, changedLines: 10, changedFiles: 2, ...over }, target);
  const editRecord = (uuid: string, data: object) => db.ideaBranch.update({ where: { uuid }, data });
  /** What the final review covered, without going through the recording rules. */
  const reviewed = (branchUuid: string, reviewedSha: string | null = A, reviewedAt = new Date()) =>
    db.pullRequestReviewState.upsert({ where: { branchUuid }, create: { branchUuid, reviewedSha, reviewedAt }, update: { reviewedSha, reviewedAt } });
  const groups = () => listReviewGroups(db as never, { companyUuid: w.companyUuid, ideaUuid });
  const group = async (index = 0) => (await groups())[index];
  const statesOf = ({ pullRequests }: ReviewGroup) => Object.fromEntries(pullRequests.map(({ number, state: found }) => [number, found]));
  const newSets = async () => {
    const sets: string[] = [];
    for (const [index, title] of ["Library", "App"].entries()) {
      sets.push((await db.taskSet.create({ data: { companyUuid: w.companyUuid, proposalUuid, position: index + 1, title } })).uuid);
      await db.task.update({ where: { uuid: tasks[index] }, data: { taskSetUuid: sets[index] } });
    }
    return sets;
  };
  const connect = () => db.gitHostConnection.create({ data: { companyUuid: w.companyUuid, hostId: "github", secret: "x", updatedByUuid: w.person.actorUuid } });

  beforeEach(async () => {
    w = await createWorld(db);
    homer = await w.newAgent("Homer", ["pm_agent"]);
    ideaUuid = await w.newIdea({ title: "CSV export" });
    await editIdea({ useFeatureBranch: true, assigneeType: "agent", assigneeUuid: homer.actorUuid });
    branch = suggestBranchName(ideaUuid, "CSV export");
    proposalUuid = await w.newProposal([ideaUuid], { status: "approved" });
    tasks = [await newTask({ title: "Library" }), await newTask({ title: "App" })];
    state.auth = w.person;
    vi.clearAllMocks();
  });

  describe("the state of a pull request", () => {
    // In the order of the rule. Each row also meets the conditions of every row after it, so only the order picks the answer.
    it.each<[string, { status?: string | null; open?: boolean; reviewed?: string | null; head?: string; canMerge?: boolean }]>([
      ["merged", { status: "merged", open: true, reviewed: null, head: B }],
      ["closed", { status: "closed", open: true, reviewed: null, head: B }],
      ["unknown", { status: null, open: true, reviewed: null, head: B }],
      ["draft", { status: "draft", open: true, reviewed: null, head: B }],
      ["not_finished", { open: true, head: B }],
      ["not_finished", { reviewed: null, head: B }],
      ["new_commits", { head: B }],
      ["new_commits", { head: undefined }],
      ["ready", { head: A }],
      ["ready", { status: "approved", head: A }],
      ["in_review", { head: A, canMerge: false }],
      ["in_review", { head: A, canMerge: undefined }],
    ])("%s: %o", async (expected, { status = "open", open = false, reviewed: covered = A, ...facts }) => {
      const uuid = await report(1, { status: status ?? "open", canMerge: true, ...facts, headSha: facts.head, head: undefined, ...("canMerge" in facts && { canMerge: facts.canMerge }) });
      if (status === null) await editRecord(uuid, { reportedStatus: null });
      await reviewed(uuid, covered);
      if (open) await setStatus(tasks[1], "to_verify");
      expect(statesOf(await group())).toEqual({ 1: expected });
    });

    it("counts a closed task as finished", async () => {
      await reviewed(await report(1));
      await setStatus(tasks[1], "closed");
      expect(await group()).toMatchObject({ tasks: { finished: 2, total: 2 }, pullRequests: [{ state: "ready" }] });
    });

    it("says that a pull request is too large from either limit on, and only while it is open", async () => {
      const size = async (changedLines?: number, changedFiles?: number, status = "open") => {
        await report(1, { changedLines, changedFiles, status });
        return (await group()).pullRequests[0].size;
      };
      const [lines, files] = [LARGE_PULL_REQUEST_LINES, LARGE_PULL_REQUEST_FILES];
      expect([lines, files]).toEqual([10_000, 150]);
      expect(await size(lines - 1, files - 1)).toEqual({ lines: lines - 1, files: files - 1, tooLarge: false });
      for (const status of ["draft", "open", "approved"]) {
        expect(await size(lines, 1, status)).toMatchObject({ tooLarge: true });
        expect(await size(1, files, status)).toMatchObject({ tooLarge: true });
      }
      expect(await size(lines, files, "closed")).toMatchObject({ tooLarge: false });
      expect(await size(lines, files, "merged")).toMatchObject({ tooLarge: false });
      expect(await size(lines, undefined)).toBeNull();
    });
  });

  describe("leaving draft", () => {
    const draft = (number: number, over: object = {}, target?: { taskUuid?: string }) => report(number, { status: "draft", ...over }, target);
    const leave = async (index = 0) => { const { canLeaveDraft, missing } = await group(index); return { canLeaveDraft, missing }; };
    const YES = { canLeaveDraft: true, missing: [] };
    const no = (...missing: string[]) => ({ canLeaveDraft: false, missing });

    it("one repository: every condition that isn't met is named", async () => {
      const uuid = await record();
      await setStatus(tasks[0], "to_verify");
      expect(await leave()).toEqual(no("tasks_open", "pull_request"));
      await draft(1);
      expect(await leave()).toEqual(no("tasks_open", "final_review"));
      await reviewed(uuid, B);
      expect(await leave()).toEqual(no("tasks_open", "new_commits"));
      await reviewed(uuid);
      expect(await leave()).toEqual(no("tasks_open"));
      await setStatus(tasks[0], "done");
      expect(await leave()).toEqual(YES);
    });

    it("the same without an update of the newest commit", async () => {
      await reviewed(await draft(1, { headSha: undefined }));
      expect(await leave()).toEqual(no("new_commits"));
    });

    it("two repositories: both need a pull request and a review of its newest commit", async () => {
      await reviewed(await draft(1));
      const other = await record({ repository: API });
      expect(await leave()).toEqual(no("pull_request"));
      await draft(7, { repository: API, pullRequestUrl: PR(7, API) });
      expect(await leave()).toEqual(no("final_review"));
      await reviewed(other, B);
      expect(await leave()).toEqual(no("new_commits"));
      await draft(7, { repository: API, pullRequestUrl: PR(7, API), headSha: B });
      expect(await leave()).toEqual(YES);
    });

    it("a merged pull request beside an open one needs no review", async () => {
      await draft(7, { repository: API, pullRequestUrl: PR(7, API), status: "merged" });
      const uuid = await draft(1);
      expect(await leave()).toEqual(no("final_review"));
      await reviewed(uuid);
      expect(await leave()).toEqual(YES);
    });

    it("nothing is missing when everything is merged, and a new pull request is when the only one was closed", async () => {
      await draft(1, { status: "merged" });
      expect(await leave()).toEqual(no());
      await updateBranchRecord(w.person, ideaUuid, (await group()).pullRequests[0].branchUuid, { status: "closed" });
      expect(await leave()).toEqual(no("pull_request"));
    });

    it("a repository whose only pull request was closed holds back the others until it has a new one or its record is removed", async () => {
      await reviewed(await draft(1));
      const other = await draft(7, { repository: API, pullRequestUrl: PR(7, API), status: "closed" });
      expect(await leave()).toEqual(no("pull_request"));
      await reviewed(await draft(8, { repository: API, pullRequestUrl: PR(8, API), branch: "fix/api" }, { taskUuid: tasks[0] }));
      expect(await leave()).toEqual(YES);
      await db.ideaBranch.deleteMany({ where: { branch: "fix/api" } });
      expect(await leave()).toEqual(no("pull_request"));
      await removeBranchRecord(w.person, ideaUuid, other);
      expect(await leave()).toEqual(YES);
    });

    it("with sets, each set on its own", async () => {
      await newSets();
      await setStatus(tasks[1], "in_progress");
      await reviewed(await draft(1));
      await draft(2, { branch: `${branch}-set-2` });
      expect(await groups()).toMatchObject([
        { branch, taskSet: { position: 1, title: "Library" }, tasks: { finished: 1, total: 1 }, canLeaveDraft: true, missing: [] },
        { branch: `${branch}-set-2`, taskSet: { position: 2, title: "App" }, tasks: { finished: 0, total: 1 }, canLeaveDraft: false, missing: ["tasks_open", "final_review"] },
      ]);
    });
  });

  describe("what belongs to a group", () => {
    it("a replacement from another branch counts, and takes the place of the closed pull request", async () => {
      await report(1, { status: "closed" });
      const uuid = await report(2, { branch: "fix/again" }, { taskUuid: tasks[0] });
      expect(await group()).toMatchObject({ branch, missing: ["final_review"], pullRequests: [{ number: 2, branch: "fix/again", state: "not_finished" }] });
      await reviewed(uuid);
      expect(statesOf(await group())).toEqual({ 2: "ready" });
    });

    it("an older closed pull request stays out also when a newer one is merged", async () => {
      await report(1, { status: "closed" });
      await report(2, { status: "merged" });
      expect(await group()).toMatchObject({ merged: true, pullRequests: [{ number: 2 }] });
      expect(pullRequestsMerged(await groups())).toBe(true);
    });

    it("a pull request from another branch that no task of the group has doesn't count", async () => {
      await report(1);
      await report(2, { branch: "fix/other" });
      await report(3, { branch: "fix/design" }, { taskUuid: await newTask({ isDesign: true }) });
      expect(statesOf(await group())).toEqual({ 1: "not_finished" });
    });

    it("a task's own pull request after the merge doesn't count, and its task holds nothing back", async () => {
      await report(1, { status: "merged" }, { taskUuid: tasks[0] });
      const late = await newTask({ status: "in_progress" });
      expect((await group()).tasks).toEqual({ finished: 2, total: 3 });
      await record({ branch: "fix/late" }, { taskUuid: late });
      expect((await group()).tasks).toEqual({ finished: 2, total: 2 });
      await report(2, { branch: "fix/late" }, { taskUuid: late });
      const found = await group();
      expect(found).toMatchObject({ tasks: { finished: 2, total: 2 }, merged: true, missing: [] });
      expect(statesOf(found)).toEqual({ 1: "merged" });
      expect(await getReviewScope(db as never, w.companyUuid, late)).toBeNull();
    });

    it("a merge in one repository leaves a replacement in another one in the group", async () => {
      await report(1, { status: "merged" });
      await report(7, { repository: API, pullRequestUrl: PR(7, API), branch: "fix/api" }, { taskUuid: tasks[0] });
      expect(statesOf(await group())).toEqual({ 1: "merged", 7: "not_finished" });
    });

    it("a task with only a temporary branch still holds the group back", async () => {
      await reviewed(await report(1));
      await setStatus(tasks[0], "in_progress");
      await record({ branch: `chorus-task/${tasks[0]}` }, { taskUuid: tasks[0] });
      expect(await group()).toMatchObject({ tasks: { finished: 1, total: 2 }, pullRequests: [{ state: "not_finished" }] });
    });

    it("the tasks of the idea: linked quick tasks too, but no design task and none of another idea or project", async () => {
      await report(1);
      expect((await group()).tasks.total).toBe(2);
      await newTask({ proposalUuid: null, ideaUuid });
      expect((await group()).tasks.total).toBe(3);
      await newTask({ isDesign: true });
      await newTask({ ideaUuid: await w.newIdea() });
      await newTask({ proposalUuid: await w.newProposal([await w.newIdea(), ideaUuid], { status: "approved" }) });
      await newTask({ projectUuid: await w.newProject("elsewhere") });
      expect((await group()).tasks.total).toBe(3);
    });

    it("quick tasks and tasks without a set belong to the first set", async () => {
      await newSets();
      await newTask({ proposalUuid: null, ideaUuid });
      await newTask();
      await report(1);
      await report(2, { branch: `${branch}-set-2` });
      expect((await groups()).map((found) => found.tasks.total)).toEqual([3, 1]);
    });

    it("the branch of one set never counts for another one", async () => {
      await newSets();
      await report(1);
      await report(2, { branch: `${branch}-set-2` }, { taskUuid: tasks[0] });
      expect((await groups()).map(statesOf)).toEqual([{ 1: "not_finished" }, { 2: "not_finished" }]);
    });

    it.each<[string, () => Promise<unknown>]>([
      ["the option is off", () => editIdea({ useFeatureBranch: false })],
      ["the idea is a theme", () => editIdea({ isContainer: true })],
      ["nothing is recorded", () => db.ideaBranch.deleteMany({ where: { companyUuid: w.companyUuid } })],
      ["only another branch is recorded", () => db.ideaBranch.updateMany({ where: { companyUuid: w.companyUuid }, data: { branch: "fix/other" } })],
    ])("no group while %s", async (_name, change) => {
      await report(1);
      expect(await groups()).toHaveLength(1);
      await change();
      expect(await groups()).toEqual([]);
      expect(pullRequestsMerged(await groups())).toBeNull();
    });

    it("pullRequestsMerged is false while a repository of any group still needs a merge", async () => {
      await newSets();
      const merged = async () => pullRequestsMerged(await groups());
      await record();
      expect(await merged()).toBeNull();
      await report(1, { status: "merged" });
      expect(await merged()).toBe(true);
      await record({ branch: `${branch}-set-2` });
      expect(await merged()).toBe(false);
      await report(2, { branch: `${branch}-set-2`, status: "merged" });
      expect(await merged()).toBe(true);
      await report(7, { repository: API, pullRequestUrl: PR(7, API), status: "closed" });
      expect(await merged()).toBe(false);
    });
  });

  describe("where the facts come from", () => {
    const host = { hostStatus: "open", headSha: A, canMerge: true, additions: 4, deletions: 3, changedFiles: 2, hostReadAt: new Date(), hostError: null };

    it("without a connection, a complete report gives the same states and names who reported it", async () => {
      const byState = async (over: object) => { await report(1, over); return (await group()).pullRequests[0]; };
      const uuid = await report(1);
      await reviewed(uuid);
      const { reportedAt } = await db.ideaBranch.findUniqueOrThrow({ where: { uuid } });
      expect((await group()).pullRequests[0]).toEqual({
        branchUuid: uuid, repository: WEB, branch, number: 1, url: PR(1), state: "ready", headSha: A, reviewedSha: A, reviewedAt: expect.any(String), reviewedBy: null,
        size: { lines: 10, files: 2, tooLarge: false }, source: "report", at: reportedAt!.toISOString(), by: { type: "user", uuid: w.person.actorUuid, name: "person" },
      });
      expect(await byState({ canMerge: false })).toMatchObject({ state: "in_review" });
      expect(await byState({ headSha: B })).toMatchObject({ state: "new_commits" });
      expect(await byState({ status: "merged" })).toMatchObject({ state: "merged" });
    });

    it("a report replaces every fact of the one before it, so one without a commit is never ready", async () => {
      const uuid = await report(1);
      await reviewed(uuid);
      expect(statesOf(await group())).toEqual({ 1: "ready" });
      await record({ status: "open", canMerge: true });
      expect((await group()).pullRequests[0]).toMatchObject({ state: "new_commits", headSha: null, size: null });
      await report(1);
      await updateBranchRecord(w.person, ideaUuid, uuid, { status: "approved" });
      expect((await group()).pullRequests[0]).toMatchObject({ state: "new_commits", headSha: null, size: null });
      expect(await db.ideaBranch.findUniqueOrThrow({ where: { uuid } })).toMatchObject({ reportedCanMerge: null, reportedLines: null, reportedFiles: null });
    });

    it("with a connection only the host counts, and nothing of a newer report is mixed in", async () => {
      await connect();
      const uuid = await report(1, { headSha: B, changedLines: 20_000 });
      await reviewed(uuid);
      await editRecord(uuid, host);
      expect((await group()).pullRequests[0]).toMatchObject({
        state: "ready", headSha: A, size: { lines: 7, files: 2, tooLarge: false }, source: "host", at: host.hostReadAt.toISOString(), by: null,
      });
      await editRecord(uuid, { headSha: null, additions: null });
      expect((await group()).pullRequests[0]).toMatchObject({ state: "new_commits", headSha: null, size: null });
    });

    it("a report that doesn't say whether it can merge isn't filled up from the host's older answer", async () => {
      const uuid = await report(1, { canMerge: undefined });
      await reviewed(uuid);
      await editRecord(uuid, { ...host, hostReadAt: new Date(0) });
      expect((await group()).pullRequests[0]).toMatchObject({ state: "in_review", source: "report" });
    });

    it.each(["rate_limited", "timeout", "upstream"])("the short error %s changes no state", async (hostError) => {
      await connect();
      const uuid = await report(1, { headSha: B, status: "draft" });
      await reviewed(uuid);
      await editRecord(uuid, { ...host, hostReadAt: new Date(0) });
      const before = await groups();
      await editRecord(uuid, { hostError });
      expect(await groups()).toEqual(before);
      expect(statesOf(before[0])).toEqual({ 1: "ready" });
    });

    it.each(["no_access", "auth", "token_unreadable"])("the lasting error %s makes a newer report count", async (hostError) => {
      await connect();
      const uuid = await report(1, { headSha: B });
      await reviewed(uuid);
      await editRecord(uuid, { ...host, hostReadAt: new Date(0), hostError });
      expect((await group()).pullRequests[0]).toMatchObject({ state: "new_commits", headSha: B, source: "report" });
      await record({ status: "open" });
      expect((await group()).pullRequests[0]).toMatchObject({ state: "new_commits", headSha: null, size: null, source: "report" });
      await editRecord(uuid, { hostReadAt: new Date(Date.now() + 60_000) });
      expect((await group()).pullRequests[0]).toMatchObject({ state: "ready", headSha: A, source: "host" });
    });

    it("refuses a fact without a status, and a short commit ID", async () => {
      await report(1);
      await expect(record({ headSha: A })).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("Give the status") });
      await expect(record({ status: "open", headSha: A.slice(0, 7) })).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("full commit ID") });
      await record({ status: "open", headSha: A.toUpperCase() });
      expect((await group()).pullRequests[0].headSha).toBe(A);
    });
  });

  describe("recording a final review", () => {
    let web: string;
    const verdict = async (content = "## Final review\n\nVERDICT: PASS", over: object = {}) => (await db.comment.create({ data: {
      companyUuid: w.companyUuid, targetType: "idea", targetUuid: ideaUuid, authorType: "agent", authorUuid: homer.actorUuid, content, ...over,
    } })).uuid;
    type Call = { kind?: string; result?: string; commentUuid?: string | null; pullRequests?: { branchUuid: string; headSha: string }[] };
    const call = async ({ kind = "full", result = "pass", commentUuid, pullRequests = [{ branchUuid: web, headSha: A }] }: Call = {}, auth: AuthContext = homer) =>
      recordFinalReview(auth, ideaUuid, {
        kind, result, pullRequests,
        ...(kind !== "main_update" && commentUuid !== null && { commentUuid: commentUuid ?? await verdict(`VERDICT: ${result.toUpperCase()}`) }),
      });
    const stored = async (branchUuid = web) => {
      const row = await db.pullRequestReviewState.findUnique({ where: { branchUuid } });
      return row && { sha: row.reviewedSha, at: row.reviewedAt };
    };
    const everything = async () => ({
      reviews: await db.ideaFinalReview.findMany({ where: { ideaUuid } }),
      states: await db.pullRequestReviewState.findMany({ where: { branch: { companyUuid: w.companyUuid } }, select: { branchUuid: true, reviewedSha: true, reviewedAt: true }, orderBy: { branchUuid: "asc" } }),
      activities: await db.activity.count({ where: { companyUuid: w.companyUuid } }),
    });
    /** The call is refused and changes nothing. */
    const refused = async (attempt: () => Promise<unknown>, code: string, message?: RegExp) => {
      const before = await everything();
      startRefresh.mockClear();
      await expect(attempt()).rejects.toMatchObject({ code, ...(message && { message: expect.stringMatching(message) }) });
      expect(await everything()).toEqual(before);
      expect(startRefresh).not.toHaveBeenCalled();
    };
    const api = (over: object = {}) => report(7, { repository: API, pullRequestUrl: PR(7, API), ...over });

    beforeEach(async () => { web = await report(1); startRefresh.mockClear(); });

    it("a pass stores the review, covers the commit it names, logs it and reads the pull requests once", async () => {
      const commentUuid = await verdict("VERDICT: FAIL\n\nLater:\nVERDICT: PASS WITH NOTES");
      const review = await call({ commentUuid });
      expect(review).toEqual({
        uuid: expect.any(String), ideaUuid, branch, kind: "full", result: "pass", commentUuid, pullRequests: [{ branchUuid: web, headSha: A }],
        recordedBy: { type: "agent", uuid: homer.actorUuid }, createdAt: expect.any(String),
      });
      expect(await stored()).toEqual({ sha: A, at: new Date(review.createdAt) });
      expect(statesOf(await group())).toEqual({ 1: "ready" });
      expect(startRefresh.mock.calls).toEqual([[w.companyUuid, [web]]]);
      expect(await db.activity.findMany({ where: { companyUuid: w.companyUuid, action: "final_review_recorded" } })).toMatchObject([{
        targetType: "idea", targetUuid: ideaUuid, actorUuid: homer.actorUuid,
        value: { branch, kind: "full", result: "pass", commentUuid, pullRequests: [{ repo: WEB, pullRequest: 1, headSha: A }] },
      }]);
    });

    it("accepts tasks that wait for verification, and a commit that Chorus doesn't know yet", async () => {
      await setStatus(tasks[0], "to_verify");
      await call({ pullRequests: [{ branchUuid: web, headSha: B.toUpperCase() }] });
      expect(await stored()).toMatchObject({ sha: B });
      expect(await group()).toMatchObject({ canLeaveDraft: false, missing: ["tasks_open", "new_commits"] });
    });

    it("a newer commit shows as new, and recording it returns to the earlier state", async () => {
      await call();
      const first = await stored();
      await report(1, { headSha: B });
      expect(await group()).toMatchObject({ missing: ["new_commits"], pullRequests: [{ state: "new_commits", reviewedSha: A }] });
      await call({ kind: "new_commits", pullRequests: [{ branchUuid: web, headSha: B }] });
      expect(statesOf(await group())).toEqual({ 1: "ready" });
      expect((await stored())!.at!.getTime()).toBeGreaterThan(first!.at!.getTime());
    });

    it("an update from main moves the covered commit but not the time of the review", async () => {
      await call();
      const { at } = (await stored())!;
      await report(1, { headSha: B });
      expect(await call({ kind: "main_update", pullRequests: [{ branchUuid: web, headSha: B }] })).toMatchObject({ kind: "main_update", result: "pass", commentUuid: null });
      expect(await stored()).toEqual({ sha: B, at });
      expect(statesOf(await group())).toEqual({ 1: "ready" });
    });

    it("a second pass of the same commit leaves the time alone", async () => {
      await call();
      const before = await stored();
      await call();
      await call({ kind: "new_commits" });
      expect(await stored()).toEqual(before);
      expect(await db.ideaFinalReview.count({ where: { ideaUuid } })).toBe(3);
    });

    it("a failed full review takes the earlier one away, and a failed review of new commits changes nothing", async () => {
      await call();
      const before = await stored();
      await call({ kind: "new_commits", result: "fail", pullRequests: [{ branchUuid: web, headSha: B }] });
      expect(await stored()).toEqual(before);
      await call({ result: "fail" });
      expect(await group()).toMatchObject({ canLeaveDraft: false, missing: ["final_review"], pullRequests: [{ state: "not_finished", reviewedSha: null, reviewedAt: null }] });
      await call();
      expect(statesOf(await group())).toEqual({ 1: "ready" });
    });

    it("a failed first review leaves the final review missing", async () => {
      await call({ result: "fail" });
      expect((await group()).missing).toEqual(["final_review"]);
    });

    it("the same call again returns the stored review and changes nothing, also after the state moved on", async () => {
      const other = await api();
      const commentUuid = await verdict();
      const pullRequests = [{ branchUuid: web, headSha: A }, { branchUuid: other, headSha: B }];
      const first = await call({ commentUuid, pullRequests });
      const later = await call({ kind: "new_commits", pullRequests: [{ branchUuid: web, headSha: C }] });
      await report(1, { status: "merged" });
      const before = await everything();
      startRefresh.mockClear();
      expect(await call({ commentUuid, pullRequests: [pullRequests[1], { branchUuid: web, headSha: A.toUpperCase() }] })).toEqual(first);
      expect(await call({ kind: "new_commits", commentUuid: later.commentUuid!, pullRequests: later.pullRequests })).toEqual(later);
      expect(await everything()).toEqual(before);
      expect(startRefresh).not.toHaveBeenCalled();
    });

    it("a late repeat of an update from main doesn't take back a newer review", async () => {
      await call();
      const update = { kind: "main_update", pullRequests: [{ branchUuid: web, headSha: B }] };
      const first = await call(update);
      await call({ kind: "new_commits", pullRequests: [{ branchUuid: web, headSha: C }] });
      expect(await call(update)).toEqual(first);
      expect(await stored()).toMatchObject({ sha: C });
    });

    it.each([[0, 1], [1, 0]])("two reviews of two pull requests can be recorded in either order (%i, %i)", async (...order) => {
      const other = await api();
      await call({ pullRequests: [{ branchUuid: web, headSha: A }, { branchUuid: other, headSha: A }] });
      const comments = [await verdict(), await verdict()];
      for (const index of order) {
        await call({ kind: "new_commits", commentUuid: comments[index], pullRequests: [{ branchUuid: [web, other][index], headSha: B }] });
      }
      expect([await stored(web), await stored(other)]).toMatchObject([{ sha: B }, { sha: B }]);
    });

    it("a replacement that is in two groups counts for the one that the review covers", async () => {
      await newSets();
      const shared = await report(3, { repository: API, pullRequestUrl: PR(3, API), branch: "fix/both" }, { taskUuid: tasks[0] });
      await db.ideaBranchTask.create({ data: { ...(await db.ideaBranchTask.findFirstOrThrow({ where: { branchUuid: shared } })), taskUuid: tasks[1] } });
      await record({ repository: API, branch: `${branch}-set-2` });
      expect((await groups()).map(statesOf)).toEqual([{ 1: "not_finished", 3: "not_finished" }, { 3: "not_finished" }]);
      expect(await call({ pullRequests: [{ branchUuid: shared, headSha: A }] })).toMatchObject({ branch: `${branch}-set-2` });
    });

    describe("who may record", () => {
      it("the assigned agent, also by its working directory", async () => {
        const { uuid } = await db.agentInstance.create({ data: { companyUuid: w.companyUuid, agentUuid: homer.actorUuid, host: "box", cwd: "/work" } });
        await editIdea({ assigneeType: "agent_instance", assigneeUuid: uuid });
        await call();
      });

      it("any agent of the assigned person", async () => {
        await editIdea({ assigneeType: "user", assigneeUuid: w.person.actorUuid });
        await call({}, await w.newAgent("Riker", ["pm_agent"]));
      });

      it.each<[string, () => Promise<unknown>]>([
        ["another agent of the same person", async () => call({}, await w.newAgent("Riker", ["pm_agent"]))],
        ["a person", () => call({}, w.person)],
        ["an agent of another person than the assigned one", async () => {
          await editIdea({ assigneeType: "user", assigneeUuid: w.outsider.actorUuid });
          return call();
        }],
        ["anyone while nobody is assigned", async () => { await editIdea({ assigneeType: null, assigneeUuid: null }); return call(); }],
      ])("not %s", async (_name, attempt) => { await refused(attempt, "FORBIDDEN"); });

      it("nobody without access to the project", async () => {
        await expect(call({}, w.outsider)).rejects.toMatchObject({ status: 404 });
      });
    });

    describe("refuses", () => {
      it("pull requests that are not all of one group", async () => {
        await newSets();
        const second = await report(2, { branch: `${branch}-set-2` });
        await refused(() => call({ pullRequests: [{ branchUuid: web, headSha: A }, { branchUuid: second, headSha: A }] }), "VALIDATION_ERROR", /one entry/);
        await refused(() => call({ pullRequests: [{ branchUuid: MISSING, headSha: A }] }), "VALIDATION_ERROR", /one entry/);
        const withoutPr = await record({ repository: API });
        await refused(() => call({ pullRequests: [{ branchUuid: web, headSha: A }, { branchUuid: withoutPr, headSha: A }] }), "VALIDATION_ERROR", /one entry/);
      });

      it("every pull request while the option is off", async () => {
        await editIdea({ useFeatureBranch: false });
        await refused(() => call(), "VALIDATION_ERROR", /one entry/);
      });

      it("a short commit ID, a pull request named twice, and none at all", async () => {
        await refused(() => call({ pullRequests: [{ branchUuid: web, headSha: "abc1234" }] }), "VALIDATION_ERROR", /full commit ID/);
        await refused(() => call({ pullRequests: [{ branchUuid: web, headSha: A }, { branchUuid: web, headSha: B }] }), "VALIDATION_ERROR", /once/);
        await refused(() => call({ pullRequests: [] }), "VALIDATION_ERROR");
      });

      it("a full review that leaves out an open pull request, but not a merged one", async () => {
        const other = await api();
        await refused(() => call(), "VALIDATION_ERROR", /acme\/api\/pull\/7/);
        await updateBranchRecord(w.person, ideaUuid, other, { status: "merged" });
        await call();
      });

      it("a review of new commits before a full one, but then also for a pull request without a review", async () => {
        const other = await api();
        await refused(() => call({ kind: "new_commits" }), "VALIDATION_ERROR", /full review/);
        await reviewed(web);
        await call({ kind: "new_commits", pullRequests: [{ branchUuid: other, headSha: B }] });
        expect(await stored(other)).toMatchObject({ sha: B });
      });

      it("a review of new commits when the only reviewed pull request is merged", async () => {
        await reviewed(web);
        await updateBranchRecord(w.person, ideaUuid, web, { status: "merged" });
        const other = await api();
        await refused(() => call({ kind: "new_commits", pullRequests: [{ branchUuid: other, headSha: B }] }), "VALIDATION_ERROR", /full review/);
      });

      it("an update from main without a review before it, with a fail or with a comment", async () => {
        await refused(() => call({ kind: "main_update" }), "VALIDATION_ERROR", /passed review before/);
        await reviewed(web);
        await refused(() => call({ kind: "main_update", result: "fail" }), "VALIDATION_ERROR", /always a pass/);
        const commentUuid = await verdict();
        await refused(() => recordFinalReview(homer, ideaUuid, { kind: "main_update", result: "pass", commentUuid, pullRequests: [{ branchUuid: web, headSha: B }] }), "VALIDATION_ERROR", /no comment/);
      });

      it("a missing comment, one by a person, one on another item, and one of another company", async () => {
        await refused(() => call({ commentUuid: null }), "VALIDATION_ERROR", /commentUuid/);
        const other = await createWorld(db);
        for (const commentUuid of [
          MISSING,
          await verdict("VERDICT: PASS", { authorType: "user", authorUuid: w.person.actorUuid }),
          await verdict("VERDICT: PASS", { targetType: "task", targetUuid: tasks[0] }),
          await verdict("VERDICT: PASS", { targetUuid: await w.newIdea() }),
          await verdict("VERDICT: PASS", { companyUuid: other.companyUuid }),
        ]) await refused(() => call({ commentUuid }), "VALIDATION_ERROR", /not a comment by an agent on this idea/);
      });

      it("a comment that is older than the last review of a named pull request", async () => {
        const commentUuid = await verdict();
        await call();
        await refused(() => call({ kind: "new_commits", commentUuid, pullRequests: [{ branchUuid: web, headSha: B }] }), "VALIDATION_ERROR", /older/);
      });

      it.each([["pass", "VERDICT: FAIL"], ["fail", "VERDICT: PASS WITH NOTES"], ["pass", "VERDICT: PASS\nVERDICT: FAIL"], ["pass", "Looks good. PASS"]])(
        "the result %s for the comment %j", async (result, content) => {
          const commentUuid = await verdict(content);
          await refused(() => call({ result, commentUuid }), "REVIEW_VERDICT_MISMATCH");
        });

      it("a comment that already belongs to a review with other content", async () => {
        const commentUuid = await verdict();
        await call({ commentUuid });
        await refused(() => call({ commentUuid, pullRequests: [{ branchUuid: web, headSha: B }] }), "REVIEW_COMMENT_USED");
        await refused(() => call({ commentUuid, kind: "new_commits" }), "REVIEW_COMMENT_USED");
      });
    });

    it.runIf(concurrent)("the same call twice at the same moment stores one review", async () => {
      const commentUuid = await verdict();
      const results = await overlapCalls(db, APP, (client) => { state.db = client; }, () => call({ commentUuid }), { after: isOperation("IdeaFinalReview", "create") }, () => call({ commentUuid }));
      expect(results[0].error).toBeUndefined();
      expect(results[1]).toEqual(results[0]);
      expect(await db.ideaFinalReview.count({ where: { ideaUuid } })).toBe(1);
      expect(await db.activity.count({ where: { companyUuid: w.companyUuid, action: "final_review_recorded" } })).toBe(1);
    });

    it("correcting the pull request or deleting the record leaves no old review state", async () => {
      await call();
      await updateBranchRecord(w.person, ideaUuid, web, { branch, status: "open" });
      expect(await stored()).not.toBeNull();
      await updateBranchRecord(w.person, ideaUuid, web, { pullRequestUrl: PR(2), status: "open" });
      expect(await stored()).toBeNull();
      expect(await db.ideaBranch.findUniqueOrThrow({ where: { uuid: web } })).toMatchObject({ reportedHeadSha: null, reportedCanMerge: null, reportedLines: null, reportedFiles: null });
      expect((await group()).missing).toEqual(["final_review"]);
      await call();
      await updateBranchRecord(w.person, ideaUuid, web, { pullRequestUrl: null });
      expect(await stored()).toBeNull();
      await report(3);
      await call();
      await removeBranchRecord(w.person, ideaUuid, web);
      expect(await db.pullRequestReviewState.count({ where: { branchUuid: web } })).toBe(0);
      expect(await groups()).toEqual([]);
    });

    it.each<[string, () => Promise<unknown>]>([
      ["idea", () => db.idea.delete({ where: { uuid: ideaUuid } })],
      ["project", () => db.project.delete({ where: { uuid: w.projectUuid } })],
      ["repository's record", () => db.ideaRepository.deleteMany({ where: { ideaUuid } })],
    ])("deleting the %s deletes the reviews of all its pull requests", async (name, remove) => {
      await call();
      const { repositoryUuid } = await db.ideaBranch.findUniqueOrThrow({ where: { uuid: web } });
      const other = await db.ideaBranch.create({ data: { companyUuid: w.companyUuid, repositoryUuid, branch, prNumber: 99, reviewStates: { create: { reviewedSha: B } } } });
      await db.ideaReviewGroup.create({ data: { ideaUuid, branch } });
      await remove();
      expect(await db.pullRequestReviewState.count({ where: { branchUuid: { in: [web, other.uuid] } } })).toBe(0);
      if (name === "repository's record") return;
      expect(await db.ideaFinalReview.count({ where: { ideaUuid } })).toBe(0);
      expect(await db.ideaReviewGroup.count({ where: { ideaUuid } })).toBe(0);
    });

    it("the tool records it, and answers a refusal with its code", async () => {
      const tools = mcpTools((server) => registerPmTools(server, homer));
      const input = { ideaUuid, kind: "full", result: "pass", commentUuid: await verdict(), pullRequests: [{ branchUuid: web, headSha: A }] };
      // Some clients send a list as a JSON string.
      const { isError, text } = await tools.call("chorus_record_final_review", { ...input, pullRequests: JSON.stringify(input.pullRequests) });
      expect(isError).toBe(false);
      expect(JSON.parse(text)).toMatchObject({ branch, kind: "full", result: "pass" });
      const refusal = await tools.call("chorus_record_final_review", { ...input, result: "fail" });
      expect(refusal.isError).toBe(true);
      expect(JSON.parse(refusal.text).error.code).toBe("REVIEW_COMMENT_USED");
    });

    it("the tool publishes the list with its limits and its description", () => {
      const schemas = new Map<string, z.ZodType>();
      registerPmTools({ registerTool: (name: string, tool: { inputSchema: z.ZodType }) => schemas.set(name, tool.inputSchema) } as never, homer);
      const { properties } = z.toJSONSchema(schemas.get("chorus_record_final_review")!, { io: "input" });
      expect(properties?.pullRequests).toMatchObject({ type: "array", minItems: 1, maxItems: 100, description: expect.stringContaining("reviewed pull requests") });
    });

    it.each<[string, () => string, RegExp]>([
      ["broken JSON", () => "[{", /expected array/],
      ["JSON that is not a list", () => "{}", /expected array/],
      ["a short commit ID", () => JSON.stringify([{ branchUuid: web, headSha: "abc1234" }]), /full commit ID/],
      ["an empty list", () => "[]", /too_small/],
    ])("the tool refuses %s sent as a string", async (_name, pullRequests, reason) => {
      const tools = mcpTools((server) => registerPmTools(server, homer));
      const input = { ideaUuid, kind: "full", result: "pass", commentUuid: await verdict(), pullRequests: pullRequests() };
      const answer = await tools.call("chorus_record_final_review", input).catch((error: Error) => ({ isError: true, text: error.message }));
      expect(answer.isError).toBe(true);
      expect(answer.text).toMatch(reason);
      expect(await db.ideaFinalReview.count({ where: { ideaUuid } })).toBe(0);
    });
  });

  describe("what the tools say", () => {
    const read = async (tool: string, input: object) => JSON.parse((await mcpTools((server) => registerPublicTools(server, homer)).call(tool, input as never)).text);
    const scope = (taskUuid: string) => getReviewScope(db as never, w.companyUuid, taskUuid);

    it("chorus_get_idea has the groups and whether everything is merged", async () => {
      await reviewed(await report(1));
      expect(await read("chorus_get_idea", { ideaUuid })).toMatchObject({ pullRequestsMerged: false, reviewGroups: [{ branch, canLeaveDraft: true, pullRequests: [{ state: "ready" }] }] });
    });

    it("chorus_get_task has the commit line and the branches of its records", async () => {
      await report(1, {}, { taskUuid: tasks[0] });
      await record({ repository: API }, { taskUuid: tasks[0] });
      const expected = { commitLine: `Chorus-Task: ${tasks[0]}`, branches: [
        { repository: WEB, branch, pullRequestUrl: PR(1) }, { repository: API, branch, pullRequestUrl: null },
      ] };
      expect((await read("chorus_get_task", { taskUuid: tasks[0] })).reviewScope).toEqual(expected);
      expect((await read("chorus_get_task", { taskUuid: tasks[1] })).reviewScope).toBeNull();
    });

    it("the scope follows a closed pull request to the one that replaced it", async () => {
      await report(1, { status: "closed" }, { taskUuid: tasks[0] });
      await report(2);
      expect((await scope(tasks[0]))!.branches).toEqual([{ repository: WEB, branch, pullRequestUrl: PR(2) }]);
    });

    it("warns about a branch name that a shell could run", async () => {
      await report(1, { branch: "fix/$(id)" }, { taskUuid: tasks[0] });
      const branchNameWarning = expect.stringContaining("Do not paste");
      expect((await group()).pullRequests).toMatchObject([{ branch: "fix/$(id)", branchNameWarning }]);
      expect((await scope(tasks[0]))!.branches).toMatchObject([{ branchNameWarning }]);
    });

    it("with the option off, both are as before apart from the empty fields", async () => {
      await report(1, {}, { taskUuid: tasks[0] });
      await editIdea({ useFeatureBranch: false });
      expect(await read("chorus_get_idea", { ideaUuid })).toMatchObject({ reviewGroups: [], pullRequestsMerged: null, repositories: [{ branches: [{ branch }] }] });
      expect(await read("chorus_get_task", { taskUuid: tasks[0] })).toMatchObject({ reviewScope: null, delivery: { mode: "own_pr" }, branches: [{ branch }] });
    });

    it("chorus_record_branch takes the reported facts", async () => {
      const tools = mcpTools((server) => registerDeveloperTools(server, homer));
      await tools.call("chorus_record_branch", {
        ideaUuid, repository: WEB, branch, pullRequestUrl: PR(1), status: "open", headSha: A, canMerge: true, changedLines: 5, changedFiles: 1,
      });
      expect((await group()).pullRequests[0]).toMatchObject({ headSha: A, size: { lines: 5, files: 1 }, by: { type: "agent", name: "Homer" } });
    });

    it("reads any number of records and sets with the same number of queries", async () => {
      const count = async () => {
        let queries = 0;
        await listReviewGroups(db.$extends({ query: { $allOperations: ({ args, query }) => { queries += 1; return query(args); } } }) as never, { companyUuid: w.companyUuid, ideaUuid });
        return queries;
      };
      await report(1);
      const before = await count();
      await newSets();
      for (const number of [2, 3, 4]) await report(number, { branch: `${branch}-set-2` });
      await report(7, { repository: API, pullRequestUrl: PR(7, API) });
      expect(await count()).toBe(before);
    });
  });
});
