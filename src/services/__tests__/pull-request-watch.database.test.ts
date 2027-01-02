// Telling the agent what is new about its pull request, and the idea's person when one can be merged.
// Runs the real services on PGlite, and on PostgreSQL when RESEARCH_DATABASE_URL is set.
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext, AuthContext, UserAuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
import type { GitHostErrorCode, GitHostProvider, PullRequestFacts, PullRequestRef, PullRequestReview } from "../git-hosts/provider";
import { callRoute, createWorld, isOperation, mcpTools, overlapCalls, startDatabase, startPostgresDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown, lockUrl: "" }));
vi.mock("@/lib/prisma", () => ({
  get prisma() { return state.db; },
  createDedicatedDatabaseClient: () => new pg.Client({ connectionString: state.lockUrl }),
}));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus, controlEventName: (id: string) => `control:${id}` }));
const pause = vi.hoisted(() => ({ delay: vi.fn(async (..._args: unknown[]) => {}) }));
vi.mock("node:timers/promises", async (original) => ({ ...(await original<object>()), setTimeout: pause.delay }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), getAuthContext: async () => state.auth }));

import { GET as getTaskBranches } from "@/app/api/tasks/[uuid]/branches/route";
import { recordBranch, updateBranchRecord } from "@/services/idea-branches/record.service";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPublicTools } from "@/mcp/tools/public";
import { shownPullRequest } from "@/services/idea-branches/shown-pull-request";
import { listIdeaBranches, listTaskBranches } from "@/services/idea-branches/view.service";
import { parseMentions } from "@/services/mention.service";
import { getPendingActions } from "@/services/pending-actions.service";
import { hidePullRequest, showPullRequestAgain } from "@/services/pull-request-pending.service";
import { refreshReviewState } from "@/services/pull-request-review-notice.service";
import { startWatches } from "@/services/pull-request-watch-marks.service";
import { refreshPullRequestWatch, refreshWatchedPullRequests, watchNote, withWatch } from "@/services/pull-request-watch.service";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `pull-request-watch-${process.pid}`;
const backends = [
  { name: "PGlite", start: startDatabase, embedded: "1", concurrent: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "pull_request_watch", APP), embedded: "", concurrent: true }] : []),
];

const REPO = "acme/web";
const LINK = (number: number, repo = REPO) => `https://forge.test/${repo}/pull/${number}`;
const [A, B] = ["a", "b"].map((digit) => digit.repeat(40));
const minutes = (count: number) => new Date(Date.now() + count * 60_000);
const NEXT = "Next: fix this on the PR's branch and push. Then end your turn. Chorus wakes you when the PR changes again.";
type Facts = Partial<PullRequestFacts>;
type Answer = Facts & { error?: GitHostErrorCode };

