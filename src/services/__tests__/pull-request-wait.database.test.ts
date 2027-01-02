// A blocked task that waits for a pull request: setting the block, clearing it after the merge, and telling about a close.
// Runs the real services on PGlite, and on PostgreSQL when RESEARCH_DATABASE_URL is set.
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext, AuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
import type { GitHostErrorCode, GitHostProvider, PullRequestFacts, PullRequestRef } from "../git-hosts/provider";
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

import { PUT } from "@/app/api/tasks/[uuid]/block/route";
import { registerPublicTools } from "@/mcp/tools/public";
import { recordBranch, removeBranchRecord } from "@/services/idea-branches/record.service";
import { settleAwaited } from "@/services/pull-request-wait-settle.service";
import { removeUnused, storeAwaited } from "@/services/pull-request-wait.service";
import { clearMergedBlock, pollTaskBlocks, setTaskBlock } from "@/services/task-block.service";
import { getTask } from "@/services/task.service";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `pull-request-wait-${process.pid}`;
const backends = [
  { name: "PGlite", start: startDatabase, embedded: "1", concurrent: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "pull_request_wait", APP), embedded: "", concurrent: true }] : []),
];

const REPO = "Acme/Web";
const LINK = (number: number) => `https://forge.test/${REPO}/pull/${number}`;
const NAME = (number: number) => `${REPO}#${number}`;
const REASON = "Needs the new export format";
const [A, B] = ["a", "b"].map((digit) => digit.repeat(40));
const later = (seconds: number) => new Date(Date.now() + seconds * 1000);
const FACTS = {
  headSha: A, additions: 1, deletions: 2, changedFiles: 3, mergedAt: null, canMerge: true, hasConflict: false, changesRequested: false, approvedSha: null, reviews: [],
};
type Answer = Partial<PullRequestFacts> & { error?: GitHostErrorCode };

