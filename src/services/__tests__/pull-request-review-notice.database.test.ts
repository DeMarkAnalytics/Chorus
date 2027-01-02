// Telling the idea's agent what its shared pull requests need next, and the idea's person when one can be merged or got too large.
// Runs the real services on PGlite, and on PostgreSQL when RESEARCH_DATABASE_URL is set.
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext, AuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
import type { GitHostProvider, PullRequestFacts, PullRequestRef } from "../git-hosts/provider";
import { createWorld, isOperation, overlapCalls, startDatabase, startPostgresDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown, lockUrl: "" }));
vi.mock("@/lib/prisma", () => ({
  get prisma() { return state.db; },
  createDedicatedDatabaseClient: () => new pg.Client({ connectionString: state.lockUrl }),
}));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus, controlEventName: (id: string) => `control:${id}` }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), getAuthContext: async () => state.auth }));

import { suggestBranchName } from "@/services/idea-branches/branch-name";
import { recordBranch, removeBranchRecord, updateBranchRecord } from "@/services/idea-branches/record.service";
import * as commentService from "@/services/comment.service";
import { approveProposal, revokeProposal } from "@/services/proposal.service";
import { refreshReviewState, type ReviewActor } from "@/services/pull-request-review-notice.service";
import * as reviewService from "@/services/pull-request-review.service";
import { moveTaskToSet } from "@/services/task-set-change.service";
import { createTask, createTaskBatch, deleteTask, updateTask } from "@/services/task.service";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `review-notice-${process.pid}`;
const backends = [
  { name: "PGlite", start: startDatabase, embedded: "1", concurrent: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "review_notice", APP), embedded: "", concurrent: true }] : []),
];

const WEB = "acme/web";
const API = "acme/api";
const PR = (number: number, repo = WEB) => `https://github.com/${repo}/pull/${number}`;
const [A, B, C] = ["a", "b", "c"].map((digit) => digit.repeat(40));
const minutes = (count: number) => new Date(Date.now() + count * 60_000);

const ASK = (branch: string) =>
  `Every task on branch \`${branch}\` is finished. Next: merge main in, run the tests, have the final review done, record it, and take the PRs out of draft.`;
const UNREVIEWED = (link: string) => `${link} has commits that no review covers. If they only bring in main, record that. Otherwise have them reviewed.`;
const LEAVE = (branch: string, ...links: string[]) => `The final review of branch \`${branch}\` covers the newest commits. Take these PRs out of draft: ${links.join(", ")}`;
const READY = (link: string) => `${link} can be merged: its tasks are finished, a review covers its newest commit, and its Git host allows the merge.`;