describe.each(backends)("watching pull requests on $name", { timeout: 30_000 }, ({ start, embedded, concurrent }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let ideaUuid: string;
  let taskUuid: string;
  let scout: AgentAuthContext;
  let refresh: typeof import("../idea-branches/refresh");
  let connections: typeof import("../git-hosts/connection.service");
  let removeHost: () => void;

  /** What the test host says for each pull request number, and for each commit. */
  const answers = new Map<number, Answer>();
  const failedChecks = new Map<string, string[]>();
  let beforeAnswer: () => Promise<unknown>;
  const forge: GitHostProvider = {
    id: "forge", displayName: "Forge", domain: "forge.test", tokenEnvVar: "GIT_HOST_FORGE_TOKEN",
    parseRepository: (input) => (input.startsWith("https://forge.test/") ? { repo: input.slice(19), url: input } : null),
    parsePullRequestUrl: (url) => {
      const found = /^https:\/\/forge\.test\/(.+)\/pull\/(\d+)$/.exec(url);
      return found && { repo: found[1], number: Number(found[2]), url };
    },
    branchUrl: (repo, name) => `https://forge.test/${repo}/${name}`,
    validateToken: () => ({ ok: true }),
    checkConnection: async () => ({ ok: true, account: "reader", tokenExpiresAt: null }),
    readPullRequests: async (_context, refs: PullRequestRef[]) => {
      await beforeAnswer();
      return refs.map(({ number }) => {
        const { error, ...facts } = answers.get(number) ?? {};
        if (error) return { ok: false as const, code: error, message: "No" };
        return {
          ok: true as const, status: "open" as const, headBranch: `work-${number}`, headSha: A, additions: 1, deletions: 2, changedFiles: 3, mergedAt: null, canMerge: true,
          hasConflict: false, changesRequested: false, approvedSha: null, reviews: [], ...facts,
        };
      });
    },
    readChecks: async (_context, refs) => refs.map(({ sha }) => {
      const failed = (failedChecks.get(sha) ?? []).map((name) => ({ name, url: null }));
      return { ok: true as const, state: failed.length ? "failed" as const : "passed" as const, failed, missingPermissions: [] };
    }),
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

  const newTask = async (over: object = {}) => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, ideaUuid, title: "Export as CSV", status: "in_progress", createdByUuid: w.person.actorUuid,
    assigneeType: "agent", assigneeUuid: scout.actorUuid, assignedAt: new Date(), ...over,
  } as never })).uuid;
  const editTask = (data: object, uuid = taskUuid) => db.task.update({ where: { uuid }, data });
  const editIdea = (data: object) => db.idea.update({ where: { uuid: ideaUuid }, data });

  /** A recorded pull request, stored without the services. `at`: minutes from now. */
  async function seed(number: number, { over = {} as object, taskUuids = [taskUuid], repo = REPO, at = 1 } = {}) {
    const key = { ideaUuid, hostId: "forge", repoKey: repo };
    const repository = await db.ideaRepository.upsert({
      where: { ideaUuid_hostId_repoKey: key }, update: {},
      create: { ...key, companyUuid: w.companyUuid, repo, url: `https://forge.test/${repo}`, addedByType: "user", addedByUuid: w.person.actorUuid },
    });
    return (await db.ideaBranch.create({ data: {
      companyUuid: w.companyUuid, repositoryUuid: repository.uuid, branch: `work-${number}`, prNumber: number, prUrl: LINK(number, repo), createdAt: minutes(at),
      tasks: { create: taskUuids.map((uuid) => ({ taskUuid: uuid })) }, ...over,
    } as never })).uuid;
  }
  const admin = () => ({ ...w.person, workspaceAdmin: true }) as AuthContext;
  const connect = () => connections.setGitHostConnection(admin(), "forge", { token: "secret-token" }, new AbortController().signal);
  const tick = () => refresh.runPullRequestRefresh();
  /** One pass after the host has changed its answer. */
  const says = async (answer: Answer, number = 1) => {
    answers.set(number, answer);
    await tick();
  };
  let reviewCount = 0;
  const review = (reviewState: PullRequestReview["state"], over: Partial<PullRequestReview> = {}): PullRequestReview => {
    const id = `${++reviewCount}`;
    return { id, author: "dana-r", state: reviewState, hasComments: true, submittedAt: minutes(reviewCount), url: `https://forge.test/review/${id}`, ...over };
  };

  const notices = (action?: string) => db.notification.findMany({ where: { companyUuid: w.companyUuid, action }, orderBy: { id: "asc" } });
  const messages = async () => (await notices()).map(({ message }) => message);
  const comments = () => db.comment.findMany({ where: { companyUuid: w.companyUuid, authorType: "system" }, orderBy: { id: "asc" } });
  const turns = () => db.daemonSessionTurn.findMany({ where: { session: { companyUuid: w.companyUuid } } });
  const watch = (branchUuid: string) => db.pullRequestWatch.findUnique({ where: { branchUuid } });
  const pending = async (auth: UserAuthContext = w.person) => (await getPendingActions(auth, { types: ["pull_request_ready"] })).items;
  async function online(agent: AgentAuthContext) {
    const place = { companyUuid: w.companyUuid, agentUuid: agent.actorUuid, host: "host", cwd: "/work" };
    const { uuid: agentInstanceUuid } = await db.agentInstance.create({ data: place });
    await db.daemonConnection.create({ data: { ...place, agentInstanceUuid, clientType: "claude_code", status: "online" } });
  }

  beforeEach(async () => {
    // A tick looks at every company, so nothing of the test before may be left.
    await db.ideaBranch.deleteMany();
    await db.gitHostConnection.deleteMany();
    await db.gitHostWatchStart.deleteMany();
    w = await createWorld(db);
    scout = await w.newAgent("Scout", ["developer_agent"]);
    ideaUuid = await w.newIdea({ title: "Exports" });
    await editIdea({ assigneeType: "agent", assigneeUuid: scout.actorUuid });
    taskUuid = await newTask();
    answers.clear();
    failedChecks.clear();
    beforeAnswer = async () => {};
    state.auth = w.person;
    vi.clearAllMocks();
  });
  afterEach(() => {
    state.db = db;
    vi.restoreAllMocks();
  });

  describe("news for the agent", () => {
    beforeEach(connect);

    const text = (lines: string[], next = NEXT) => [`PR [${REPO}#1](${LINK(1)}) changed:`, ...lines.map((line) => `- ${line}`), "", next].join("\n");
    const waiting = "Next: end your turn. Chorus wakes you when the PR changes again.";

    it.each<[string, () => { answer: Answer; checks?: string[]; message: string }]>([
      ["changes_requested", () => {
        const request = review("changes_requested");
        return { answer: { changesRequested: true, reviews: [request] }, message: text([`Changes requested by dana-r: ${request.url}`]) };
      }],
      ["review", () => {
        const comment = review("commented", { author: null });
        return { answer: { reviews: [comment] }, message: text([`Review with comments: ${comment.url}`], "Next: read the comments. If they ask for a change, make it on the PR's branch and push. Then end your turn. Chorus wakes you when the PR changes again.") };
      }],
      ["conflict", () => ({ answer: { hasConflict: true, canMerge: false }, message: text(["Conflict with the base branch"]) })],
      ["checks_failed", () => ({ answer: {}, checks: ["build", "test"], message: text([`2 checks failed on ${A.slice(0, 7)}: build, test`]) })],
      ["approved", () => ({ answer: { approvedSha: A, canMerge: false }, message: text([`Approved at ${A.slice(0, 7)}. Chorus tells the person who merges.`], waiting) })],
      ["merged", () => ({ answer: { status: "merged", mergedAt: new Date() }, message: text(["Merged"], "Next: finish what is left of the work.") })],
      ["closed", () => ({ answer: { status: "closed" }, message: text(["Closed without a merge"], "Next: if it is still needed, open a new PR and record it. Otherwise say on this page why not.") })],
    ])("%s wakes the task's agent once, with the same text as a comment by Chorus", async (_kind, make) => {
      const { answer, checks, message } = make();
      await online(scout);
      await seed(1);
      await tick();
      expect(await notices()).toEqual([]);
      if (checks) {
        // The checks of a commit that passed are not read again at once.
        failedChecks.set(A, checks);
        await db.ideaBranch.updateMany({ data: { checksReadAt: minutes(-60) } });
      }
      await says(answer);
      const [notice, ...more] = await notices();
      expect(more).toEqual([]);
      expect(notice).toMatchObject({ recipientType: "agent", recipientUuid: scout.actorUuid, action: "mentioned", message, entityType: "task", entityUuid: taskUuid, actorName: "Chorus" });
      expect(await comments()).toMatchObject([{ targetType: "task", targetUuid: taskUuid, content: message, authorUuid: "system" }]);
      expect(await turns()).toMatchObject([{ wakeNotificationUuid: notice.uuid }]);
      await tick();
      await refreshPullRequestWatch(ideaUuid);
      expect(await notices()).toHaveLength(1);
    });

    // The row that keeps the message for an offline agent names the pull request while it is open: a merge before the
    // agent is back then ends the message. The news of a merge or a close names none, so it is still delivered.
    it.each<[string, () => Answer, number[]]>([
      ["requested changes", () => ({ changesRequested: true, reviews: [review("changes_requested")] }), [1]],
      ["a merge", () => ({ status: "merged", mergedAt: new Date() }), []],
      ["a close", () => ({ status: "closed" }), []],
    ])("keeps the news of %s for an agent whose daemon is away, with the pull request only while it is open", async (_news, answer, numbers) => {
      await online(scout);
      await db.daemonConnection.updateMany({ where: { agentUuid: scout.actorUuid }, data: { status: "offline" } });
      await seed(1);
      await tick();
      await says(answer());
      expect(await notices()).toHaveLength(1);
      expect(await turns()).toEqual([]);
      const kept = await db.missedWake.findMany({ where: { companyUuid: w.companyUuid } });
      expect(kept.map(({ agentUuid, itemType, itemUuid, openPullRequests }) => ({ agentUuid, itemType, itemUuid, openPullRequests }))).toEqual([{
        agentUuid: scout.actorUuid, itemType: "task", itemUuid: taskUuid, openPullRequests: numbers.map((number) => ({ hostId: "forge", repoKey: REPO, number })),
      }]);
    });

    describe("when the host doesn't know at first whether there is a conflict", () => {
      const UNKNOWN = { hasConflict: null, canMerge: null };
      const CONFLICT = { hasConflict: true, canMerge: false };
      beforeEach(connect);

      it("tells the conflict in the same pass, once, and lets no other news wait for it", async () => {
        await seed(1);
        failedChecks.set(A, ["build"]);
        let toldBefore: string[] = [];
        pause.delay.mockImplementationOnce(async () => {
          toldBefore = await messages();
          answers.set(1, CONFLICT);
        });
        await says(UNKNOWN);
        expect(toldBefore).toEqual([expect.stringContaining("- 1 check failed")]);
        const conflict = (await messages()).slice(1);
        expect(conflict).toEqual([expect.stringContaining("- Conflict with the base branch")]);
        expect(conflict[0]).not.toContain("check failed");
        await tick();
        expect(await messages()).toHaveLength(2);
      });

      it("tells it in the next pass when the second answer is unknown too", async () => {
        await seed(1);
        await says(UNKNOWN);
        expect(pause.delay).toHaveBeenCalledOnce();
        expect(await messages()).toEqual([]);
        await says(CONFLICT);
        await tick();
        expect(await messages()).toEqual([expect.stringContaining("- Conflict with the base branch")]);
      });

      it("tells it once after a server that stopped before the second question", async () => {
        await seed(1);
        pause.delay.mockImplementationOnce(async () => {
          answers.set(1, CONFLICT);
          state.db = db.$extends({ query: { $allOperations: async () => { throw new Error("stopped"); } } });
        });
        await says(UNKNOWN);
        state.db = db;
        expect(await messages()).toEqual([]);
        await tick();
        await tick();
        expect(await messages()).toEqual([expect.stringContaining("- Conflict with the base branch")]);
        expect(await comments()).toHaveLength(1);
      });

      it("stays quiet about a pull request from before the connection", async () => {
        // The setup above has already connected.
        await db.gitHostConnection.deleteMany();
        await db.gitHostWatchStart.deleteMany();
        const uuids = [await seed(1, { at: -120 }), await seed(2, { at: -120 })];
        await connect();
        answers.set(2, { approvedSha: A, canMerge: null });
        pause.delay.mockImplementationOnce(async () => void answers.set(1, CONFLICT).set(2, { approvedSha: A }));
        await says(UNKNOWN);
        expect(pause.delay).toHaveBeenCalledOnce();
        expect((await db.ideaBranch.findUniqueOrThrow({ where: { uuid: uuids[0] } })).hasConflict).toBe(true);
        await tick();
        expect(await notices()).toEqual([]);
        expect((await pending()).map(({ key }) => key)).toEqual([`pull_request_ready:${uuids[1]}`]);
      });
    });

    it("puts everything that is new between two passes in one message, also two reviews", async () => {
      await seed(1);
      const [first, second] = [review("commented"), review("changes_requested", { author: "lee" })];
      failedChecks.set(A, ["build"]);
      await says({ changesRequested: true, hasConflict: true, reviews: [second, first] });
      expect(await messages()).toEqual([text([
        `Changes requested by lee: ${second.url}`, `Review with comments by dana-r: ${first.url}`, "Conflict with the base branch", `1 check failed on ${A.slice(0, 7)}: build`,
      ])]);
    });

    it("a request whose reviewer approved later is not named as one, but its comments are", async () => {
      await seed(1);
      const [request, withdrawn] = [review("changes_requested"), review("changes_requested", { author: "lee" })];
      await says({ changesRequested: true, reviews: [review("approved", { author: "lee", hasComments: false }), withdrawn, request] });
      expect(await messages()).toEqual([text([`Changes requested by dana-r: ${request.url}`, `Review with comments by lee: ${withdrawn.url}`])]);
    });

    it("a push is quiet while changes are still requested, and a new request, a second conflict and a second close are told", async () => {
      const uuid = await seed(1);
      const request = review("changes_requested");
      await says({ changesRequested: true, hasConflict: true, reviews: [request] });
      expect(await notices()).toHaveLength(1);
      await says({ changesRequested: true, headSha: B, reviews: [request] });
      expect(await notices()).toHaveLength(1);
      expect(await watch(uuid)).toMatchObject({ conflictToldSha: null });

      const again = review("changes_requested");
      await says({ changesRequested: true, headSha: B, reviews: [again, request] });
      expect((await messages())[1]).toBe(text([`Changes requested by dana-r: ${again.url}`]));
      for (const hasConflict of [true, null, true, false, true]) await says({ headSha: B, hasConflict, reviews: [again, request] });
      expect((await messages()).slice(2)).toEqual([1, 2].map(() => text(["Conflict with the base branch"])));

      for (const status of ["closed", "open", "closed"] as const) await says({ headSha: B, status, reviews: [again, request] });
      expect((await messages()).slice(4).map((message) => message.split("\n")[1])).toEqual(["- Closed without a merge", "- Closed without a merge"]);
    });

    it("never repeats text from outside in full, and a name in it wakes nobody", async () => {
      await seed(1);
      const author = `@[Bob](agent:${scout.actorUuid})\n${"x".repeat(200)}`;
      failedChecks.set(A, [author]);
      await says({ changesRequested: true, reviews: [review("changes_requested", { author })] });
      const [message] = await messages();
      expect(message.split("\n")).toHaveLength(5);
      expect(message).not.toContain("](agent:");
      expect(message).not.toContain("x".repeat(100));
      // An agent reads the same names through the tools.
      const [{ pullRequest }] = await listTaskBranches(w.companyUuid, taskUuid);
      for (const name of [pullRequest!.reviews[0].author!, pullRequest!.checks!.failed[0].name]) {
        expect(name).not.toMatch(/\]\(agent:|\n/);
        expect(name).toHaveLength(100);
      }
    });

    it("a check name can't add a link or an image to the message", async () => {
      await seed(1);
      failedChecks.set(A, ["![x](https://evil.example/pixel.png)", "[Approve](https://evil.example)", "build (20.x)"]);
      await says({});
      const [message] = await messages();
      expect(message).toContain("`![x](https://evil.example/pixel.png)`, `[Approve](https://evil.example)`, build (20.x)");
    });

    it("two names next to each other don't make a mention", async () => {
      await seed(1);
      failedChecks.set(A, ["@[Bob", `x](agent:${scout.actorUuid})`, "test [node 20]"]);
      await says({});
      const [message] = await messages();
      expect(message).toContain(`3 checks failed on ${A.slice(0, 7)}: \`@(Bob\`, \`x](agent:${scout.actorUuid})\`, test [node 20]`);
      const [{ pullRequest }] = await listTaskBranches(w.companyUuid, taskUuid);
      const names = pullRequest!.checks!.failed.map(({ name }) => name).join(", ");
      for (const text of [message, (await comments())[0].content, names]) expect(parseMentions(text)).toEqual([]);
    });

    it("a second approval of the same commit is told after requested changes", async () => {
      await seed(1);
      const approved = { approvedSha: A, canMerge: false };
      await says(approved);
      await says({ ...approved, changesRequested: true, reviews: [review("changes_requested")] });
      await says(approved);
      await tick();
      const line = `- Approved at ${A.slice(0, 7)}`;
      expect((await messages()).map((message) => message.includes(line))).toEqual([true, false, true]);
    });

    it("each agent of the linked tasks hears it once, on a task that isn't finished, and the comment is on each of these tasks", async () => {
      const dock = await w.newAgent("Dock", ["developer_agent"]);
      const done = await newTask({ status: "done", title: "Done first" });
      const other = await newTask({ assigneeUuid: dock.actorUuid });
      await seed(1, { taskUuids: [done, taskUuid, other] });
      await says({ hasConflict: true });
      expect((await notices()).map(({ recipientUuid, entityUuid }) => [recipientUuid, entityUuid]).sort()).toEqual([[scout.actorUuid, taskUuid], [dock.actorUuid, other]].sort());
      expect((await comments()).map(({ targetUuid }) => targetUuid).sort()).toEqual([taskUuid, other].sort());
    });

    it("follows the idea when no task is linked, also for whether the work is finished", async () => {
      await db.task.delete({ where: { uuid: taskUuid } });
      const uuid = await seed(1, { taskUuids: [] });
      await says({ approvedSha: A, canMerge: false });
      expect(await notices()).toMatchObject([{ recipientUuid: scout.actorUuid, entityType: "idea", entityUuid: ideaUuid }]);
      await editIdea({ status: "closed" });
      await says({ status: "merged" });
      expect(await notices()).toHaveLength(1);
      expect(await watch(uuid)).toMatchObject({ finishedTold: "merged" });
    });

    it("after the work is finished, an approval, a merge and a close send nothing, but what needs work is told", async () => {
      await editTask({ status: "done" });
      const [one, two] = [await seed(1), await seed(2)];
      await says({ approvedSha: A, canMerge: false });
      await says({ status: "merged" });
      await says({ status: "closed" }, 2);
      expect(await notices()).toEqual([]);
      expect([await watch(one), await watch(two)]).toMatchObject([{ finishedTold: "merged" }, { finishedTold: "closed" }]);

      await seed(3);
      failedChecks.set(B, ["build"]);
      await says({ headSha: B, changesRequested: true, hasConflict: true, reviews: [review("commented"), review("changes_requested")] }, 3);
      const [message] = await messages();
      expect(message.split("\n").slice(1, -2).map((line) => line.split(/ by|:| on/)[0])).toEqual(["- Changes requested", "- Review with comments", "- Conflict with the base branch", "- 1 check failed"]);
    });

    it("a closed pull request is read again while the work isn't finished", async () => {
      const uuid = await seed(1);
      await says({ status: "closed" });
      await says({ status: "open" });
      expect(await watch(uuid)).toMatchObject({ finishedTold: null });
      await editTask({ status: "done" });
      await says({ status: "closed" });
      await says({ status: "open" });
      expect(await db.ideaBranch.findUnique({ where: { uuid } })).toMatchObject({ hostStatus: "closed" });
    });

    it("once told, a closed pull request is no work for the timer, also one that was reported as open", async () => {
      await seed(1, { over: { reportedStatus: "open", reportedAt: minutes(-5) } });
      await says({ status: "closed" });
      const loads: string[] = [];
      state.db = db.$extends({ query: { idea: { findUnique: ({ args, query }) => { loads.push("idea"); return query(args); } } } });
      await refreshWatchedPullRequests(new AbortController().signal);
      expect(loads).toEqual([]);
      expect(await notices()).toHaveLength(1);
    });

    describe("without an assigned agent", () => {
      beforeEach(() => editTask({ assigneeType: null, assigneeUuid: null }));

      it("the idea's person gets a notification with the facts, and no comment is written", async () => {
        await seed(1);
        failedChecks.set(A, ["build", "test"]);
        await says({ changesRequested: true, reviews: [review("changes_requested")] });
        const [notice, ...more] = await notices();
        expect(more).toEqual([]);
        expect(notice).toMatchObject({
          recipientType: "user", recipientUuid: w.person.actorUuid, action: "pull_request_needs_work", entityType: "idea", entityUuid: ideaUuid,
          details: { pullRequest: { repository: REPO, number: 1, url: LINK(1) }, news: ["changes_requested", "checks_failed"], failedChecks: 2 },
        });
        // The live message has them too, for its text on the screen.
        expect(bus.emit.mock.calls.flatMap(([, event]) => (event?.type === "new_notification" ? [event.details] : []))).toEqual([notice.details]);
        expect(await comments()).toEqual([]);
        await tick();
        expect(await notices()).toHaveLength(1);
      });

      it("isn't told about an approval or a merge, but about a close", async () => {
        const uuid = await seed(1);
        await seed(2);
        await says({ approvedSha: A, canMerge: false });
        expect(await watch(uuid)).toMatchObject({ approvedToldSha: A });
        await says({ status: "merged" });
        expect(await notices()).toEqual([]);
        await says({ status: "closed" }, 2);
        expect(await notices()).toMatchObject([{ action: "pull_request_needs_work", details: { news: ["closed"] } }]);
      });

      it("with the messages turned off, it counts as told", async () => {
        await db.notificationPreference.create({ data: { companyUuid: w.companyUuid, ownerType: "user", ownerUuid: w.person.actorUuid, pullRequests: false } });
        const uuid = await seed(1);
        await says({ hasConflict: true });
        expect(await notices()).toEqual([]);
        expect(await watch(uuid)).toMatchObject({ conflictToldSha: A });
      });
    });

    it("an agent without access to the project doesn't stop the others, and without any reader the next pass tries again", async () => {
      const uuid = await seed(1);
      const elsewhere = await db.user.create({ data: { companyUuid: w.companyUuid, oidcSub: `far-${w.companyUuid}`, name: "far" } });
      await db.agent.update({ where: { uuid: scout.actorUuid }, data: { ownerUuid: elsewhere.uuid } });
      await says({ hasConflict: true });
      expect(await notices()).toEqual([]);
      expect(await watch(uuid)).toMatchObject({ conflictToldSha: null });
      const other = await newTask({ assigneeUuid: (await w.newAgent("Dock", ["developer_agent"])).actorUuid });
      await db.ideaBranchTask.create({ data: { branchUuid: uuid, taskUuid: other } });
      await tick();
      expect(await notices()).toMatchObject([{ entityUuid: other }]);
    });

    it("correcting the pull request of a record forgets what was told", async () => {
      const uuid = await seed(1);
      await says({ hasConflict: true });
      answers.set(2, { hasConflict: true });
      await updateBranchRecord(w.person, ideaUuid, uuid, { pullRequestUrl: LINK(2), status: "open" });
      await vi.waitFor(async () => expect((await messages()).map((message) => message.split(" changed")[0])).toEqual([`PR [${REPO}#1](${LINK(1)})`, `PR [${REPO}#2](${LINK(2)})`]));
    });
  });

  describe("a stop between two steps", () => {
    beforeEach(connect);
    const failOnce = (model: string, operation: string) => {
      let failed = false;
      state.db = db.$extends({ query: { $allOperations: async ({ model: at, operation: name, args, query }) => {
        if (!failed && at === model && name === operation) {
          failed = true;
          throw new Error("stopped");
        }
        return query(args);
      } } });
      return () => failed;
    };

    it.each<[string, string, string, Answer]>([
      ["the news was stored", "Notification", "create", { hasConflict: true }],
      ["the notification was written", "PullRequestWatch", "upsert", { hasConflict: true }],
      ["the marks were written", "Comment", "create", { hasConflict: true }],
      ["the merge was stored", "Notification", "create", { status: "merged" }],
      ["the close was stored", "Notification", "create", { status: "closed" }],
      ["the merge was stored, with the marks", "Comment", "create", { status: "merged" }],
    ])("after %s gives exactly one message", async (_name, model, operation, answer) => {
      await seed(1);
      await tick();
      const hasFailed = failOnce(model, operation);
      await says(answer);
      state.db = db;
      expect(hasFailed()).toBe(true);
      await tick();
      await tick();
      expect(await notices()).toHaveLength(1);
      expect(await comments()).toHaveLength(1);
    });

    it("a merge that is stored while a pass looks which pull requests are new is told by the next pass", async () => {
      const uuid = await seed(1);
      await connections.noteWatchStart(w.companyUuid, "forge");
      let isStored = false;
      state.db = db.$extends({ query: { ideaBranch: { findMany: async ({ args, query }) => {
        const found = await query(args);
        if (!isStored) {
          isStored = true;
          await db.ideaBranch.update({ where: { uuid }, data: { hostStatus: "merged", hostReadAt: minutes(1) } });
        }
        return found;
      } } } });
      await refreshPullRequestWatch(ideaUuid);
      state.db = db;
      expect(isStored).toBe(true);
      await refreshPullRequestWatch(ideaUuid);
      expect(await messages()).toEqual([expect.stringContaining("- Merged")]);
    });

    it.skipIf(!concurrent)("two servers at once send one message", async () => {
      await seed(1);
      await tick();
      answers.set(1, { hasConflict: true });
      await db.ideaBranch.updateMany({ data: { hasConflict: true } });
      const results = await overlapCalls(
        db, APP, (client) => { state.db = client; }, () => refreshPullRequestWatch(ideaUuid), { after: isOperation("Notification", "create") }, () => refreshPullRequestWatch(ideaUuid),
      ).finally(() => { state.db = db; });
      expect(results.map(({ error }) => error)).toEqual([undefined, undefined]);
      await Promise.all(Array.from({ length: 4 }, () => refreshPullRequestWatch(ideaUuid)));
      expect(await notices()).toHaveLength(1);
      expect(await comments()).toHaveLength(1);
    });
  });

  describe("ready to merge", () => {
    beforeEach(connect);
    const READY = { approvedSha: A } as const;

    it("is in the person's list until the merge, with one notification", async () => {
      const uuid = await seed(1);
      await says({ status: "draft", approvedSha: A });
      expect(await pending()).toEqual([]);
      await says(READY);
      const [item, ...more] = await pending();
      expect(more).toEqual([]);
      const { readySince } = (await watch(uuid))!;
      expect(item).toMatchObject({
        key: `pull_request_ready:${uuid}`, category: "human_wait", version: A, waitingSince: readySince!.toISOString(), actions: ["open", "dismiss"],
        entity: { type: "task", uuid: taskUuid, title: "Export as CSV" }, actor: { type: "agent", name: "Scout" }, impact: { tasks: 1 },
        reason: "pending.reason.pullRequestApproved", reasonParams: { number: 1, repo: REPO, host: "Forge" }, pullRequest: { number: 1, repository: REPO, url: LINK(1) },
      });
      expect(await pending(w.outsider)).toEqual([]);
      const instance = await db.agentInstance.create({ data: { companyUuid: w.companyUuid, agentUuid: scout.actorUuid, host: "other-host", cwd: "/work" } });
      await db.task.update({ where: { uuid: taskUuid }, data: { assigneeType: "agent_instance", assigneeUuid: instance.uuid } });
      expect(await pending()).toMatchObject([{ actor: { type: "agent", uuid: scout.actorUuid, name: "Scout" } }]);
      for (let pass = 0; pass < 2; pass++) await tick();
      expect(await notices("pull_request_ready")).toMatchObject([
        { recipientUuid: w.person.actorUuid, entityType: "idea", entityUuid: ideaUuid, details: { pullRequest: { repository: REPO, number: 1 } } },
      ]);
      // The host often doesn't know for a moment.
      await says({ ...READY, canMerge: null });
      expect(await pending()).toHaveLength(1);
      bus.emitChange.mockClear();
      await says({ status: "merged" });
      expect(await pending()).toEqual([]);
      expect(bus.emitChange).toHaveBeenCalledWith(expect.objectContaining({ entityType: "idea", entityUuid: ideaUuid }));
      expect(await notices("pull_request_ready")).toHaveLength(1);
    });

    it("is ready in the same pass when the host knows at the second question that it can be merged", async () => {
      await seed(1);
      pause.delay.mockImplementationOnce(async () => void answers.set(1, READY));
      await says({ ...READY, canMerge: null });
      expect(await pending()).toHaveLength(1);
      expect(await notices("pull_request_ready")).toHaveLength(1);
    });

    it("isn't ready before the host says that it can be merged", async () => {
      await seed(1);
      await says({ ...READY, canMerge: null });
      expect(await pending()).toEqual([]);
      expect(await notices("pull_request_ready")).toEqual([]);
      await says(READY);
      expect(await pending()).toHaveLength(1);
      expect(await notices("pull_request_ready")).toHaveLength(1);
    });

    it.each<[string, Answer]>([
      ["an approval for an older commit", { headSha: B, approvedSha: A }],
      ["another reviewer who requests changes", { approvedSha: A, changesRequested: true }],
      ["a draft", { approvedSha: A, status: "draft" }],
      ["a host that doesn't allow the merge", { approvedSha: A, canMerge: false }],
      ["no approval", {}],
    ])("isn't ready with %s", async (_name, answer) => {
      await seed(1);
      await says(READY);
      expect(await pending()).toHaveLength(1);
      await says(answer);
      expect(await pending()).toEqual([]);
      const [{ pullRequest }] = await withWatch(await listTaskBranches(w.companyUuid, taskUuid));
      expect(pullRequest?.readiness?.ready).toBe(false);
      expect(pullRequest?.readiness?.missing).not.toEqual([]);
    });

    it('"Not now" hides it until a newer commit is ready, and can be taken back', async () => {
      const uuid = await seed(1);
      await says(READY);
      const key = `pull_request_ready:${uuid}`;
      expect(await hidePullRequest(w.outsider, key, A)).toEqual({ ok: false, reason: "stale" });
      expect(await hidePullRequest(w.person, key, B)).toEqual({ ok: false, reason: "stale" });
      expect(await hidePullRequest(w.person, key, A)).toEqual({ ok: true });
      await tick();
      expect(await pending()).toEqual([]);
      expect(await showPullRequestAgain(w.person, key, A)).toEqual({ ok: true });
      expect(await pending()).toHaveLength(1);
      await hidePullRequest(w.person, key, A);
      await says({ headSha: B, approvedSha: A });
      expect(await pending()).toEqual([]);
      await says({ headSha: B, approvedSha: B });
      expect(await pending()).toMatchObject([{ version: B }]);
      expect(await showPullRequestAgain(w.person, key, A)).toEqual({ ok: false, reason: "stale" });
      expect(await notices("pull_request_ready")).toHaveLength(2);
    });

    it('"Not now" counts only for the person who chose it', async () => {
      const uuid = await seed(1);
      await says(READY);
      const key = `pull_request_ready:${uuid}`;
      expect(await hidePullRequest(w.person, key, A)).toEqual({ ok: true });
      const next = w.outsider;
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: next.actorUuid, role: "editor" } });
      await editIdea({ assigneeType: "user", assigneeUuid: next.actorUuid });
      await tick();
      expect(await pending()).toEqual([]);
      expect(await pending(next)).toMatchObject([{ key }]);
      expect(await showPullRequestAgain(next, key, A)).toEqual({ ok: false, reason: "stale" });
      expect(await hidePullRequest(next, key, A)).toEqual({ ok: true });
      expect(await pending(next)).toEqual([]);
    });

    it("with the messages turned off, it is only in the list, and turning them on later brings nothing back", async () => {
      const preference = { companyUuid: w.companyUuid, ownerType: "user", ownerUuid: w.person.actorUuid };
      await db.notificationPreference.create({ data: { ...preference, pullRequests: false } });
      await seed(1);
      await says(READY);
      expect(await pending()).toHaveLength(1);
      await db.notificationPreference.updateMany({ where: preference, data: { pullRequests: true } });
      await tick();
      expect(await notices("pull_request_ready")).toEqual([]);
    });

    it("a shared one follows the final review, is told once, and is in the list", async () => {
      await editIdea({ useFeatureBranch: true, featureBranchName: "idea/exports" });
      await editTask({ status: "done", completedAt: minutes(-60) });
      const uuid = await seed(1, { over: { branch: "idea/exports" } });
      const answer = { ...READY, headBranch: "idea/exports" };
      await says(answer);
      expect(await pending()).toEqual([]);
      const [{ pullRequest }] = await withWatch(await listTaskBranches(w.companyUuid, taskUuid));
      expect(pullRequest?.readiness).toEqual({ ready: false, missing: ["final_review"] });
      await db.pullRequestReviewState.update({ where: { branchUuid: uuid }, data: { reviewedSha: A, reviewedAt: new Date() } }).catch(() =>
        db.pullRequestReviewState.create({ data: { branchUuid: uuid, reviewedSha: A, reviewedAt: new Date() } }));
      await tick();
      await tick();
      expect(await pending()).toMatchObject([{ key: `pull_request_ready:${uuid}` }]);
      expect(await notices("pull_request_ready")).toMatchObject([{ details: { pullRequest: { repository: REPO, number: 1, url: LINK(1) } } }]);
      expect(await watch(uuid)).toMatchObject({ readySha: A, readyToldSha: A });
      await says({ ...answer, status: "merged" });
      expect(await pending()).toEqual([]);
    });
  });

  describe("connecting a Git host for the first time", () => {
    /** Recorded two hours ago, before the connection. */
    const old = { at: -120 };

    it.each([["at once", true], ["after it said that it doesn't know", null]] as const)("tells nothing about earlier pull requests, and lists those that are ready %s", async (_name, canMerge) => {
      const uuids = [await seed(1, old), await seed(2, old), await seed(3, old), await seed(4, old)];
      await tick();
      expect(await notices()).toEqual([]);
      answers.set(1, { approvedSha: A, canMerge });
      answers.set(2, { headSha: B, hasConflict: canMerge === null ? null : true, changesRequested: true, reviews: [review("changes_requested")] });
      answers.set(3, { status: "closed" });
      answers.set(4, { status: "merged" });
      failedChecks.set(B, ["build"]);
      await connect();
      await tick();
      answers.set(1, { approvedSha: A });
      answers.set(2, { ...answers.get(2), hasConflict: true });
      for (let pass = 0; pass < 2; pass++) await tick();
      expect(await notices()).toEqual([]);
      expect((await pending()).map(({ key }) => key)).toEqual([`pull_request_ready:${uuids[0]}`]);
      // What happens from now on is told.
      await says({ headSha: B, changesRequested: true, hasConflict: true, reviews: [review("changes_requested")] }, 2);
      expect(await notices()).toMatchObject([{ recipientUuid: scout.actorUuid }]);
    });

    it.each<[string, Answer, Answer]>([
      ["a request for changes was withdrawn", { changesRequested: true }, { changesRequested: true }],
      ["the host didn't know and then refused the merge", { canMerge: null }, { canMerge: false }],
      ["it left draft", { status: "draft", canMerge: null }, { status: "draft", canMerge: false }],
    ])("tells once that an earlier approved one can be merged after %s", async (_name, first, second) => {
      const uuid = await seed(1, old);
      await connect();
      await says({ approvedSha: A, ...first });
      await says({ approvedSha: A, ...second });
      expect(await notices("pull_request_ready")).toEqual([]);
      // Then it is refused and allowed again: the same commit is not told twice.
      for (const canMerge of [true, false, false, true]) await says({ approvedSha: A, canMerge });
      expect(await notices("pull_request_ready")).toHaveLength(1);
      expect(await watch(uuid)).toMatchObject({ readySha: A, readyToldSha: A });
    });

    it("an earlier one that was ready stays quiet, also after the host refused the merge for a while", async () => {
      await seed(1, old);
      await connect();
      for (const canMerge of [null, true, false, false, true]) await says({ approvedSha: A, canMerge });
      expect(await notices("pull_request_ready")).toEqual([]);
      expect(await pending()).toHaveLength(1);
    });

    it.skipIf(!concurrent)("its record can be corrected while the watch of an earlier closed one starts", async () => {
      const uuid = await seed(1, old);
      await db.gitHostWatchStart.create({ data: { companyUuid: w.companyUuid, hostId: "forge", watchedSince: minutes(-10) } });
      await db.ideaBranch.updateMany({ data: { hostStatus: "closed", hostReadAt: new Date() } });
      const results = await overlapCalls(
        db, APP, (client) => { state.db = client; }, () => startWatches(ideaUuid), { after: isOperation("PullRequestWatch", "upsert") },
        () => updateBranchRecord(w.person, ideaUuid, uuid, { pullRequestUrl: LINK(2), status: "open" }),
      ).finally(() => { state.db = db; });
      expect(results.map(({ error }) => error)).toEqual([undefined, undefined]);
      expect(await db.ideaBranch.findUniqueOrThrow({ where: { uuid } })).toMatchObject({ prNumber: 2 });
    });

    it("an approved draft is quiet too when the commit of its approval can't be read at first, and a first approval later is told", async () => {
      await seed(1, old);
      await seed(2, old);
      const draft = { status: "draft", canMerge: false } as const;
      // Approved by one of two people who have to: that doesn't count yet.
      answers.set(2, { ...draft, reviews: [review("approved", { hasComments: false })] });
      await connect();
      await says({ ...draft, approvedSha: undefined });
      await says({ ...draft, approvedSha: A });
      expect(await notices()).toEqual([]);
      await says({ ...draft, approvedSha: A }, 2);
      expect(await messages()).toEqual([expect.stringContaining(`PR [${REPO}#2](${LINK(2)}) changed:\n- Approved at ${A.slice(0, 7)}`)]);
    });

    it("a host that can't be reached at first changes nothing", async () => {
      await seed(1, old);
      await connect();
      await says({ error: "timeout" });
      await says({ changesRequested: true, approvedSha: A, reviews: [review("changes_requested")] });
      await tick();
      expect(await notices()).toEqual([]);
    });

    it("a shared one from before is quiet too, but its final review is still asked for", async () => {
      await editIdea({ useFeatureBranch: true, featureBranchName: "idea/exports" });
      await editTask({ status: "done", completedAt: minutes(-60) });
      const uuid = await seed(1, { ...old, over: { branch: "idea/exports" } });
      await db.pullRequestReviewState.create({ data: { branchUuid: uuid, reviewedSha: A, reviewedAt: minutes(-90) } });
      await connect();
      const answer = { headBranch: "idea/exports", additions: 20_000 };
      await says({ ...answer, canMerge: null });
      await says(answer);
      expect(await notices()).toEqual([]);
      expect(await pending()).toHaveLength(1);
    });

    describe("a shared one", () => {
      const shared = { headBranch: "idea/exports" };
      let uuid: string;
      const readyNotices = () => notices("pull_request_ready");
      const reviewed = (reviewedSha: string, reviewedAt: Date, over: object = {}) => db.pullRequestReviewState.upsert({
        where: { branchUuid: uuid }, create: { branchUuid: uuid, reviewedSha, reviewedAt, ...over }, update: { reviewedSha, reviewedAt, ...over },
      });
      const merges = async (...allowed: (boolean | null)[]) => { for (const canMerge of allowed) await says({ ...shared, ...answers.get(1), canMerge }); };
      beforeEach(async () => {
        await editIdea({ useFeatureBranch: true, featureBranchName: "idea/exports" });
        await editTask({ status: "done", completedAt: minutes(-60) });
        uuid = await seed(1, { ...old, over: { branch: "idea/exports" } });
        await reviewed(A, minutes(-90));
      });

      it("is told once when the host didn't know and then refused the merge", async () => {
        await connect();
        await merges(null, false);
        expect(await readyNotices()).toEqual([]);
        await merges(true, false, false, true);
        expect(await readyNotices()).toHaveLength(1);
      });

      it("is told too when the merge was refused while a task was open again", async () => {
        await connect();
        await merges(null);
        await editTask({ status: "in_progress" });
        await merges(false);
        await editTask({ status: "done" });
        await merges(true);
        expect(await readyNotices()).toHaveLength(1);
      });

      it("stays quiet when it was ready, also after the host refused the merge for a while", async () => {
        await connect();
        await merges(null, true, false, false, true);
        expect(await readyNotices()).toEqual([]);
        expect(await pending()).toHaveLength(1);
      });

      it("isn't told again when it was told before this version kept a watch", async () => {
        await reviewed(A, minutes(-90), { readyToldAt: minutes(-80) });
        await connect();
        await merges(null, false, true);
        expect(await readyNotices()).toEqual([]);
      });

      it("is told for a newer commit than the one that was told without a connection", async () => {
        const report = (sha: string, canMerge: boolean | null) =>
          db.ideaBranch.update({ where: { uuid }, data: { reportedStatus: "open", reportedHeadSha: sha, reportedCanMerge: canMerge, reportedAt: minutes(-70) } });
        await report(A, true);
        await refreshReviewState(ideaUuid);
        expect(await readyNotices()).toHaveLength(1);
        await report(B, null);
        await reviewed(B, new Date());
        answers.set(1, { ...shared, headSha: B });
        await connect();
        await merges(null, false, true);
        expect(await readyNotices()).toHaveLength(2);
      });
    });

    it.each<[string, (uuid: string) => Promise<unknown>]>([
      ["when it is recorded", () => recordBranch(scout, { taskUuid }, { repository: `https://forge.test/${REPO}`, branch: "work-1", pullRequestUrl: LINK(1), status: "open" })],
      ["when the record is corrected", (uuid) => updateBranchRecord(w.person, ideaUuid, uuid, { pullRequestUrl: LINK(1), status: "open" })],
    ])("the pull request that an earlier branch gets later is not an earlier one (%s)", async (_name, add) => {
      const uuid = await seed(1, { ...old, over: { prNumber: null, prUrl: null } });
      await connect();
      answers.set(1, { hasConflict: true });
      failedChecks.set(A, ["build"]);
      await add(uuid);
      await tick();
      // The read that the record starts can tell the conflict before the checks are read.
      await vi.waitFor(async () => {
        const text = (await messages()).join("\n");
        expect([text.split("- Conflict").length, text.split("- 1 check failed").length]).toEqual([2, 2]);
      });
    });

    it("an earlier one that was closed, opened again and closed again is told", async () => {
      await seed(1, { ...old, taskUuids: [] });
      await connect();
      await says({ status: "closed" });
      await says({ status: "open" });
      expect(await notices()).toEqual([]);
      await says({ status: "closed" });
      expect(await messages()).toEqual([expect.stringContaining("- Closed without a merge")]);
    });

    it("connecting again keeps the first start", async () => {
      await connect();
      await tick();
      const [start] = await db.gitHostWatchStart.findMany();
      await connections.deleteGitHostConnection(admin(), "forge");
      await seed(1);
      await connect();
      await says({ hasConflict: true });
      expect(await db.gitHostWatchStart.findMany()).toEqual([start]);
      expect(await notices()).toHaveLength(1);
    });
  });

  describe("what the pages get", () => {
    const shownOnBoth = async () => {
      const { body } = await callRoute(getTaskBranches, { uuid: taskUuid }, undefined, "GET");
      const onTask = body.data.repositories[0].branches[0];
      const onIdea = (await listIdeaBranches(w.companyUuid, ideaUuid))[0].branches[0];
      expect(shownPullRequest(onTask)).toEqual(shownPullRequest(onIdea));
      return { onTask, onIdea, ...shownPullRequest(onIdea) };
    };

    it("the idea and the task show the same label and lines, and only the task says who is woken", async () => {
      await connect();
      await seed(1);
      failedChecks.set(A, ["build"]);
      await says({ changesRequested: true, hasConflict: true, reviews: [review("changes_requested")] });
      const { label, lines, onTask, onIdea } = await shownOnBoth();
      expect([label, lines.map(({ kind }) => kind)]).toEqual(["changes_requested", ["checks_failed", "conflict"]]);
      expect(onTask.pullRequest.watch).toEqual({ active: true, wakes: ["Scout"] });
      expect(onIdea.pullRequest).not.toHaveProperty("watch");
    });

    it("what was ready stays ready while the host doesn't know whether it allows the merge", async () => {
      await connect();
      await seed(1);
      await says({ status: "approved", approvedSha: A, canMerge: true });
      expect(await shownOnBoth()).toMatchObject({ label: "ready", onIdea: { pullRequest: { readySha: A } } });
      await says({ status: "approved", approvedSha: A, canMerge: null });
      expect((await shownOnBoth()).label).toBe("ready");
      await says({ status: "approved", approvedSha: A, canMerge: false });
      expect(await shownOnBoth()).toMatchObject({ label: "approved", lines: [{ kind: "waiting_for_host" }] });
    });

    it("says why the checks can't be read, and who asked for changes before five newer reviews", async () => {
      const older = review("changes_requested", { author: "first-reader" });
      const newer = Array.from({ length: 7 }, () => review("commented")).reverse();
      const reviews = [...newer, older].map(({ submittedAt, ...rest }) => ({ ...rest, submittedAt: submittedAt.toISOString() }));
      await seed(1, { over: { hostStatus: "draft", hostReadAt: new Date(), headSha: A, changesRequested: true, reviews, checksError: "no_permission" } });
      await connect();
      const [{ branches: [{ pullRequest }] }] = await listIdeaBranches(w.companyUuid, ideaUuid);
      expect(pullRequest!.reviews.map(({ url }) => url)).toEqual([...newer.slice(0, 5), older].map(({ url }) => url));
      expect(pullRequest!.checksError).toBe("no_permission");
      const { label, lines } = await shownOnBoth();
      expect([label, lines]).toEqual(["draft", [{ kind: "changes_requested", by: "first-reader", url: older.url }, { kind: "checks_unreadable" }]]);
    });
  });

  describe("what recording a pull request answers", () => {
    const record = async (number: number | null, wait = true) => {
      const input = { repository: `https://forge.test/${REPO}`, branch: `work-${number}`, ...(number !== null && { pullRequestUrl: LINK(number), status: "open" }) };
      const [answer] = await withWatch([await recordBranch(scout, { taskUuid }, input, { waitForFirstRead: wait })]);
      return answer.pullRequest?.watch;
    };

    it("is watched after the first read, which it waits for, and the agent hears what is new about it", async () => {
      await connect();
      answers.set(1, { hasConflict: true });
      expect(await record(1)).toEqual({ active: true, wakes: ["Scout"] });
      await vi.waitFor(async () => expect(await notices()).toHaveLength(1));
      const [{ pullRequest }] = await listTaskBranches(w.companyUuid, taskUuid);
      expect(pullRequest).toMatchObject({ headSha: A, hasConflict: true, changesRequested: false, reviews: [], checks: null });
    });

    it.each<[string, Answer]>([["no_access", { error: "no_access" }], ["token_refused", { error: "auth" }]])("says %s", async (reason, answer) => {
      await connect();
      answers.set(1, answer);
      const watched = await record(1);
      expect(watched).toEqual({ active: false, reason, wakes: ["Scout"] });
      expect(watchNote(watched!)).toMatch(/doesn't watch .* Check the pull request yourself\.$/);
    });

    it("the tools give the facts, what is missing for the merge and the watch, and say what to do next", async () => {
      await connect();
      answers.set(1, { hasConflict: true, canMerge: false, reviews: Array.from({ length: 7 }, () => review("commented")) });
      const tools = mcpTools((server) => { registerDeveloperTools(server, scout); registerPublicTools(server, scout); });
      const call = async (name: string, input: object) => JSON.parse((await tools.call(name, { ...input })).text);
      const input = { taskUuid, repository: `https://forge.test/${REPO}`, branch: "work-1" };
      expect(await call("chorus_record_branch", input)).toMatchObject({
        pullRequest: null, watch: { active: false, reason: "no_pull_request", wakes: [] }, next: "Chorus watches a pull request once it is recorded. Record it with its link when you open it.",
      });
      const readiness = { ready: false, missing: ["approval", "merge_not_allowed"] };
      const recorded = await call("chorus_record_branch", { ...input, pullRequestUrl: LINK(1), status: "open" });
      expect(recorded).toMatchObject({
        pullRequest: { readiness, hasConflict: true }, watch: { active: true, wakes: ["Scout"] },
        next: "Chorus watches this pull request and wakes Scout when it needs work. End your turn instead of waiting for it.",
      });
      expect(recorded.pullRequest.watch).toBeUndefined();
      expect(recorded.pullRequest.reviews).toHaveLength(5);
      const task = await call("chorus_get_task", { taskUuid });
      const idea = await call("chorus_get_idea", { ideaUuid });
      for (const { pullRequest } of [task.branches[0], idea.repositories[0].branches[0]]) {
        expect(pullRequest).toMatchObject({ readiness, watch: { active: true, wakes: ["Scout"] }, hasConflict: true });
      }
    });

    it("says that there is no connection, or no pull request", async () => {
      expect(await record(1)).toEqual({ active: false, reason: "not_connected", wakes: ["Scout"] });
      expect(await record(null)).toBeUndefined();
    });

    // Step 5.2 of the develop skill tells the agent to ask for the merge then.
    it("a reported approval of a pull request that isn't watched puts nothing into Pending", async () => {
      const input = { repository: `https://forge.test/${REPO}`, branch: "work-1", pullRequestUrl: LINK(1), status: "approved", headSha: A, canMerge: true };
      const [answer] = await withWatch([await recordBranch(scout, { taskUuid }, input, { waitForFirstRead: true })]);
      expect(answer.pullRequest).toMatchObject({ readiness: { ready: false, missing: ["approval"] }, watch: { active: false, reason: "not_connected" } });
      await tick();
      expect(await pending()).toEqual([]);
      expect(await notices()).toEqual([]);
    });

    it("doesn't wait longer than ten seconds", async () => {
      await connect();
      const slow = Promise.withResolvers<void>();
      const asked = Promise.withResolvers<void>();
      beforeAnswer = () => { asked.resolve(); return slow.promise; };
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true, advanceTimeDelta: 200 });
      try {
        const answer = record(1);
        // The limit runs from before this moment.
        await asked.promise;
        await vi.advanceTimersByTimeAsync(10_000);
        const watched = await answer;
        expect(watched).toEqual({ active: false, reason: "not_read_yet", wakes: ["Scout"] });
        expect(watchNote(watched!)).toContain("Call this tool once more");
      } finally {
        vi.useRealTimers();
        slow.resolve();
      }
      await vi.waitFor(async () => expect(await db.ideaBranch.findFirst({ where: { prNumber: 1 } })).toMatchObject({ hostStatus: "open" }));
    });

    it("the page doesn't wait", async () => {
      await connect();
      const slow = Promise.withResolvers<void>();
      beforeAnswer = () => slow.promise;
      expect(await record(1, false)).toMatchObject({ active: false, reason: "not_read_yet" });
      slow.resolve();
      await vi.waitFor(async () => expect(await db.ideaBranch.findFirst({ where: { prNumber: 1 } })).toMatchObject({ hostStatus: "open" }));
    });
  });
});