describe.each(backends)("waiting for a pull request on $name", { timeout: 30_000 }, ({ start, embedded, concurrent }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let scout: AgentAuthContext;
  let lead: AgentAuthContext;
  let taskUuid: string;
  let refresh: typeof import("../idea-branches/refresh");
  let connections: typeof import("../git-hosts/connection.service");
  let removeHost: () => void;

  const answers = new Map<number, Answer>();
  /** The pull requests of each request to the host. */
  let asked: string[][] = [];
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
      asked.push(refs.map(({ repo, number }) => `${repo.toLowerCase()}#${number}`));
      return refs.map(({ number }) => {
        const { error, ...facts } = answers.get(number) ?? {};
        if (error) return { ok: false as const, code: error, message: "No" };
        return { ok: true as const, status: "open" as const, headBranch: `work-${number}`, ...FACTS, ...facts };
      });
    },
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
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Export as CSV", status: "assigned", createdByUuid: w.person.actorUuid,
    assigneeType: "agent", assigneeUuid: scout.actorUuid, assignedAt: new Date(), ...over,
  } as never })).uuid;
  const connect = (world = w) =>
    connections.setGitHostConnection({ ...world.person, workspaceAdmin: true } as AuthContext, "forge", { token: "secret-token" }, new AbortController().signal);
  const tick = () => refresh.runPullRequestRefresh();
  const says = async (answer: Answer, number = 1) => {
    answers.set(number, answer);
    await tick();
  };
  const wait = (uuid = taskUuid, { number = 1, auth = lead, ...over }: { number?: number; auth?: AuthContext; reason?: string; pullRequest?: string; until?: string } = {}) => setTaskBlock(auth, uuid, { reason: REASON, pullRequest: LINK(number), ...over });
  const row = (uuid = taskUuid) => db.task.findUniqueOrThrow({ where: { uuid } });
  const block = async (uuid = taskUuid) => (await getTask(w.companyUuid, uuid, w.person))!.block;
  const notices = (uuid = taskUuid) => db.notification.findMany({ where: { entityUuid: uuid }, orderBy: { id: "asc" } });
  const activities = (uuid = taskUuid) => db.activity.findMany({ where: { targetUuid: uuid }, orderBy: { id: "asc" } });
  const comments = (uuid = taskUuid) => db.comment.findMany({ where: { targetUuid: uuid, authorType: "system" } });
  const awaited = () => db.awaitedPullRequest.findMany({ where: { companyUuid: w.companyUuid }, orderBy: { number: "asc" } });
  const tools = (auth = lead) => mcpTools((server) => registerPublicTools(server, auth));
  const record = async (number: number, status: string, ideaUuid?: string) =>
    recordBranch(scout, { ideaUuid: ideaUuid ?? await w.newIdea({ title: "Formats" }) }, { repository: `https://forge.test/${REPO}`, branch: `work-${number}`, pullRequestUrl: LINK(number), status });
  async function online(agent: AgentAuthContext) {
    const place = { companyUuid: w.companyUuid, agentUuid: agent.actorUuid, host: "host", cwd: "/work" };
    const { uuid: agentInstanceUuid } = await db.agentInstance.create({ data: place });
    await db.daemonConnection.create({ data: { ...place, agentInstanceUuid, clientType: "claude_code", status: "online" } });
  }

  beforeEach(async () => {
    // A tick looks at every company, so nothing of the test before may be left.
    await db.task.deleteMany();
    await db.awaitedPullRequest.deleteMany();
    await db.ideaBranch.deleteMany();
    await db.gitHostConnection.deleteMany();
    w = await createWorld(db);
    scout = await w.newAgent("Scout", ["developer_agent"]);
    lead = await w.newAgent("Lead", ["developer_agent"]);
    taskUuid = await newTask();
    answers.clear();
    asked = [];
    state.auth = w.person;
    vi.clearAllMocks();
  });
  afterEach(() => {
    state.db = db;
    vi.restoreAllMocks();
  });

  describe("setting the block", () => {
    it("takes a link with a reason, a recipient and an end time, by the tool and by the API", async () => {
      await connect();
      const until = later(600).toISOString();
      const input = { reason: REASON, pullRequest: LINK(1), waitingOn: { type: "user", uuid: w.person.actorUuid }, until };
      const expected = { reason: REASON, until, waitingOn: { uuid: w.person.actorUuid }, pullRequest: { url: LINK(1), name: NAME(1), host: "Forge", status: "open", problem: null } };
      const byTool = await tools().call("chorus_set_task_block", { taskUuid, block: input });
      expect(byTool.isError).toBe(false);
      expect(JSON.parse(byTool.text)).toMatchObject(expected);
      expect(JSON.parse((await tools().call("chorus_get_task", { taskUuid })).text).block).toMatchObject(expected);
      const [notice, ...more] = await notices();
      expect(more).toHaveLength(0);
      expect(notice).toMatchObject({
        action: "task_waits_for_you",
        details: { pullRequest: { repository: "Acme/Web", number: 1, url: LINK(1) } },
      });
      expect(JSON.parse(notice.message)).toMatchObject({ reason: REASON, until });

      const other = await newTask();
      expect(await callRoute(PUT, { uuid: other }, input, "PUT")).toMatchObject({ status: 200, body: { data: expected } });
      expect((await activities(other)).map(({ action, value }) => [action, value])).toEqual([["blocked", expect.objectContaining({ pullRequest: NAME(1) })]]);
      // One row for both tasks, also when the link is written differently.
      await wait(await newTask(), { pullRequest: `https://forge.test/acme/web/pull/1` });
      expect(await awaited()).toHaveLength(1);
    });

    it("keeps the pull request without asking again when only the rest changes, and drops it when it is left out", async () => {
      await connect();
      await wait();
      asked = [];
      await wait(taskUuid, { reason: "Revised" });
      expect(asked).toEqual([]);
      expect(await block()).toMatchObject({ reason: "Revised", pullRequest: { name: NAME(1) } });
      await wait(taskUuid, { reason: "Revised" });
      expect((await activities()).map(({ action }) => action)).toEqual(["blocked", "block_changed"]);
      await setTaskBlock(lead, taskUuid, { reason: "Revised" });
      expect((await block())?.pullRequest).toBeNull();
      expect((await activities()).map(({ action }) => action)).toEqual(["blocked", "block_changed", "block_changed"]);
      await tick();
      expect(await awaited()).toEqual([]);
    });

    it.each<[string, string, number, Answer | null]>([
      ["a link that is no pull request", "not_a_pull_request", 400, null],
      ["an already merged one", "already_merged", 409, { status: "merged" }],
      ["one that the token can't read", "no_access", 400, { error: "no_access" }],
      ["one behind a refused token", "not_watched", 400, { error: "auth" }],
    ])("refuses %s with the reason", async (_name, reason, status, answer) => {
      await connect();
      answers.set(1, answer ?? {});
      const input = { reason: REASON, pullRequest: answer ? LINK(1) : `https://forge.test/${REPO}/issues/1` };
      expect(await callRoute(PUT, { uuid: taskUuid }, input, "PUT")).toMatchObject({ status, body: { error: { details: { reason } } } });
      const byTool = await tools().call("chorus_set_task_block", { taskUuid, block: input });
      expect(byTool.isError).toBe(true);
      expect(byTool.text).toMatch(/pull request/);
      // The form names the host in its text.
      await expect(setTaskBlock(lead, taskUuid, input)).rejects.toMatchObject({ reason, host: answer ? "Forge" : undefined });
      expect(await block()).toBeNull();
      expect(await awaited()).toEqual([]);
      expect(await activities()).toEqual([]);
    });

    it("without a connection, it needs a record whose status an agent reports", async () => {
      await expect(wait()).rejects.toMatchObject({ reason: "not_watched" });
      const ideaUuid = await w.newIdea({ title: "Formats" });
      await record(1, "open", ideaUuid);
      expect(await wait()).toMatchObject({ pullRequest: { status: "open", problem: "not_connected", waitsForReport: true } });
      await record(1, "merged", ideaUuid);
      await vi.waitFor(async () => expect((await row()).blockedAt).toBeNull());
      await expect(wait()).rejects.toMatchObject({ reason: "already_merged" });
      expect(asked).toEqual([]);
    });

    it("a host that fails for a moment doesn't stop it, and the next pass reads the pull request", async () => {
      await connect();
      answers.set(1, { error: "timeout" });
      expect(await wait()).toMatchObject({ pullRequest: { status: null, problem: "timeout" } });
      await says({ status: "draft" });
      expect(await block()).toMatchObject({ pullRequest: { status: "draft", problem: null } });
    });

    it("an older report of a merge doesn't count when the host now says that it is open", async () => {
      await connect();
      answers.set(1, { error: "no_access" });
      const { uuid } = await record(1, "merged");
      await vi.waitFor(async () => expect(await db.ideaBranch.findUnique({ where: { uuid } })).toMatchObject({ hostError: "no_access" }));
      await expect(wait()).rejects.toMatchObject({ reason: "already_merged" });
      answers.set(1, {});
      expect(await wait()).toMatchObject({ pullRequest: { status: "open", problem: null } });
    });

    it.each([
      ["merged", "the token loses access"], ["merged", "the connection is removed"], ["closed", "the token loses access"], ["closed", "the connection is removed"],
    ])("an older report \"%s\" doesn't count after the host's answer on the record, also when %s", async (reported, event) => {
      await connect();
      answers.set(1, { error: "no_access" });
      const { uuid } = await record(1, reported);
      const stored = (expected: object) => vi.waitFor(async () => expect(await db.ideaBranch.findUnique({ where: { uuid } })).toMatchObject(expected));
      await stored({ hostError: "no_access" });
      await says({ changesRequested: true });
      await stored({ hostStatus: "open", hostError: null });
      if (event === "the token loses access") await says({ error: "no_access" });
      else await db.gitHostConnection.deleteMany();
      vi.clearAllMocks();
      expect(await wait()).toMatchObject({ pullRequest: { status: "changes_requested", waitsForReport: true } });
      await settleAwaited({});
      expect(await notices()).toEqual([]);
      expect(await block()).not.toBeNull();
      // A report after that answer counts.
      await record(1, "merged", (await db.ideaBranch.findUniqueOrThrow({ where: { uuid }, include: { repository: true } })).repository.ideaUuid);
      await vi.waitFor(async () => expect((await row()).blockedAt).toBeNull());
    });

    it.each<[string, Answer]>([
      ["draft", { status: "draft", changesRequested: true }],
      ["open", {}],
      // Only an older commit is approved.
      ["open", { status: "approved", approvedSha: B }],
      ["changes_requested", { changesRequested: true, approvedSha: A }],
      ["approved", { status: "approved", approvedSha: A }],
      ["closed", { status: "closed" }],
    ])("says that the pull request is %s", async (status, answer) => {
      await connect();
      answers.set(1, answer);
      expect((await wait()).pullRequest?.status).toBe(status);
    });

    it("an agent that can't start the task is told which pull request it waits for", async () => {
      await connect();
      await wait();
      const refused = await tools(scout).call("chorus_update_task", { taskUuid, status: "in_progress" });
      expect(refused).toMatchObject({ isError: true, text: expect.stringContaining(`Pull request: ${LINK(1)} (open)`) });
    });
  });

  describe("after the merge", () => {
    it("clears the block of every waiting task once, wakes its agent and notes why", async () => {
      await connect();
      await online(scout);
      const second = await newTask({ title: "Import" });
      await wait();
      await wait(second, { until: later(600).toISOString() });
      await tick();
      expect(await block()).not.toBeNull();
      await says({ status: "merged" });
      await tick();
      for (const [uuid, title] of [[taskUuid, "Export as CSV"], [second, "Import"]]) {
        expect(await row(uuid)).toMatchObject({ blockedAt: null, blockedUntil: null, blockedPullRequestUuid: null });
        const [notice, ...more] = await notices(uuid);
        expect(more).toEqual([]);
        expect(notice).toMatchObject({ recipientUuid: scout.actorUuid, action: "mentioned", actorType: "system" });
        expect(notice.message).toBe(`"${title}" was unblocked because ${NAME(1)} was merged.\nPrevious reason: ${REASON}\nYou can work on it now.`);
        const wakes = await db.daemonSessionTurn.findMany({
          where: { wakeContext: { path: ["notification", "entityUuid"], equals: uuid } },
        });
        expect(wakes).toMatchObject([{ wakeContext: { notification: { action: "mentioned", actorName: "Chorus", message: notice.message } } }]);
        expect((await activities(uuid)).slice(1)).toMatchObject([
          { action: "unblocked", actorType: "system", value: { reason: "pull_request_merged", pullRequest: NAME(1), previousReason: REASON } },
        ]);
      }
      expect(await awaited()).toEqual([]);
    });

    it("a stop after the merge was stored loses nothing: the next pass clears the block", async () => {
      await connect();
      await wait();
      state.db = db.$extends({ query: { task: { update() { throw new Error("The server stopped"); } } } });
      await says({ status: "merged" });
      state.db = db;
      expect(await awaited()).toMatchObject([{ hostStatus: "merged" }]);
      expect(await block()).not.toBeNull();
      // Not read again: a merge is final.
      asked = [];
      await tick();
      expect(asked).toEqual([]);
      expect(await block()).toBeNull();
      expect(await notices()).toHaveLength(1);
    });

    it("leaves a block that names another pull request by now", async () => {
      await connect();
      await wait();
      const [first] = await awaited();
      await wait(taskUuid, { number: 2 });
      expect(await clearMergedBlock(w.companyUuid, taskUuid, first)).toEqual({ cleared: false });
      expect(await block()).toMatchObject({ pullRequest: { name: NAME(2) } });
    });

    it("a pull request that can't be read any more keeps the block and says why, and a later merge still clears it", async () => {
      await connect();
      await wait();
      await says({ error: "no_access" });
      expect(await block()).toMatchObject({ pullRequest: { status: "open", problem: "no_access" } });
      await says({ status: "merged" });
      expect(await block()).toBeNull();
    });

    it("the end time clears the block too, and the merge then says nothing more", async () => {
      await connect();
      await wait(taskUuid, { until: later(60).toISOString() });
      await pollTaskBlocks(later(120));
      expect(await row()).toMatchObject({ blockedAt: null, blockedPullRequestUuid: null });
      await says({ status: "merged" });
      expect(await notices()).toHaveLength(1);
    });
  });

  describe("after a close without a merge", () => {
    const CLOSED = `PR ${NAME(1)} was closed without a merge, and this task still waits for it: ${LINK(1)}`;

    it("is kept for an agent whose daemon is away, and names no pull request that could end it: the closed one is the news", async () => {
      await online(scout);
      await db.daemonConnection.updateMany({ where: { agentUuid: scout.actorUuid }, data: { status: "offline" } });
      await connect();
      await wait();
      await says({ status: "closed" });
      await tick();
      expect((await notices()).filter(({ recipientUuid }) => recipientUuid === scout.actorUuid)).toHaveLength(1);
      expect(await db.missedWake.findMany({ where: { companyUuid: w.companyUuid, agentUuid: scout.actorUuid } })).toMatchObject([
        { itemType: "task", itemUuid: taskUuid, state: "waiting", openPullRequests: [] },
      ]);
    });

    it("keeps the block and tells the task's agent and whoever set the block once, also for a task that starts to wait later", async () => {
      await connect();
      await wait();
      await says({ status: "closed" });
      await tick();
      expect(await block()).toMatchObject({ reason: REASON, pullRequest: { status: "closed" } });
      const told = await notices();
      expect(told.map(({ recipientUuid }) => recipientUuid).sort()).toEqual([scout.actorUuid, lead.actorUuid].sort());
      for (const notice of told) {
        expect(notice).toMatchObject({ action: "mentioned", actorType: "system", details: { pullRequest: { repository: REPO, number: 1, url: LINK(1) }, news: ["closed"] } });
        expect(notice.message.split("\n")[0]).toBe(CLOSED);
      }
      expect(await comments()).toHaveLength(1);

      const second = await newTask();
      // Set by its own agent, so there is one recipient.
      await wait(second, { auth: scout });
      await tick();
      await tick();
      expect(await notices(second)).toMatchObject([{ recipientUuid: scout.actorUuid }]);
      expect(await notices()).toHaveLength(2);
    });

    it("tells a second close after it was opened again, and a merge then clears the block", async () => {
      await connect();
      await wait(taskUuid, { auth: scout });
      await says({ status: "closed" });
      await says({ error: "timeout" });
      expect((await row()).blockedPullRequestToldAt).not.toBeNull();
      await says({});
      expect((await row()).blockedPullRequestToldAt).toBeNull();
      await says({ status: "closed" });
      expect((await notices()).map(({ message }) => message.split("\n")[0])).toEqual([CLOSED, CLOSED]);
      await says({ status: "merged" });
      expect(await row()).toMatchObject({ blockedAt: null, blockedPullRequestToldAt: null });
    });

    it.each<[string, Answer]>([["an answer", {}], ["a failure", { error: "timeout" }]])(
      "%s of a slow first read for another task doesn't replace a later read, so the close is told once", async (_name, answer) => {
        await connect();
        await wait(taskUuid, { auth: scout });
        const second = await newTask();
        answers.set(1, answer);
        const late = await forge.readPullRequests({} as never, [{ repo: REPO, number: 1 }]);
        let finish = () => {};
        const host = vi.spyOn(forge, "readPullRequests").mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(late); }));
        const waiting = wait(second, { auth: scout });
        await vi.waitFor(() => expect(host).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 5));
        await says({ status: "closed" });
        finish();
        expect(await waiting).toMatchObject({ pullRequest: { status: "closed", problem: null } });
        await settleAwaited({});
        await tick();
        expect(await notices()).toHaveLength(1);
        expect(await notices(second)).toHaveLength(1);
      },
    );

    it("a reported close is not told again after its record was removed and made again", async () => {
      const ideaUuid = await w.newIdea({ title: "Formats" });
      await record(1, "open", ideaUuid);
      await wait(taskUuid, { auth: scout });
      const { uuid } = await record(1, "closed", ideaUuid);
      await vi.waitFor(async () => expect(await notices()).toHaveLength(1));
      await removeBranchRecord(scout, ideaUuid, uuid);
      await tick();
      expect(await block()).toMatchObject({ pullRequest: { status: null, problem: "not_connected" } });
      await record(1, "closed", ideaUuid);
      await tick();
      expect(await notices()).toHaveLength(1);
    });

    it("another closed pull request in the same block is told too", async () => {
      await connect();
      await wait(taskUuid, { auth: scout });
      await says({ status: "closed" });
      answers.set(2, { status: "closed" });
      await wait(taskUuid, { auth: scout, number: 2 });
      expect((await row()).blockedPullRequestToldAt).toBeNull();
      await tick();
      expect((await notices()).map(({ message }) => message.split(" was closed")[0])).toEqual([`PR ${NAME(1)}`, `PR ${NAME(2)}`]);
      expect((await awaited()).map(({ number }) => number)).toEqual([2]);
    });

    it("a person gets a notification, unless the messages are turned off, which counts as told", async () => {
      await connect();
      const mine = { assigneeType: "user", assigneeUuid: w.person.actorUuid };
      taskUuid = await newTask(mine);
      await wait(taskUuid, { auth: w.person });
      await says({ status: "closed" });
      expect(await notices()).toMatchObject([{ recipientUuid: w.person.actorUuid, action: "pull_request_needs_work" }]);
      expect(await comments()).toEqual([]);

      const preference = { ownerType: "user", ownerUuid: w.person.actorUuid };
      await db.notificationPreference.create({ data: { ...preference, companyUuid: w.companyUuid, pullRequests: false } });
      const quiet = await newTask(mine);
      await wait(quiet, { auth: w.person });
      await tick();
      await db.notificationPreference.updateMany({ where: preference, data: { pullRequests: true } });
      await tick();
      expect(await notices(quiet)).toEqual([]);
    });

    it("with nobody left to tell, a later pass tells the next agent", async () => {
      await connect();
      const helper = await w.newAgent("Helper", ["developer_agent"]);
      taskUuid = await newTask({ status: "open", assigneeType: null, assigneeUuid: null });
      await wait(taskUuid, { auth: helper });
      await db.agent.delete({ where: { uuid: helper.actorUuid } });
      await says({ status: "closed" });
      expect(await notices()).toEqual([]);
      await db.task.update({ where: { uuid: taskUuid }, data: { status: "assigned", assigneeType: "agent", assigneeUuid: scout.actorUuid } });
      await tick();
      expect(await notices()).toMatchObject([{ recipientUuid: scout.actorUuid }]);
    });

    it("a stop before the message loses nothing", async () => {
      await connect();
      await wait(taskUuid, { auth: scout });
      state.db = db.$extends({ query: { notification: { create() { throw new Error("The server stopped"); } } } });
      await says({ status: "closed" });
      state.db = db;
      expect((await row()).blockedPullRequestToldAt).toBeNull();
      await tick();
      expect(await notices()).toHaveLength(1);
    });
  });

  describe("the timer", () => {
    it("asks for each pull request once, also when several tasks wait for it and several ideas recorded it", async () => {
      await connect();
      const finished = await w.newIdea({ title: "Older formats" });
      const closed = await record(1, "open", finished);
      await record(1, "open");
      await record(2, "open");
      await wait();
      await wait(await newTask());
      await wait(await newTask(), { number: 3 });
      await vi.waitFor(async () => expect(await db.ideaBranch.count({ where: { hostReadAt: null } })).toBe(0));
      // A closed record with finished work isn't read for its own sake, but a set can wait for it later in the same pass.
      await db.idea.update({ where: { uuid: finished }, data: { status: "closed" } });
      await db.ideaBranch.update({ where: { uuid: closed.uuid }, data: { hostStatus: "closed" } });
      asked = [];
      await tick();
      expect(asked.map((refs) => [...refs].sort())).toEqual([["acme/web#1", "acme/web#2", "acme/web#3"]]);
      expect(await db.ideaBranch.findUnique({ where: { uuid: closed.uuid } })).toMatchObject({ hostStatus: "open" });
    });

    it("stores what a page reads, and clears the block at once", async () => {
      await connect();
      await wait();
      answers.set(1, { status: "merged" });
      const { uuid } = await record(1, "open");
      await vi.waitFor(async () => expect((await row()).blockedAt).toBeNull());
      expect(await db.ideaBranch.findUnique({ where: { uuid } })).toMatchObject({ hostStatus: "merged" });
    });

    it.skipIf(!concurrent)("an older answer never replaces a newer one that is stored at the same moment", async () => {
      await connect();
      await wait();
      const [{ uuid, companyUuid }] = await awaited();
      let client = db;
      const results = await overlapCalls(
        db, APP, (used) => { client = used as PrismaClient; },
        () => client.$transaction((tx) => tx.awaitedPullRequest.update({ where: { uuid }, data: { hostStatus: "merged", hostReadAt: later(60) } })),
        { after: isOperation("AwaitedPullRequest", "update") },
        () => storeAwaited(companyUuid, "forge", later(30), () => ({ ok: true, ...FACTS, headBranch: "work-1", status: "closed" })),
      );
      expect(results.map(({ error }) => error)).toEqual([undefined, undefined]);
      expect(await awaited()).toMatchObject([{ hostStatus: "merged" }]);
    });

    describe("when the host doesn't know the merge state at the first question", () => {
      const UNKNOWN = { hasConflict: null, canMerge: null };
      beforeEach(async () => {
        await connect();
        const { uuid } = await record(1, "open");
        await vi.waitFor(async () => expect((await db.ideaBranch.findUniqueOrThrow({ where: { uuid } })).hostReadAt).not.toBeNull());
        await wait(taskUuid, { auth: scout });
      });
      /** One pass in which the host gives `second` at the second question. */
      const saysThen = async (second: Answer) => {
        pause.delay.mockImplementationOnce(async () => void answers.set(1, second));
        await says(UNKNOWN);
        expect(pause.delay).toHaveBeenCalledOnce();
      };

      it("a merge that the second answer names clears the block in the same pass", async () => {
        await saysThen({ status: "merged" });
        expect((await row()).blockedAt).toBeNull();
        await tick();
        expect((await activities()).filter(({ action }) => action === "unblocked")).toHaveLength(1);
      });

      it("a close that the second answer names is told in the same pass, also when it is opened again before the next one", async () => {
        await saysThen({ status: "closed" });
        await says({});
        expect((await notices()).filter(({ message }) => message.includes("was closed without a merge"))).toHaveLength(1);
        expect(await row()).toMatchObject({ blockedAt: expect.any(Date), blockedPullRequestToldAt: null });
      });

      it("a second question that fails changes nothing about the block", async () => {
        await saysThen({ error: "timeout" });
        expect(await awaited()).toMatchObject([{ hostStatus: "open", hostError: null }]);
        expect(await block()).toMatchObject({ pullRequest: { status: "open", problem: null } });
      });
    });

    it("keeps the pull requests of two workspaces apart", async () => {
      await connect();
      await wait();
      const mine = w;
      const other = await createWorld(db);
      const theirs = (await db.task.create({ data: { companyUuid: other.companyUuid, projectUuid: other.projectUuid, title: "Theirs", createdByUuid: other.person.actorUuid } })).uuid;
      await expect(setTaskBlock(other.person, theirs, { reason: REASON, pullRequest: LINK(1) })).rejects.toMatchObject({ reason: "not_watched" });
      await connect(other);
      await setTaskBlock(other.person, theirs, { reason: REASON, pullRequest: LINK(1) });
      expect(await db.awaitedPullRequest.count()).toBe(2);
      await connections.deleteGitHostConnection({ ...other.person, workspaceAdmin: true } as AuthContext, "forge");
      await says({ status: "merged" });
      w = mine;
      expect(await block()).toBeNull();
      expect((await row(theirs)).blockedAt).not.toBeNull();
    });

    it.runIf(concurrent)("two servers at once tell a close once and clear a merged one once", async () => {
      await connect();
      await wait(taskUuid, { auth: scout });
      await db.awaitedPullRequest.updateMany({ data: { hostStatus: "closed" } });
      await Promise.all(Array.from({ length: 4 }, () => settleAwaited({})));
      expect(await notices()).toHaveLength(1);
      expect(await comments()).toHaveLength(1);
      await db.awaitedPullRequest.updateMany({ data: { hostStatus: "merged" } });
      await Promise.all(Array.from({ length: 4 }, () => settleAwaited({})));
      expect(await notices()).toHaveLength(2);
      expect((await activities()).filter(({ action }) => action === "unblocked")).toHaveLength(1);
    });

    it.runIf(concurrent)("doesn't delete a pull request that a task starts to wait for at the same moment", async () => {
      await connect();
      const first = await newTask();
      await wait(first);
      await setTaskBlock(lead, first, { reason: REASON });
      const [unused] = await awaited();
      const results = await overlapCalls(db, APP, (client) => { state.db = client; },
        () => wait(), { after: isOperation("AwaitedPullRequest", "upsert") }, () => removeUnused());
      expect(results.map(({ error }) => error)).toEqual([undefined, undefined]);
      expect(await row()).toMatchObject({ blockedPullRequestUuid: unused.uuid });
      expect(await awaited()).toHaveLength(1);
    });
  });
});