describe.each(backends)("telling what shared pull requests need on $name", { timeout: 30_000 }, ({ start, embedded, concurrent }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let ideaUuid: string;
  let proposalUuid: string;
  let branch: string;
  let homer: AgentAuthContext;
  /** Two tasks of the proposal, finished an hour ago. */
  let tasks: string[];
  let refresh: typeof import("../idea-branches/refresh");
  let connections: typeof import("../git-hosts/connection.service");
  let removeHost: () => void;

  /** What the test host says for each pull request number. */
  const answers = new Map<number, Partial<PullRequestFacts>>();
  const forge: GitHostProvider = {
    id: "forge", displayName: "Forge", domain: "forge.test", tokenEnvVar: "GIT_HOST_FORGE_TOKEN",
    parseRepository: () => null, parsePullRequestUrl: () => null, branchUrl: (repo, name) => `https://forge.test/${repo}/${name}`,
    validateToken: () => ({ ok: true }),
    checkConnection: async () => ({ ok: true, account: "reader", tokenExpiresAt: null }),
    readPullRequests: async (_context, refs: PullRequestRef[]) => refs.map(({ number }) => (
      { ok: true as const, status: "draft" as const, headBranch: branch, headSha: A, additions: 1, deletions: 2, changedFiles: 3, mergedAt: null, canMerge: true,
        hasConflict: false, changesRequested: false, approvedSha: null, reviews: [], ...answers.get(number) })),
  };

  beforeAll(async () => {
    vi.stubEnv("CHORUS_USE_PGLITE", embedded);
    vi.stubEnv("CHORUS_SECRETS_KEY", randomBytes(32).toString("base64"));
    backend = start();
    ({ db } = await backend);
    state.db = db;
    if (databaseUrl) {
      const [{ name }] = await db.$queryRaw<{ name: string }[]>`SELECT current_database()::text AS name`;
      state.lockUrl = Object.assign(new URL(databaseUrl), { pathname: `/${name}` }).href;
    }
    refresh = await import("../idea-branches/refresh");
    connections = await import("../git-hosts/connection.service");
    removeHost = (await import("../git-hosts/registry")).registerGitHostForTests(forge);
  }, 60_000);
  afterAll(async () => {
    removeHost?.();
    vi.unstubAllEnvs();
    await (await backend?.catch(() => undefined))?.stop();
  }, 60_000);

  type TaskData = Partial<Parameters<PrismaClient["task"]["create"]>[0]["data"]>;
  const newTask = async (over: TaskData = {}) => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid, title: "Task", status: "done", completedAt: minutes(-60), createdByUuid: w.person.actorUuid,
    assigneeType: "agent", assigneeUuid: homer.actorUuid, assignedAt: new Date(), acceptanceCriteriaItems: { create: { description: "Works", status: "passed" } }, ...over,
  } as never })).uuid;
  /** Changes a task without the services, so nothing is told in the background. */
  const editTask = (uuid: string, data: TaskData) => db.task.update({ where: { uuid }, data: data as never });
  const reopen = (uuid = tasks[1]) => editTask(uuid, { status: "to_verify", completedAt: null });
  /** Puts the first task in set 1 and the second in set 2. */
  const inSets = async () => {
    const sets: string[] = [];
    for (const [index, title] of ["Library", "App"].entries()) {
      sets.push((await db.taskSet.create({ data: { companyUuid: w.companyUuid, proposalUuid, position: index + 1, title } })).uuid);
      await editTask(tasks[index], { taskSetUuid: sets[index] });
    }
    return sets;
  };
  const editIdea = (data: object) => db.idea.update({ where: { uuid: ideaUuid }, data });
  const actor = (auth: AuthContext) => ({ actorType: auth.type, actorUuid: auth.actorUuid, auth });
  const verify = (auth: AuthContext, uuid = tasks[1]) => updateTask(uuid, { status: "done" }, actor(auth), "to_verify");

  type Stored = Partial<Parameters<PrismaClient["ideaBranch"]["create"]>[0]["data"]>;
  /** A pull request as an agent reported it with everything Chorus can use. Stored without the services. */
  async function seed(prNumber: number | null, over: Stored = {}, { repo = WEB, name = branch, hostId = "github", taskUuid = undefined as string | undefined } = {}) {
    const key = { ideaUuid, hostId, repoKey: repo };
    const repository = await db.ideaRepository.upsert({
      where: { ideaUuid_hostId_repoKey: key }, update: {},
      create: { ...key, companyUuid: w.companyUuid, repo, url: `https://github.com/${repo}`, addedByType: "user", addedByUuid: w.person.actorUuid },
    });
    return (await db.ideaBranch.create({ data: {
      companyUuid: w.companyUuid, repositoryUuid: repository.uuid, branch: name, prNumber, prUrl: prNumber === null ? null : PR(prNumber, repo),
      ...(prNumber !== null && {
        reportedStatus: "draft", reportedAt: new Date(), reportedByType: "agent", reportedByUuid: homer.actorUuid,
        reportedHeadSha: A, reportedCanMerge: true, reportedLines: 10, reportedFiles: 2,
      }),
      ...(taskUuid && { tasks: { create: { taskUuid } } }), ...over,
    } as never })).uuid;
  }
  const editRecord = (uuid: string, data: Stored) => db.ideaBranch.update({ where: { uuid }, data: data as never });
  const reviewed = (branchUuid: string, reviewedSha: string | null = A, reviewedAt = new Date()) =>
    db.pullRequestReviewState.upsert({ where: { branchUuid }, create: { branchUuid, reviewedSha, reviewedAt }, update: { reviewedSha, reviewedAt } });
  const verdict = async (result: string) => (await db.comment.create({ data: {
    companyUuid: w.companyUuid, targetType: "idea", targetUuid: ideaUuid, authorType: "agent", authorUuid: homer.actorUuid, content: `VERDICT: ${result.toUpperCase()}`,
  } })).uuid;
  const recordReview = async (branchUuid: string, headSha: string, { kind = "full", result = "pass" } = {}) => reviewService.recordFinalReview(homer, ideaUuid, {
    kind, result, pullRequests: [{ branchUuid, headSha }], ...(kind !== "main_update" && { commentUuid: await verdict(result) }),
  });

  const notices = () => db.notification.findMany({ where: { companyUuid: w.companyUuid }, orderBy: { id: "asc" } });
  const messages = async () => (await notices()).map(({ message }) => message);
  const comments = () => db.comment.findMany({ where: { companyUuid: w.companyUuid, targetType: "idea", targetUuid: ideaUuid, authorType: "system" }, orderBy: { id: "asc" } });
  const turns = () => db.daemonSessionTurn.findMany({ where: { session: { companyUuid: w.companyUuid } } });
  const groupRow = (name = branch) => db.ideaReviewGroup.findUnique({ where: { ideaUuid_branch: { ideaUuid, branch: name } } });
  const stateRow = (branchUuid: string) => db.pullRequestReviewState.findUnique({ where: { branchUuid } });
  /** `who`: the one that has just changed the two tasks. */
  const tell = (who?: ReviewActor) => refreshReviewState(ideaUuid, who && { ...who, tasks: tasks.map((uuid) => ({ uuid, taskSetUuid: null })) });
  const tick = () => refresh.runPullRequestRefresh();
  /** Lets the 15 minutes pass for everything that waits. */
  const wait15 = async () => {
    await db.ideaReviewGroup.updateMany({ where: { ideaUuid, canLeaveSince: { not: null } }, data: { canLeaveSince: minutes(-15) } });
    await db.pullRequestReviewState.updateMany({ where: { unreviewedSince: { not: null } }, data: { unreviewedSince: minutes(-15) } });
  };
  /** For a change after which nothing must be told: gives the background work time to do it anyway. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
  async function online(agent: AgentAuthContext) {
    const place = { companyUuid: w.companyUuid, agentUuid: agent.actorUuid, host: "host", cwd: "/work" };
    const { uuid: agentInstanceUuid } = await db.agentInstance.create({ data: place });
    await db.daemonConnection.create({ data: { ...place, agentInstanceUuid, clientType: "claude_code", status: "online" } });
    return agentInstanceUuid;
  }

  beforeEach(async () => {
    // A tick looks at every company, so nothing of the test before may be left.
    await db.ideaBranch.deleteMany();
    await db.pullRequestReviewState.deleteMany();
    await db.gitHostConnection.deleteMany();
    await db.gitHostEnvironmentState.deleteMany();
    w = await createWorld(db);
    homer = await w.newAgent("Homer", ["pm_agent", "developer_agent"]);
    ideaUuid = await w.newIdea({ title: "CSV export" });
    await editIdea({ useFeatureBranch: true, assigneeType: "agent", assigneeUuid: homer.actorUuid });
    branch = suggestBranchName(ideaUuid, "CSV export");
    proposalUuid = await w.newProposal([ideaUuid], { status: "approved" });
    tasks = [await newTask({ title: "Library" }), await newTask({ title: "App" })];
    answers.clear();
    state.auth = w.person;
    vi.clearAllMocks();
  });
  afterEach(() => {
    state.db = db;
    vi.restoreAllMocks();
  });

  describe("asking for the final review", () => {
    it("wakes the assigned agent once when somebody else finishes the last task, with the same text as a comment from Chorus", async () => {
      await online(homer);
      await seed(1);
      await reopen();
      await tell();
      expect(await notices()).toEqual([]);
      await verify(w.person);
      await vi.waitFor(async () => expect(await comments()).toMatchObject([{ content: ASK(branch), authorUuid: "system" }]));
      const [notice] = await notices();
      expect(notice).toMatchObject({
        recipientType: "agent", recipientUuid: homer.actorUuid, action: "mentioned", message: ASK(branch), entityType: "idea", entityUuid: ideaUuid, actorName: "Chorus",
      });
      expect(await turns()).toMatchObject([{ trigger: "mentioned", wakeNotificationUuid: notice.uuid }]);
      await tell();
      await tick();
      expect(await notices()).toHaveLength(1);
      expect(await comments()).toHaveLength(1);
      expect(await turns()).toHaveLength(1);
    });

    it("says nothing to the agent that finished the last task itself, also when it is pinned to an instance, before the pull request exists, or later on", async () => {
      const instanceUuid = await online(homer);
      const uuid = await seed(null);
      for (const assignment of [{}, { assigneeType: "agent_instance", assigneeUuid: instanceUuid }]) {
        await editIdea(assignment);
        await reopen();
        await tell();
        expect((await groupRow())?.finalAskedAt ?? null).toBeNull();
        await verify(homer);
        await vi.waitFor(async () => expect((await groupRow())?.finalAskedAt).toBeInstanceOf(Date));
      }
      await editRecord(uuid, { prNumber: 1, prUrl: PR(1), reportedStatus: "draft", reportedAt: new Date(), reportedHeadSha: A });
      await db.task.updateMany({ where: { proposalUuid }, data: { completedAt: minutes(-60) } });
      await tick();
      expect(await notices()).toEqual([]);
    });

    it("another agent counts as somebody else, also one of the same person", async () => {
      await seed(1);
      await reopen();
      await verify(await w.newAgent("Marge", ["admin_agent"]));
      await vi.waitFor(async () => expect(await messages()).toEqual([ASK(branch)]));
    });

    it.each<[string, () => Promise<unknown>]>([
      ["reopened", () => updateTask(tasks[1], { status: "in_progress" }, actor(w.person), "done")],
      ["added", () => createTask({ companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid, title: "More", createdByUuid: w.person.actorUuid })],
      ["added in a batch", () => createTaskBatch([{ companyUuid: w.companyUuid, projectUuid: w.projectUuid, ideaUuid, title: "More", createdByUuid: w.person.actorUuid, viewer: w.person, acceptanceCriteriaItems: [{ description: "Works" }] }])],
    ])("asks again when every task is finished again after one was %s, but not while a pull request has a passed review", async (_name, change) => {
      const uuid = await seed(1);
      await tell();
      expect(await messages()).toEqual([ASK(branch)]);
      await change();
      await vi.waitFor(async () => expect((await groupRow())?.finalAskedAt).toBeNull());
      const finish = () => db.task.updateMany({ where: { companyUuid: w.companyUuid }, data: { status: "done", completedAt: minutes(-60) } });
      await finish();
      await tell();
      expect(await messages()).toEqual([ASK(branch), ASK(branch)]);
      await reviewed(uuid);
      await change();
      await vi.waitFor(async () => expect((await groupRow())?.finalAskedAt).toBeNull());
      await finish();
      await tell({ type: "user", actorUuid: w.person.actorUuid });
      expect(await messages()).toHaveLength(2);
    });

    it.each<[string, () => Promise<unknown>]>([
      ["merged and has a successor", async () => {
        await recordBranch(w.person, { ideaUuid }, { repository: WEB, branch, status: "merged" });
        await recordBranch(homer, { ideaUuid }, { repository: WEB, branch, pullRequestUrl: PR(2), status: "draft", headSha: B });
      }],
      ["replaced from another branch", async () => {
        await recordBranch(w.person, { ideaUuid }, { repository: WEB, branch, status: "closed" });
        await recordBranch(homer, { taskUuid: tasks[0] }, { repository: WEB, branch: "fix/again", pullRequestUrl: PR(2), status: "draft", headSha: B });
      }],
    ])("the new pull request causes one message when the only reviewed one was %s", async (_name, replace) => {
      await reviewed(await seed(1));
      await tell();
      expect(await notices()).toEqual([]);
      await replace();
      await vi.waitFor(async () => expect(await messages()).toEqual([ASK(branch)]));
      await wait15();
      await tick();
      await tick();
      expect(await messages()).toEqual([ASK(branch)]);
    });

    it("without the actor of the change, waits five minutes for the call that knows it", async () => {
      await seed(1);
      await editTask(tasks[1], { completedAt: minutes(-4) });
      await tick();
      expect(await notices()).toEqual([]);
      await editTask(tasks[1], { completedAt: minutes(-5) });
      await tick();
      expect(await messages()).toEqual([ASK(branch)]);
    });

    it("a task whose time was not kept counts as finished long ago", async () => {
      await seed(1);
      await db.task.updateMany({ where: { proposalUuid }, data: { completedAt: null } });
      await tell();
      expect(await messages()).toEqual([ASK(branch)]);
    });

    it("waits for a pull request, and says nothing about a branch without tasks", async () => {
      const uuid = await seed(null);
      await tell({ type: "user", actorUuid: w.person.actorUuid });
      expect(await notices()).toEqual([]);
      await db.task.deleteMany({ where: { proposalUuid } });
      await editRecord(uuid, { prNumber: 1, prUrl: PR(1), reportedStatus: "draft", reportedAt: new Date() });
      await tell({ type: "user", actorUuid: w.person.actorUuid });
      expect(await notices()).toEqual([]);
    });

    it("a failed full review asks nothing of the agent that recorded it, and is asked for again after the fix task", async () => {
      const uuid = await seed(1);
      await reviewed(uuid);
      await editRecord(uuid, { reportedHeadSha: B });
      await recordReview(uuid, B, { result: "fail" });
      await vi.waitFor(async () => expect((await groupRow())?.finalAskedAt).toBeInstanceOf(Date));
      await tick();
      expect(await notices()).toEqual([]);
      const fix = await newTask({ title: "Fix", status: "to_verify", completedAt: null });
      await tell();
      await verify(w.person, fix);
      await vi.waitFor(async () => expect(await messages()).toEqual([ASK(branch)]));
    });

    it("each set is asked for on its own branch", async () => {
      const second = `${branch}-set-2`;
      await inSets();
      await reopen();
      await seed(1);
      await seed(2, {}, { name: second });
      await tell();
      expect(await messages()).toEqual([ASK(branch)]);
      await verify(w.person);
      await vi.waitFor(async () => expect((await messages()).filter((text) => text.startsWith("Every task"))).toEqual([ASK(branch), ASK(second)]));
    });

    describe("with two sets, what the assigned agent does in one", () => {
      let sets: string[];
      let second: string;
      /** The last request about a branch, or the mark that the agent needs none. */
      const marks = async () => [(await groupRow())?.finalAskedAt ?? null, (await groupRow(second))?.finalAskedAt ?? null];
      const asked = async () => (await messages()).filter((text) => text.startsWith("Every task"));
      beforeEach(async () => {
        sets = await inSets();
        second = `${branch}-set-2`;
      });

      it("leaves the other one to be asked for when its reviewed pull request was merged and has a successor", async () => {
        await reviewed(await seed(1, { reportedStatus: "merged" }));
        await seed(5, {}, { name: second });
        await reopen();
        await verify(homer);
        await vi.waitFor(async () => expect(await marks()).toEqual([null, expect.any(Date)]));
        await recordBranch(homer, { ideaUuid }, { repository: WEB, branch, pullRequestUrl: PR(2), status: "draft", headSha: B });
        await vi.waitFor(async () => expect(await asked()).toEqual([ASK(branch)]));
      });

      it("leaves the other one's request to the timer when a restart interrupted it", async () => {
        await seed(1);
        await seed(5, {}, { name: second });
        await reopen();
        // Finished a moment ago by somebody else, and the server stopped before the request was sent.
        await editTask(tasks[0], { completedAt: minutes(-1) });
        await verify(homer);
        await vi.waitFor(async () => expect(await marks()).toEqual([null, expect.any(Date)]));
        await editTask(tasks[0], { completedAt: minutes(-5) });
        await tick();
        expect(await asked()).toEqual([ASK(branch)]);
      });

      it("a failed review marks only its own branch", async () => {
        await seed(1);
        await editTask(tasks[0], { completedAt: minutes(-1) });
        await recordReview(await seed(5, {}, { name: second }), A, { result: "fail" });
        await vi.waitFor(async () => expect(await marks()).toEqual([null, expect.any(Date)]));
      });

      it("the last open task that it moves away or deletes counts for the set that it was in", async () => {
        await seed(1);
        await seed(5, {}, { name: second });
        await editTask(tasks[1], { completedAt: minutes(-1) });
        const more = await newTask({ status: "open", completedAt: null, taskSetUuid: sets[0] });
        const open = await newTask({ status: "open", completedAt: null, taskSetUuid: sets[1] });
        await moveTaskToSet(homer, more, sets[1]);
        await vi.waitFor(async () => expect(await marks()).toEqual([expect.any(Date), null]));
        await editTask(more, { status: "closed", completedAt: minutes(-1) });
        await deleteTask(open, homer);
        await vi.waitFor(async () => expect(await marks()).toEqual([expect.any(Date), expect.any(Date)]));
        expect(await asked()).toEqual([]);
      });

      it("a task that delivered elsewhere finishes nothing on the shared branch", async () => {
        await reviewed(await seed(1, { reportedStatus: "merged" }));
        const own = await newTask({ status: "to_verify", completedAt: null, taskSetUuid: sets[0] });
        await seed(9, {}, { name: "fix/own", taskUuid: own });
        await verify(homer, own);
        await settle();
        expect(await marks()).toEqual([null, null]);
      });
    });

    it("a branch name that a shell could run comes with the warning", async () => {
      await seed(1);
      await editIdea({ featureBranchName: "idea/$(id)" });
      await db.ideaBranch.updateMany({ data: { branch: "idea/$(id)" } });
      await tell();
      const [message] = await messages();
      expect(message.split("\n")).toEqual([ASK("idea/$(id)"), expect.stringMatching(/Do not paste it into a shell/)]);
    });

    it("a task that moves between ideas refreshes both", async () => {
      const uuid = await seed(1);
      const quick = await newTask({ proposalUuid: null, ideaUuid, status: "in_progress", completedAt: null });
      await tell();
      expect(await notices()).toEqual([]);
      const other = await w.newIdea({ title: "PDF export" });
      await updateTask(quick, { ideaUuid: other }, actor(w.person));
      await vi.waitFor(async () => expect(await comments()).toMatchObject([{ content: ASK(branch) }]));

      await reviewed(uuid);
      await tell();
      expect((await groupRow())!.canLeaveSince).toBeInstanceOf(Date);
      await updateTask(quick, { ideaUuid }, actor(w.person));
      await vi.waitFor(async () => expect(await groupRow()).toMatchObject({ canLeaveSince: null }));
    });

    it("no message and no mark while a person or nobody is assigned", async () => {
      const uuid = await seed(1);
      const other = await seed(7, {}, { repo: API });
      for (const assignment of [{ assigneeType: "user", assigneeUuid: w.person.actorUuid }, { assigneeType: null, assigneeUuid: null }]) {
        await editIdea(assignment);
        await tell({ type: "user", actorUuid: w.person.actorUuid });
        await reviewed(uuid);
        await tell();
        await reviewed(other);
        await tell();
        expect(await groupRow()).toBeNull();
        expect(await stateRow(uuid)).toMatchObject({ unreviewedSince: null });
        expect(await stateRow(other)).toMatchObject({ unreviewedSince: null });
        await db.pullRequestReviewState.deleteMany();
      }
      expect(await notices()).toEqual([]);
    });
  });

  describe("commits that no review covers", () => {
    it("new commits on a reviewed draft are told once after 15 minutes, and again only after a review covered them", async () => {
      const uuid = await seed(1, { reportedHeadSha: B });
      await reviewed(uuid);
      await tell();
      const { unreviewedSince } = (await stateRow(uuid))!;
      expect(unreviewedSince).toBeInstanceOf(Date);
      await tick();
      expect((await stateRow(uuid))!.unreviewedSince).toEqual(unreviewedSince);
      await db.pullRequestReviewState.update({ where: { branchUuid: uuid }, data: { unreviewedSince: minutes(-14) } });
      await tick();
      expect(await notices()).toEqual([]);
      await wait15();
      await tick();
      expect(await notices()).toMatchObject([{ recipientUuid: homer.actorUuid, action: "mentioned", message: UNREVIEWED(PR(1)) }]);
      expect((await comments()).map(({ content }) => content)).toEqual([UNREVIEWED(PR(1))]);
      await editRecord(uuid, { reportedHeadSha: C });
      await tick();
      expect(await messages()).toHaveLength(1);

      await reviewed(uuid, C);
      await tell();
      expect(await stateRow(uuid)).toMatchObject({ unreviewedSince: null, unreviewedToldAt: null });
      await editRecord(uuid, { reportedHeadSha: A });
      await tell();
      await wait15();
      await tell();
      expect((await messages()).filter((text) => text === UNREVIEWED(PR(1)))).toHaveLength(2);
    });

    it("an agent that has them reviewed in time gets no message", async () => {
      const uuid = await seed(1, { reportedHeadSha: B });
      await reviewed(uuid);
      await tell();
      await wait15();
      await recordReview(uuid, B, { kind: "new_commits" });
      await vi.waitFor(async () => expect(await stateRow(uuid)).toMatchObject({ unreviewedSince: null }));
      await tick();
      expect(await notices()).toEqual([]);
    });

    it("a first pull request in another repository after a pass is told as well, and only that one", async () => {
      await reviewed(await seed(1));
      const api = await seed(7, {}, { repo: API });
      await tell();
      await wait15();
      await tell();
      expect(await messages()).toEqual([UNREVIEWED(PR(7, API))]);
      await reviewed(api);
      await tell();
      expect(await stateRow(api)).toMatchObject({ unreviewedSince: null, unreviewedToldAt: null });
    });

    it("a task that is open again starts the 15 minutes from the beginning", async () => {
      const uuid = await seed(1, { reportedHeadSha: B });
      await reviewed(uuid);
      await tell();
      await wait15();
      await reopen();
      await tell();
      expect(await stateRow(uuid)).toMatchObject({ unreviewedSince: null });
      await editTask(tasks[1], { status: "done", completedAt: minutes(-60) });
      await tell();
      expect(await notices()).toEqual([]);
      expect((await stateRow(uuid))!.unreviewedSince!.getTime()).toBeGreaterThan(minutes(-1).getTime());
    });

    it("asks for the newest commit when a report left it out", async () => {
      await reviewed(await seed(1, { reportedHeadSha: null }));
      await tell();
      await wait15();
      await tell();
      expect(await messages()).toEqual([`Chorus doesn't know the newest commit of ${PR(1)}, so it can't tell whether a review covers it. Record the PR again with its newest commit.`]);
    });

    it("a pull request without a review and without a known commit counts as not covered", async () => {
      await reviewed(await seed(1));
      const api = await seed(7, { reportedHeadSha: null }, { repo: API });
      await tell();
      await wait15();
      await tell();
      expect(await messages()).toEqual([`Chorus doesn't know the newest commit of ${PR(7, API)}, so it can't tell whether a review covers it. Record the PR again with its newest commit.`]);
      expect(await stateRow(api)).toMatchObject({ unreviewedToldAt: expect.any(Date) });
    });
  });

  describe("taking the pull requests out of draft", () => {
    it("the last task verified after the review: told once after 15 minutes, with every draft", async () => {
      await reviewed(await seed(1));
      await reviewed(await seed(7, {}, { repo: API }));
      await reopen();
      await tell();
      expect(await groupRow()).toBeNull();
      await verify(w.person);
      await vi.waitFor(async () => expect((await groupRow())?.canLeaveSince).toBeInstanceOf(Date));
      await tick();
      expect(await notices()).toEqual([]);
      await wait15();
      await tick();
      expect(await notices()).toMatchObject([{ recipientUuid: homer.actorUuid, action: "mentioned", message: LEAVE(branch, PR(1), PR(7, API)) }]);
      expect(await comments()).toHaveLength(1);
      await tick();
      expect(await notices()).toHaveLength(1);
    });

    it("an agent that takes them out in time gets no message, and one that takes out only some is told the rest", async () => {
      const web = await seed(1);
      const api = await seed(7, {}, { repo: API });
      await reviewed(web);
      await reviewed(api);
      await tell();
      await wait15();
      await editRecord(web, { reportedStatus: "open", reportedCanMerge: false });
      await tell();
      expect(await messages()).toEqual([LEAVE(branch, PR(7, API))]);
      await editRecord(api, { reportedStatus: "open", reportedCanMerge: false });
      await tell();
      expect(await groupRow()).toMatchObject({ canLeaveSince: null, leaveDraftToldAt: null });
      await tick();
      expect(await messages()).toHaveLength(1);
    });

    it("waits for a repository whose only pull request was closed, until its record is removed", async () => {
      await reviewed(await seed(1));
      const closed = await seed(7, { reportedStatus: "closed" }, { repo: API });
      await tell();
      await tick();
      expect((await groupRow())?.canLeaveSince ?? null).toBeNull();
      await removeBranchRecord(w.person, ideaUuid, closed);
      await vi.waitFor(async () => expect((await groupRow())?.canLeaveSince).toBeInstanceOf(Date));
      await wait15();
      await tell();
      expect(await messages()).toEqual([LEAVE(branch, PR(1))]);
    });

    it("new commits end the wait, and a review of them starts it again", async () => {
      const uuid = await seed(1);
      await reviewed(uuid);
      await tell();
      await wait15();
      await editRecord(uuid, { reportedHeadSha: B });
      await tell();
      expect(await groupRow()).toMatchObject({ canLeaveSince: null });
      await reviewed(uuid, B);
      await tell();
      expect((await groupRow())!.canLeaveSince!.getTime()).toBeGreaterThan(minutes(-1).getTime());
      expect(await notices()).toEqual([]);
    });
  });

  describe("a pull request that can be merged", () => {
    const open = (over: Stored = {}, options?: Parameters<typeof seed>[2]) => seed(1, { reportedStatus: "open", ...over }, options);

    it("is told once to the idea's person, wakes no agent and leaves no comment", async () => {
      await online(homer);
      const uuid = await open();
      await reviewed(uuid);
      await tell();
      expect(await notices()).toMatchObject([{
        recipientType: "user", recipientUuid: w.person.actorUuid, action: "pull_request_ready", message: READY(PR(1)), actorType: "system", actorName: "Chorus",
        entityType: "idea", entityUuid: ideaUuid, entityTitle: "CSV export", projectUuid: w.projectUuid,
      }]);
      await tick();
      expect(await notices()).toHaveLength(1);
      expect(await turns()).toEqual([]);
      expect(await comments()).toEqual([]);
    });

    it("isn't told again when the host's answer changes back and forth, after an update from main, or after a second pass of the same commit", async () => {
      const uuid = await open();
      await recordReview(uuid, A);
      await vi.waitFor(async () => expect(await messages()).toEqual([READY(PR(1))]));
      for (const reportedCanMerge of [false, true, null, true]) {
        await editRecord(uuid, { reportedCanMerge });
        await tell();
      }
      await editRecord(uuid, { reportedHeadSha: B });
      await tell();
      await recordReview(uuid, B, { kind: "main_update" });
      await recordReview(uuid, B);
      await tell();
      expect(await reviewService.listReviewGroups(db as never, { companyUuid: w.companyUuid, ideaUuid })).toMatchObject([{ pullRequests: [{ state: "ready" }] }]);
      expect(await messages()).toHaveLength(1);
    });

    it("is told again after newer commits were reviewed, once", async () => {
      const uuid = await open();
      await recordReview(uuid, A);
      await vi.waitFor(async () => expect(await messages()).toHaveLength(1));
      await editRecord(uuid, { reportedHeadSha: B });
      await tell();
      expect(await messages()).toHaveLength(1);
      await recordReview(uuid, B, { kind: "new_commits" });
      await vi.waitFor(async () => expect(await messages()).toEqual([READY(PR(1)), READY(PR(1))]));
      await tick();
      expect(await messages()).toHaveLength(2);
    });

    it("is told once also when the database's clock is ahead", async () => {
      await reviewed(await open(), A, minutes(3));
      await tell();
      await tell();
      expect(await messages()).toHaveLength(1);
    });

    it("a review that is recorded between the first look and the lock doesn't cause a second message", async () => {
      const uuid = await open();
      await reviewed(uuid);
      const real = reviewService.lockReviewState;
      vi.spyOn(reviewService, "lockReviewState").mockImplementationOnce(async (tx, idea) => {
        await tx.pullRequestReviewState.update({ where: { branchUuid: uuid }, data: { reviewedAt: new Date(Date.now() + 5) } });
        return real(tx, idea);
      });
      await tell();
      await new Promise((resolve) => setTimeout(resolve, 10));
      await tell();
      expect(await messages()).toHaveLength(1);
    });

    it("a replacement that is in two groups is told only when it is ready in both", async () => {
      await inSets();
      await reopen();
      const uuid = await open({}, { name: "fix/both", taskUuid: tasks[0] });
      await db.ideaBranchTask.create({ data: { branchUuid: uuid, taskUuid: tasks[1] } });
      await reviewed(uuid);
      await tell();
      expect(await notices()).toEqual([]);
      await editTask(tasks[1], { status: "done", completedAt: minutes(-60) });
      await tell();
      expect(await messages()).toEqual([READY(PR(1))]);
    });

    it("an earlier one in two groups that is ready in only one of them at the first read is told when it is ready in both", async () => {
      await inSets();
      await reopen();
      const uuid = await open({}, { name: "fix/both", taskUuid: tasks[0] });
      await db.ideaBranchTask.create({ data: { branchUuid: uuid, taskUuid: tasks[1] } });
      await reviewed(uuid);
      await db.ideaBranch.update({ where: { uuid }, data: {
        createdAt: minutes(-60), prRecordedAt: minutes(-60), hostReadAt: new Date(), hostStatus: "open", headSha: A, canMerge: true,
      } });
      await db.gitHostWatchStart.create({ data: { companyUuid: w.companyUuid, hostId: "github", watchedSince: minutes(-30) } });
      await tell();
      expect(await db.pullRequestWatch.findUnique({ where: { branchUuid: uuid } })).toMatchObject({ startedAt: expect.any(Date) });
      expect(await notices()).toEqual([]);
      await editTask(tasks[1], { status: "done", completedAt: minutes(-60) });
      await tell();
      expect(await messages()).toEqual([READY(PR(1))]);
    });
  });

  describe("a pull request that is too large", () => {
    it.each([
      [10_000, 1, "10,000 changed lines in 1 files"],
      [1, 150, "1 changed lines in 150 files"],
    ])("%i lines and %i files: told once to the person, and nothing is blocked", async (reportedLines, reportedFiles, size) => {
      await online(homer);
      await reopen();
      const uuid = await seed(1, { reportedLines, reportedFiles });
      await tell();
      await tick();
      expect(await notices()).toMatchObject([{ recipientType: "user", recipientUuid: w.person.actorUuid, action: "pull_request_too_large", actorName: "Chorus" }]);
      expect((await notices())[0].details).toEqual({ pullRequest: { repository: expect.any(String), number: expect.any(Number), url: expect.any(String) } });
      expect((await messages())[0]).toContain(`${PR(1)} has ${size}`);
      expect(await turns()).toEqual([]);
      expect(await comments()).toEqual([]);
      await editRecord(uuid, { reportedLines: 5, reportedFiles: 5 });
      await tell();
      await editRecord(uuid, { reportedLines, reportedFiles });
      await tell();
      expect(await notices()).toHaveLength(1);
      await reviewed(uuid);
      await verify(w.person);
      expect(await reviewService.listReviewGroups(db as never, { companyUuid: w.companyUuid, ideaUuid })).toMatchObject([{ canLeaveDraft: true, missing: [] }]);
    });

    it("one line and one file below the limits tells nothing", async () => {
      await reopen();
      await seed(1, { reportedLines: 9_999, reportedFiles: 149 });
      await tell();
      expect(await notices()).toEqual([]);
      expect(await db.pullRequestReviewState.count()).toBe(0);
    });

    it("a record that is pointed to another pull request is told about that one too", async () => {
      await reopen();
      const uuid = await seed(1, { reportedLines: 20_000 });
      await tell();
      await updateBranchRecord(w.person, ideaUuid, uuid, { pullRequestUrl: PR(2), status: "open" });
      await editRecord(uuid, { reportedLines: 30_000, reportedFiles: 1 });
      await tell();
      expect((await messages()).map((text) => text.split(" ", 1)[0])).toEqual([PR(1), PR(2)]);
    });
  });

  describe("the idea's person", () => {
    let lisa: AuthContext;
    let ownedByLisa: AgentAuthContext;
    beforeEach(async () => {
      const { uuid } = await db.user.create({ data: { companyUuid: w.companyUuid, oidcSub: `lisa-${w.companyUuid}`, name: "Lisa" } });
      lisa = { type: "user", companyUuid: w.companyUuid, actorUuid: uuid } as AuthContext;
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: uuid, role: "editor" } });
      ownedByLisa = await w.newAgent("Bart", ["developer_agent"]);
      await db.agent.update({ where: { uuid: ownedByLisa.actorUuid }, data: { ownerUuid: uuid } });
      await reviewed(await seed(1, { reportedStatus: "open" }));
    });
    const instanceOf = (agent: AgentAuthContext) => online(agent);

    it.each<[string, () => Promise<object>, "lisa" | "person"]>([
      ["the assigned person", async () => ({ assigneeType: "user", assigneeUuid: lisa.actorUuid }), "lisa"],
      ["the owner of the assigned agent", async () => ({ assigneeType: "agent", assigneeUuid: ownedByLisa.actorUuid }), "lisa"],
      ["the owner of an agent that is pinned to an instance", async () => ({ assigneeType: "agent_instance", assigneeUuid: await instanceOf(ownedByLisa) }), "lisa"],
      ["the creator when nobody is assigned", async () => ({ assigneeType: null, assigneeUuid: null }), "person"],
      ["the owner of the agent that created it when nobody is assigned", async () => ({ assigneeType: null, assigneeUuid: null, createdByUuid: ownedByLisa.actorUuid }), "lisa"],
      ["the creator when the assignee is gone", async () => ({ assigneeType: "agent", assigneeUuid: "00000000-0000-4000-8000-000000000000" }), "person"],
    ])("is %s", async (_name, assignment, expected) => {
      await editIdea(await assignment());
      await tell();
      expect((await notices()).filter(({ action }) => action !== "mentioned"))
        .toMatchObject([{ recipientType: "user", recipientUuid: expected === "lisa" ? lisa.actorUuid : w.person.actorUuid, action: "pull_request_ready" }]);
      expect(await turns()).toEqual([]);
    });

    it("gets nothing without access to the project, and the message once they have it", async () => {
      await editIdea({ assigneeType: "user", assigneeUuid: w.outsider.actorUuid });
      await tell();
      await tick();
      expect(await notices()).toEqual([]);
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
      await tick();
      expect(await notices()).toMatchObject([{ recipientUuid: w.outsider.actorUuid }]);
    });

    it("gets neither notification with the setting off, and none later for what happened before it was on again", async () => {
      await db.ideaBranch.updateMany({ data: { reportedLines: 10_000 } });
      const owner = { ownerType: "user", ownerUuid: w.person.actorUuid };
      await db.notificationPreference.create({ data: { companyUuid: w.companyUuid, ...owner, pullRequests: false } });
      await tell();
      await db.notificationPreference.update({ where: { ownerType_ownerUuid: owner }, data: { pullRequests: true } });
      await tell();
      await tick();
      expect(await notices()).toEqual([]);
    });

    it("the setting doesn't stop the messages to the agent", async () => {
      await db.notificationPreference.create({ data: { companyUuid: w.companyUuid, ownerType: "user", ownerUuid: w.person.actorUuid, pullRequests: false } });
      await db.pullRequestReviewState.deleteMany();
      await tell();
      expect(await messages()).toEqual([ASK(branch)]);
    });
  });

  describe("exactly once", () => {
    it("when several runs find the same changes at the same moment", async () => {
      await online(homer);
      await seed(1, { reportedLines: 10_000 });
      await Promise.all([tell(), tell({ type: "user", actorUuid: w.person.actorUuid }), tell(), tick()]);
      expect((await notices()).map(({ action }) => action).sort()).toEqual(["mentioned", "pull_request_too_large"]);
      expect(await comments()).toHaveLength(1);
      expect(await turns()).toHaveLength(1);
    });

    it.runIf(concurrent)("two people finish the last two tasks at the same moment", async () => {
      await seed(1);
      await reopen(tasks[0]);
      await reopen(tasks[1]);
      await Promise.all(tasks.map((uuid) => verify(w.person, uuid)));
      await vi.waitFor(async () => expect(await messages()).toEqual([ASK(branch)]));
      await settle();
      expect(await messages()).toEqual([ASK(branch)]);
    });

    it.runIf(concurrent)("a second run waits for the first, which has written the notification, and then sends nothing", async () => {
      await seed(1);
      const [first, second] = await overlapCalls(
        db, APP, (client) => { state.db = client; }, () => tell(), { after: isOperation("Notification", "create") }, () => tell(),
      ).finally(() => { state.db = db; });
      expect(first.error).toBeUndefined();
      expect(second.error).toBeUndefined();
      expect(await messages()).toEqual([ASK(branch)]);
      expect(await comments()).toHaveLength(1);
    });

    it.runIf(concurrent)("a correction of the record waits for a message about the earlier pull request, and nothing of it is left", async () => {
      await reopen();
      const uuid = await seed(1, { reportedLines: 20_000 });
      const [first, second] = await overlapCalls(
        db, APP, (client) => { state.db = client; }, () => tell(), { after: isOperation("Notification", "create") },
        () => updateBranchRecord(w.person, ideaUuid, uuid, { pullRequestUrl: PR(2), status: "open" }),
      ).finally(() => { state.db = db; });
      expect(first.error).toBeUndefined();
      expect(second.error).toBeUndefined();
      expect(await stateRow(uuid)).toBeNull();
    });

    it("a server that stops before the commit has saved nothing, and the timer sends the message", async () => {
      await online(homer);
      await seed(1);
      vi.spyOn(commentService, "createSystemCommentInTx").mockRejectedValueOnce(new Error("The server stopped"));
      await expect(tell()).rejects.toThrow("The server stopped");
      expect([await notices(), await turns(), await comments(), await groupRow()]).toEqual([[], [], [], null]);
      await tick();
      expect(await messages()).toEqual([ASK(branch)]);
      expect(await turns()).toHaveLength(1);
      expect(await comments()).toHaveLength(1);
    });

    it("sends nothing when it is not due any more inside the lock, and the new text when that changed", async () => {
      const uuid = await seed(1, { reportedLines: 10_000 });
      await reopen();
      const real = reviewService.lockReviewState;
      const before = (change: (tx: Parameters<typeof real>[0]) => Promise<unknown>) =>
        vi.spyOn(reviewService, "lockReviewState").mockImplementationOnce(async (tx, idea) => { await change(tx); return real(tx, idea); });
      before((tx) => tx.ideaBranch.update({ where: { uuid }, data: { reportedLines: 9 } }));
      await tell();
      expect(await notices()).toEqual([]);
      await editRecord(uuid, { reportedLines: 10_000 });
      before((tx) => tx.ideaBranch.update({ where: { uuid }, data: { reportedLines: 12_345 } }));
      await tell();
      expect(await messages()).toEqual([expect.stringContaining("12,345 changed lines")]);
    });
  });

  describe("after a change", () => {
    const ask = () => vi.waitFor(async () => expect(await messages()).toEqual([ASK(branch)]));

    it("a deleted task, a removed link and a new link", async () => {
      await seed(1);
      await reopen();
      await deleteTask(tasks[1], w.person);
      await ask();

      const quick = await newTask({ proposalUuid: null, status: "open", completedAt: null });
      await updateTask(quick, { ideaUuid }, actor(w.person));
      await vi.waitFor(async () => expect((await groupRow())?.finalAskedAt).toBeNull());
      await updateTask(quick, { ideaUuid: null }, actor(w.person));
      await vi.waitFor(async () => expect(await messages()).toHaveLength(2));
    });

    it("the assigned agent that deletes the last open task gets no message", async () => {
      await seed(1);
      await reopen();
      await deleteTask(tasks[1], homer);
      await vi.waitFor(async () => expect((await groupRow())?.finalAskedAt).toBeInstanceOf(Date));
      expect(await notices()).toEqual([]);
    });

    it("a task that moves to a later set", async () => {
      const sets = await inSets();
      const more = await newTask({ status: "open", completedAt: null, taskSetUuid: sets[0] });
      await seed(1);
      await tell();
      expect(await notices()).toEqual([]);
      await moveTaskToSet(w.person, more, sets[1]);
      await ask();
    });

    it("an approved proposal with new tasks, and one whose approval is revoked", async () => {
      await seed(1);
      await tell();
      const { uuid } = await db.proposal.create({ data: {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "More", inputType: "idea", inputUuids: [ideaUuid], status: "pending",
        createdByUuid: w.person.actorUuid, createdByType: "user", taskDrafts: [{ uuid: "t1", title: "Build", description: "d", acceptanceCriteriaItems: [{ description: "works" }] }],
      } });
      await approveProposal(uuid, w.companyUuid, w.person.actorUuid, null, "user", w.person);
      await vi.waitFor(async () => expect((await groupRow())?.finalAskedAt).toBeNull());
      await revokeProposal(uuid, w.companyUuid, w.person.actorUuid, undefined, w.person);
      await vi.waitFor(async () => expect(await messages()).toEqual([ASK(branch), ASK(branch)]));
    });

    it("a design task and a change that finishes nothing start no work", async () => {
      await seed(1);
      await reopen();
      const load = vi.spyOn(reviewService, "loadReviewGroups");
      await createTask({ companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid, title: "Draw", isDesign: true, createdByUuid: w.person.actorUuid });
      await createTask({ companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Alone", createdByUuid: w.person.actorUuid });
      await updateTask(tasks[1], { status: "in_progress" }, actor(w.person), "to_verify");
      await updateTask(tasks[1], { title: "Renamed" }, actor(w.person));
      await settle();
      expect(load).not.toHaveBeenCalled();
    });
  });

  describe("the timer of the pull request check", () => {
    /** Connects the workspace, which watches its pull requests from now on: records from before that start without a message. */
    const connect = async () => {
      await connections.setGitHostConnection({ ...w.person, workspaceAdmin: true } as AuthContext, "forge", { token: "secret-token" }, new AbortController().signal);
      await connections.noteWatchStart(w.companyUuid, "forge");
    };
    const onForge = (over: Stored = {}) => seed(1, { reportedStatus: null, reportedAt: null, hostStatus: "draft", hostReadAt: minutes(-10), headSha: A, ...over }, { hostId: "forge" });

    it("tells what it has just read", async () => {
      await connect();
      const uuid = await onForge();
      await reviewed(uuid);
      answers.set(1, { status: "open", additions: 9_000, deletions: 1_000 });
      await tick();
      expect((await notices()).map(({ action }) => action).sort()).toEqual(["pull_request_ready", "pull_request_too_large"]);
    });

    it("a page or a record that causes a read is told at once as well, and a read without a change starts nothing", async () => {
      await connect();
      const uuid = await onForge();
      await reviewed(uuid);
      answers.set(1, { status: "open" });
      await refresh.refreshBranches(w.companyUuid, [uuid]);
      expect(await messages()).toEqual([READY(PR(1))]);
      const load = vi.spyOn(reviewService, "loadReviewGroups");
      await refresh.refreshBranches(w.companyUuid, [uuid]);
      expect(load).not.toHaveBeenCalled();
    });

    it("looks only at ideas with an open pull request in a group", async () => {
      const found = () => reviewService.findIdeasWithOpenReviews(db as never, w.companyUuid);
      const uuid = await seed(1);
      expect(await found()).toEqual([ideaUuid]);
      const past = minutes(-10);
      for (const [data, expected] of [
        [{ hostStatus: "merged", hostReadAt: past }, false],
        [{ hostStatus: "closed", hostReadAt: minutes(1) }, false],
        [{ hostStatus: "closed", hostReadAt: past }, true],
        [{ hostStatus: null, hostReadAt: null, reportedStatus: "merged" }, false],
        [{ reportedStatus: "closed" }, false],
        [{ hostStatus: "open", hostReadAt: minutes(1) }, true],
        [{ hostStatus: null, hostReadAt: null, reportedStatus: null, reportedAt: null }, true],
      ] satisfies [Stored, boolean][]) {
        await editRecord(uuid, data);
        expect(await found(), JSON.stringify(data)).toEqual(expected ? [ideaUuid] : []);
      }
      await editIdea({ useFeatureBranch: false });
      expect(await found()).toEqual([]);
    });

    it("an idea that can't be read doesn't stop the next one of its company", async () => {
      await seed(1);
      const first = ideaUuid;
      ideaUuid = await w.newIdea({ title: "Other" });
      await editIdea({ useFeatureBranch: true, assigneeType: "agent", assigneeUuid: homer.actorUuid });
      await newTask({ proposalUuid: null, ideaUuid });
      await seed(2, {}, { name: suggestBranchName(ideaUuid, "Other") });
      vi.spyOn(reviewService, "loadReviewGroups").mockRejectedValueOnce(new Error("Unreadable"));
      await tick();
      expect(await notices()).toHaveLength(1);
      await tick();
      expect((await notices()).map(({ entityUuid }) => entityUuid).sort()).toEqual([first, ideaUuid].sort());
    });

    it("an idea or a company that can't be read doesn't stop the next one", async () => {
      await seed(1);
      const first = { w, ideaUuid, branch };
      w = await createWorld(db);
      ideaUuid = await w.newIdea({ title: "Other" });
      homer = await w.newAgent("Homer", ["pm_agent"]);
      await editIdea({ useFeatureBranch: true, assigneeType: "agent", assigneeUuid: homer.actorUuid });
      branch = suggestBranchName(ideaUuid, "Other");
      proposalUuid = await w.newProposal([ideaUuid], { status: "approved" });
      await newTask();
      await seed(2);
      const told = async () => (await db.notification.findMany({ select: { companyUuid: true, action: true }, where: { companyUuid: { in: [w.companyUuid, first.w.companyUuid] } } })).length;

      const find = vi.spyOn(reviewService, "findIdeasWithOpenReviews").mockRejectedValueOnce(new Error("Unreadable"));
      await tick();
      expect(find).toHaveBeenCalledTimes(2);
      expect(await told()).toBe(1);
      const load = vi.spyOn(reviewService, "loadReviewGroups").mockRejectedValueOnce(new Error("Unreadable"));
      await tick();
      expect(load.mock.calls.length).toBeGreaterThan(1);
      await tick();
      expect(await told()).toBe(2);
    });
  });
  // The message itself doesn't say which pull requests it is about. The row that keeps it for an offline agent does,
  // so that the agent isn't woken once all of them are merged or closed.
  describe("for an agent whose daemon is away, keeps the message with its pull requests", () => {
    const away = async () => db.daemonConnection.updateMany({ where: { agentInstanceUuid: await online(homer) }, data: { status: "offline" } });
    const keptPullRequests = async () => (await db.missedWake.findMany({ where: { companyUuid: w.companyUuid }, orderBy: { sentAt: "asc" } }))
      .map(({ agentUuid, itemUuid, openPullRequests }) => ({ agentUuid, itemUuid, openPullRequests: [...openPullRequests as { number: number }[]].sort((a, b) => a.number - b.number) }));
    const pr = (number: number, repoKey = WEB) => ({ hostId: "github", repoKey, number });
    const about = (...openPullRequests: object[]) => [{ agentUuid: homer.actorUuid, itemUuid: ideaUuid, openPullRequests }];

    it("the request for the final review: every pull request that isn't merged", async () => {
      await away();
      await seed(1);
      await seed(7, {}, { repo: API });
      await seed(9, { reportedStatus: "merged" }, { repo: "acme/docs" });
      await reopen();
      await tell();
      await verify(w.person);
      await vi.waitFor(async () => expect(await messages()).toEqual([ASK(branch)]));
      await vi.waitFor(async () => expect(await keptPullRequests()).toEqual(about(pr(1), pr(7, API))));
      expect(await turns()).toEqual([]);
    });

    it("commits that no review covers: that pull request", async () => {
      await away();
      await reviewed(await seed(1, { reportedHeadSha: B }));
      await reviewed(await seed(7, {}, { repo: API }));
      await tell();
      await wait15();
      await tick();
      expect(await messages()).toEqual([UNREVIEWED(PR(1))]);
      expect(await keptPullRequests()).toEqual(about(pr(1)));
    });

    it("taking the pull requests out of draft: every draft", async () => {
      await away();
      await reviewed(await seed(1));
      await reviewed(await seed(7, {}, { repo: API }));
      await reopen();
      await tell();
      await verify(w.person);
      await vi.waitFor(async () => expect((await groupRow())?.canLeaveSince).toBeInstanceOf(Date));
      await wait15();
      await tick();
      expect(await messages()).toEqual([LEAVE(branch, PR(1), PR(7, API))]);
      expect(await keptPullRequests()).toEqual(about(pr(1), pr(7, API)));
    });
  });
});
