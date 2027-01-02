// Reading the status of recorded pull requests, on a real Prisma engine: PGlite, and PostgreSQL when RESEARCH_DATABASE_URL is set.
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@/types/auth";
import type { Prisma, PrismaClient } from "../../../generated/prisma/client";
import type { GitHostFailure, GitHostProvider, PullRequestFacts, PullRequestRef } from "../../git-hosts/provider";
import { callRoute, countLockWaits, createWorld, isOperation, overlapCalls, startDatabase, startPostgresDatabase, type World } from "../../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown, lockUrl: "" }));
vi.mock("@/lib/prisma", () => ({
  get prisma() { return state.db; },
  createDedicatedDatabaseClient: () => new pg.Client({ connectionString: state.lockUrl }),
}));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus }));
const pause = vi.hoisted(() => ({ delay: vi.fn(async (..._args: unknown[]) => {}) }));
vi.mock("node:timers/promises", async (original) => ({ ...(await original<object>()), setTimeout: pause.delay }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), getAuthContext: async () => state.auth }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `idea-refresh-${process.pid}`;
const backends = [
  { name: "PGlite", start: startDatabase, embedded: "1" },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "idea_refresh", APP), embedded: "" }] : []),
];

const FACTS: PullRequestFacts = { status: "open", headBranch: "feat/a", headSha: "abc", additions: 1, deletions: 2, changedFiles: 3, mergedAt: null, canMerge: true,
  hasConflict: false, changesRequested: false, approvedSha: null, reviews: [] };
const failed = (code: GitHostFailure["code"], retryAt?: Date): GitHostFailure => ({ ok: false, code, message: code, retryAt });
const minutes = (count: number) => new Date(Date.now() + count * 60_000);

describe.each(backends)("reading pull requests on $name", { timeout: 30_000 }, ({ start, embedded }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let ideaUuid: string;
  let taskUuid: string;
  let refresh: typeof import("../refresh");
  let records: typeof import("../record.service");
  let views: typeof import("../view.service");
  let connections: typeof import("../../git-hosts/connection.service");
  let removeHost: () => void;

  // The test host: what it says for each pull request number, what was asked, and a gate that holds its answers back.
  const host = { answers: new Map<number, Partial<PullRequestFacts> | GitHostFailure>(), asked: [] as number[][], tokens: [] as string[], gate: Promise.resolve(), release: () => {} };
  const link = /^https:\/\/forge\.test\/(\w+\/\w+)(?:\/pull\/(\d+))?$/;
  const forge: GitHostProvider = {
    id: "forge", displayName: "Forge", domain: "forge.test", tokenEnvVar: "GIT_HOST_FORGE_TOKEN",
    parseRepository: (input) => { const found = link.exec(input); return found && { repo: found[1], url: `https://forge.test/${found[1]}` }; },
    parsePullRequestUrl: (url) => { const found = link.exec(url); return found?.[2] ? { repo: found[1], number: Number(found[2]), url } : null; },
    branchUrl: (repo, branch) => `https://forge.test/${repo}/${branch}`,
    validateToken: (token) => token.startsWith("wrong") ? { ok: false, error: "wrong" } : { ok: true },
    checkConnection: async () => ({ ok: true, account: "reader", tokenExpiresAt: null }),
    readPullRequests: async ({ token }, refs: PullRequestRef[]) => {
      host.tokens.push(token);
      host.asked.push(refs.map(({ number }) => number).sort((a, b) => a - b));
      await host.gate;
      return refs.map(({ number }) => {
        const answer = host.answers.get(number) ?? {};
        return "code" in answer ? answer : { ok: true as const, ...FACTS, ...answer };
      });
    },
  };
  const hold = () => {
    host.gate = new Promise((resolve) => { host.release = resolve; });
    return host.release;
  };

  beforeAll(async () => {
    vi.stubEnv("CHORUS_USE_PGLITE", embedded);
    vi.stubEnv("CHORUS_SECRETS_KEY", randomBytes(32).toString("base64"));
    backend = start();
    ({ db } = await backend);
    state.db = db;
    if (databaseUrl) {
      // The lock counts per database, so other test runs on this server don't hold it.
      const [{ name }] = await db.$queryRaw<{ name: string }[]>`SELECT current_database()::text AS name`;
      state.lockUrl = Object.assign(new URL(databaseUrl), { pathname: `/${name}` }).href;
    }
    refresh = await import("../refresh");
    records = await import("../record.service");
    views = await import("../view.service");
    connections = await import("../../git-hosts/connection.service");
    removeHost = (await import("../../git-hosts/registry")).registerGitHostForTests(forge);
  }, 60_000);
  afterAll(async () => {
    removeHost?.();
    vi.unstubAllEnvs();
    await (await backend?.catch(() => undefined))?.stop();
  }, 60_000);

  beforeEach(async () => {
    // A tick reads for every company, so nothing of the test before may be left.
    await db.gitHostConnection.deleteMany();
    await db.gitHostEnvironmentState.deleteMany();
    w = await createWorld(db);
    ideaUuid = await w.newIdea();
    taskUuid = (await db.task.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Task", ideaUuid, createdByUuid: w.person.actorUuid } })).uuid;
    Object.assign(host, { answers: new Map(), asked: [], tokens: [], gate: Promise.resolve() });
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.stubEnv("GIT_HOST_COMPANY_UUID", undefined);
    vi.stubEnv("GIT_HOST_FORGE_TOKEN", undefined);
    host.release();
    refresh.stopPullRequestRefresh();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const connect = (world = w, hostId = "forge", token = "secret-token") =>
    connections.setGitHostConnection({ ...world.person, workspaceAdmin: true } as AuthContext, hostId, { token }, new AbortController().signal);
  const connection = () => db.gitHostConnection.findFirstOrThrow({ where: { companyUuid: w.companyUuid } });
  type Stored = { hostStatus?: string; hostReadAt?: Date; hostCheckedAt?: Date; hostError?: string; reportedStatus?: string; reportedAt?: Date };
  /** A stored record, without the read that recordBranch starts. */
  async function seed(prNumber: number | null, over: Stored = {}, { world = w, idea = ideaUuid, hostId = "forge" } = {}) {
    const key = { ideaUuid: idea, hostId, repoKey: "acme/web" };
    const repository = await db.ideaRepository.upsert({
      where: { ideaUuid_hostId_repoKey: key }, update: {},
      create: { ...key, companyUuid: world.companyUuid, repo: "acme/web", url: "u", addedByType: "user", addedByUuid: "x" },
    });
    return (await db.ideaBranch.create({ data: {
      companyUuid: world.companyUuid, repositoryUuid: repository.uuid, branch: "feat/a", prNumber,
      ...(prNumber !== null && { reportedStatus: "open", reportedAt: minutes(-60), reportedByType: "user", reportedByUuid: world.person.actorUuid }), ...over,
    } })).uuid;
  }
  /** A stored record whose only task is done. Closed, it isn't read again: nobody needs it any more. */
  async function seedDone(prNumber: number, over: Stored) {
    const uuid = await seed(prNumber, over);
    const task = await db.task.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Done", status: "done", ideaUuid, createdByUuid: w.person.actorUuid } });
    await db.ideaBranchTask.create({ data: { branchUuid: uuid, taskUuid: task.uuid } });
    return uuid;
  }
  const row = (uuid: string) => db.ideaBranch.findUniqueOrThrow({ where: { uuid } });
  const shown = async () => Object.fromEntries((await views.listIdeaBranches(w.companyUuid, ideaUuid)).flatMap(({ branches }) =>
    branches.map(({ pullRequest, status: { status, source, problem } }) => [pullRequest?.number ?? 0, [status, source, problem]])));
  const activities = async () => (await db.activity.findMany({ where: { companyUuid: w.companyUuid }, orderBy: { id: "asc" } }))
    .map(({ action, actorType, targetUuid, projectUuid, value }) => ({ action, actorType, targetUuid, projectUuid, value }));
  const updatedPages = () => bus.emitChange.mock.calls.map(([event]) => `${event.entityType}:${event.entityUuid}`);
  const asked = (count: number) => vi.waitFor(() => expect(host.asked).toHaveLength(count), { timeout: 5_000 });
  const openPage = () => callRoute(route.POST, { uuid: ideaUuid });
  let route: typeof import("@/app/api/ideas/[uuid]/branches/refresh/route");
  beforeAll(async () => { route = await import("@/app/api/ideas/[uuid]/branches/refresh/route"); });

  describe("when it reads", () => {
    it("a timer, started once, shows a change on the host within five minutes", async () => {
      await connect();
      const uuid = await seed(1);
      const timers = vi.spyOn(globalThis, "setInterval").mockReturnValue({ unref: vi.fn() } as never);
      refresh.startPullRequestRefresh();
      refresh.startPullRequestRefresh();
      expect(timers).toHaveBeenCalledOnce();
      const [tick, interval] = timers.mock.calls[0];
      timers.mockRestore();
      expect(interval).toBe(180_000);
      host.answers.set(1, { status: "approved" });
      (tick as () => void)();
      await vi.waitFor(async () => expect(await shown()).toEqual({ 1: ["approved", "host", null] }), { timeout: 5_000 });
      expect(await row(uuid)).toMatchObject({ headSha: "abc", additions: 1, deletions: 2, changedFiles: 3, canMerge: true, hostReadAt: expect.any(Date) });
      expect(await connection()).toMatchObject({ lastError: null, pausedUntil: null });
    });

    it("the route answers before the host does, and the status follows without the timer", async () => {
      await connect();
      await seed(1);
      state.auth = w.person;
      const release = hold();
      host.answers.set(1, { status: "merged", mergedAt: new Date("2026-12-24T10:00:00Z") });
      expect(await openPage()).toMatchObject({ status: 200, body: { data: { started: true } } });
      await asked(1);
      expect(await shown()).toEqual({ 1: ["open", "report", null] });
      release();
      await vi.waitFor(async () => expect(await shown()).toEqual({ 1: ["merged", "host", null] }), { timeout: 5_000 });
      expect(updatedPages()).toEqual([`idea:${ideaUuid}`]);
    });

    it("the route needs read access to the idea", async () => {
      await connect();
      await seed(1);
      const statuses: number[] = [];
      for (const auth of [null, w.outsider, await w.newAgent("No ideas", [], ["task:read"])]) {
        state.auth = auth;
        statuses.push((await openPage()).status);
      }
      expect(statuses).toEqual([401, 404, 403]);
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
      state.auth = { ...w.outsider }; // Access is cached per auth object.
      expect((await openPage()).status).toBe(200);
      await asked(1);
    });

    it("a page reads what was not checked for 30 seconds, also closed pull requests but never merged ones", async () => {
      await connect();
      await seed(1, { hostCheckedAt: new Date(Date.now() - 20_000) });
      await seed(2, { hostCheckedAt: new Date(Date.now() - 40_000) });
      await seed(3, { hostStatus: "closed", hostCheckedAt: minutes(-60) });
      await seed(4, { hostStatus: "merged", hostCheckedAt: minutes(-60) });
      await seed(null);
      await refresh.refreshIdeaBranches(w.companyUuid, ideaUuid);
      expect(host.asked).toEqual([[2, 3]]);
      await refresh.refreshIdeaBranches(w.companyUuid, ideaUuid);
      expect(host.asked).toHaveLength(1);
    });

    it("pages that open at the same moment ask the host once", async () => {
      await connect();
      await seed(1);
      const release = hold();
      const pages = Promise.all(Array.from({ length: 5 }, () => refresh.refreshIdeaBranches(w.companyUuid, ideaUuid)));
      await asked(1);
      release();
      await pages;
      expect(host.asked).toEqual([[1]]);
    });

    it("a tick goes by the host's status: a reported merge is checked, a merge on the host is not, and a close only while its work isn't finished", async () => {
      await connect();
      await seed(1, { reportedStatus: "merged" });
      await seed(2, { reportedStatus: "closed" });
      await seed(3, { reportedStatus: "open", hostStatus: "merged" });
      await seedDone(4, { reportedStatus: "open", hostStatus: "closed" });
      await seed(5, { reportedStatus: "merged", hostStatus: "draft" });
      await seed(6, { reportedStatus: "open", hostStatus: "closed" });
      host.answers.set(6, { status: "closed" });
      await refresh.runPullRequestRefresh();
      expect(host.asked).toEqual([[1, 2, 5, 6]]);
      expect(await shown()).toMatchObject({ 1: ["open", "host", null], 2: ["open", "host", null], 5: ["open", "host", null] });
    });

    it("a tick reads a closed pull request that someone reported after the last read, until one read succeeds", async () => {
      await connect();
      const closed = { hostStatus: "closed", hostReadAt: minutes(-60) };
      await seedDone(1, { ...closed, reportedStatus: "open", reportedAt: minutes(-5) });
      await seedDone(2, { ...closed, reportedStatus: "open", reportedAt: minutes(-90) });
      await seedDone(3, { ...closed, hostStatus: "merged", reportedStatus: "open", reportedAt: minutes(-5) });
      await seedDone(4, { ...closed, reportedStatus: "open", reportedAt: minutes(-5) });
      expect(await shown()).toMatchObject({ 1: ["closed", "host", null], 4: ["closed", "host", null] });
      host.answers.set(1, { status: "closed" });
      await refresh.runPullRequestRefresh();
      expect(host.asked).toEqual([[1, 4]]);
      expect(await shown()).toMatchObject({ 1: ["closed", "host", null], 4: ["open", "host", null] });
      await refresh.runPullRequestRefresh();
      expect(host.asked).toEqual([[1, 4], [4]]);
    });

    it("recording a pull request returns before the host answers, and the status and branch name follow", async () => {
      await connect();
      const release = hold();
      const headBranch = "docs/café";
      host.answers.set(7, { status: "approved", headBranch });
      const view = await records.recordBranch(w.person, { taskUuid }, { repository: "https://forge.test/acme/web", branch: "feat/typo", pullRequestUrl: "https://forge.test/acme/web/pull/7", status: "open" });
      expect(view).toMatchObject({ branch: "feat/typo", status: { status: "open", source: "report", problem: null } });
      await asked(1);
      bus.emitChange.mockClear();
      release();
      await vi.waitFor(async () => expect(await row(view.uuid)).toMatchObject({ branch: headBranch, hostStatus: "approved" }), { timeout: 5_000 });
      await vi.waitFor(() => expect(updatedPages()).toEqual([`idea:${ideaUuid}`, `task:${taskUuid}`]));
      expect(await views.listTaskBranches(w.companyUuid, taskUuid)).toMatchObject([
        { uuid: view.uuid, branch: headBranch, branchNameWarning: expect.stringContaining("Do not paste it into a shell command") },
      ]);
      await records.recordBranch(w.person, { taskUuid }, { repository: "https://forge.test/acme/web", branch: "feat/other" });
      expect(host.asked).toHaveLength(1);
    });

    it.each([["open", "idea/name"], ["merged", "idea/name"], ["open", "feat/real"]] as const)(
      "the host's branch name fixes the idea's name only when they are the same (%s, %s)", async (status, headBranch) => {
        await connect();
        await db.idea.update({ where: { uuid: ideaUuid }, data: { featureBranchName: "idea/name", featureBranchNameSetByType: "agent" } });
        const uuid = await seed(1);
        host.answers.set(1, { status, headBranch });
        await refresh.runPullRequestRefresh();
        expect(await row(uuid)).toMatchObject({ branch: headBranch, hostStatus: status });
        expect(await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).toMatchObject({ featureBranchName: "idea/name", featureBranchNameFixed: headBranch === "idea/name" });
      });

    it.runIf(!embedded)("a change of the idea's name waits while the host's branch name fixes it, and is refused", async () => {
      const { updateIdea } = await import("../../idea.service");
      await connect();
      await db.idea.update({ where: { uuid: ideaUuid }, data: { featureBranchName: "idea/name" } });
      await seed(1);
      host.answers.set(1, { headBranch: "idea/name" });
      const rename = () => updateIdea(ideaUuid, w.companyUuid, { featureBranchName: "feat/other" }, { actorType: "user", actorUuid: w.person.actorUuid, auth: w.person });
      const [, renamed] = await overlapCalls(db, APP, (client) => { state.db = client; }, refresh.runPullRequestRefresh, { after: isOperation("Idea", "findFirst") }, rename);
      expect(renamed).toMatchObject({ error: { status: 409, details: { reason: "feature_branch_name_fixed" } } });
      expect(await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).toMatchObject({ featureBranchName: "idea/name", featureBranchNameFixed: true });
    });
  });

  it("without a connection nothing is requested and the report is shown", async () => {
    await seed(1, { reportedStatus: "approved" });
    const other = await createWorld(db);
    await connect(other);
    await refresh.runPullRequestRefresh();
    await refresh.refreshIdeaBranches(w.companyUuid, ideaUuid);
    expect(host.asked).toEqual([]);
    expect(await shown()).toEqual({ 1: ["approved", "report", "not_connected"] });
  });

  describe("when the host can't be read", () => {
    it("one unreadable pull request doesn't stop the others", async () => {
      await connect();
      for (const number of [1, 2, 3]) await seed(number);
      host.answers.set(2, failed("no_access"));
      await refresh.runPullRequestRefresh();
      expect(await shown()).toEqual({ 1: ["open", "host", null], 2: ["open", "report", "no_access"], 3: ["open", "host", null] });
      expect(await connection()).toMatchObject({ lastError: null, pausedUntil: null, lastOkAt: expect.any(Date) });
      host.answers.clear();
      await refresh.runPullRequestRefresh();
      expect(await shown()).toMatchObject({ 2: ["open", "host", null] });
    });

    it("a failed check keeps the last status until someone reports a newer one", async () => {
      await connect();
      await seed(1, { hostStatus: "approved", hostReadAt: minutes(-10) });
      await seed(2, { hostStatus: "approved", hostReadAt: minutes(-10), reportedStatus: "merged", reportedAt: minutes(-5) });
      for (const number of [1, 2]) host.answers.set(number, failed("timeout"));
      await refresh.runPullRequestRefresh();
      expect(await shown()).toEqual({ 1: ["approved", "host", "timeout"], 2: ["merged", "report", "timeout"] });
      expect(await connection()).toMatchObject({ lastError: "timeout", pausedUntil: null });
      await refresh.runPullRequestRefresh();
      expect(host.asked).toHaveLength(2);
    });

    it("a company whose token can't be decrypted doesn't stop the next one", async () => {
      await db.gitHostConnection.create({ data: { companyUuid: w.companyUuid, hostId: "forge", secret: "broken", updatedByUuid: "x" } });
      await seed(1);
      const other = await createWorld(db);
      await connect(other);
      const uuid = await seed(2, {}, { world: other, idea: await other.newIdea() });
      await refresh.runPullRequestRefresh();
      expect(host.asked).toEqual([[2]]);
      expect(await shown()).toEqual({ 1: ["open", "report", "token_unreadable"] });
      expect(await row(uuid)).toMatchObject({ hostStatus: "open" });
    });

    it("an unusable answer for one company doesn't stop the next one", async () => {
      await connect();
      await seed(1);
      const other = await createWorld(db);
      await connect(other);
      const uuid = await seed(2, {}, { world: other, idea: await other.newIdea() });
      const { readPullRequests } = forge;
      vi.spyOn(forge, "readPullRequests").mockImplementation(async (ctx, refs) => (refs[0].number === 1 ? [undefined as never] : readPullRequests(ctx, refs)));
      await refresh.runPullRequestRefresh();
      expect(await shown()).toEqual({ 1: ["open", "report", null] });
      expect(await row(uuid)).toMatchObject({ hostStatus: "open" });
    });

    it("a rate limit pauses only that company until the given time", async () => {
      await connect();
      const uuid = await seed(1);
      const other = await createWorld(db);
      await connect(other);
      await seed(2, {}, { world: other, idea: await other.newIdea() });
      const retryAt = minutes(20);
      host.answers.set(1, failed("rate_limited", retryAt));
      await refresh.runPullRequestRefresh();
      expect(await connection()).toMatchObject({ lastError: "rate_limited", pausedUntil: retryAt });
      host.asked = [];
      host.answers.clear();
      await refresh.runPullRequestRefresh();
      await refresh.refreshBranches(w.companyUuid, [uuid]);
      expect(host.asked).toEqual([[2]]);
      await db.gitHostConnection.updateMany({ where: { companyUuid: w.companyUuid }, data: { pausedUntil: new Date(Date.now() - 1) } });
      await refresh.runPullRequestRefresh();
      expect(await shown()).toEqual({ 1: ["open", "host", null] });
      expect(await connection()).toMatchObject({ lastError: null, pausedUntil: null });
    });

    it("with more pull requests than one request holds, a limit after the first request marks the rest, and later all that are skipped", async () => {
      const uuids: string[] = [];
      for (let number = 1; number <= 35; number++) {
        uuids.push(await seed(number, number > 33 ? { reportedStatus: "merged", reportedAt: minutes(1) } : {}, { hostId: "github" }));
      }
      const pullRequest = {
        state: "OPEN", isDraft: false, mergedAt: null, additions: 1, deletions: 1, changedFiles: 1, headRefOid: "abc", headRefName: "feat/a", repository: { nameWithOwner: "acme/web", isPrivate: true },
        mergeStateStatus: "CLEAN", mergeable: "MERGEABLE", author: null, reviewDecision: "APPROVED", latestOpinionatedReviews: { nodes: [] }, reviews: { nodes: [] },
      };
      const github = vi.fn()
        .mockResolvedValueOnce(Response.json({ data: { viewer: { login: "reader" } } }))
        .mockResolvedValueOnce(Response.json({ data: Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`r${index}`, { pullRequest }])) }))
        .mockResolvedValueOnce(new Response("{}", { status: 429, headers: { "retry-after": "600" } }));
      vi.stubGlobal("fetch", github);
      await connect(w, "github", "github_pat_test");
      await refresh.runPullRequestRefresh();
      expect(github).toHaveBeenCalledTimes(3);
      const counts = async () => ({ limited: await db.ideaBranch.count({ where: { uuid: { in: uuids }, hostError: "rate_limited" } }), read: await db.ideaBranch.count({ where: { uuid: { in: uuids }, hostStatus: "approved" } }) });
      expect(await counts()).toEqual({ limited: 10, read: 25 });
      const { pausedUntil, lastOkAt, lastError } = await connection();
      expect(Math.abs(pausedUntil!.getTime() - minutes(10).getTime())).toBeLessThan(20_000);
      expect({ lastOkAt, lastError }).toEqual({ lastOkAt: expect.any(Date), lastError: "rate_limited" });

      await refresh.runPullRequestRefresh();
      expect(github).toHaveBeenCalledTimes(3);
      expect(await counts()).toEqual({ limited: 35, read: 25 });
      expect(await shown()).toMatchObject({ 34: ["merged", "report", "rate_limited"], 35: ["merged", "report", "rate_limited"] });
    });

    it("a refused token pauses for 30 minutes, shows on the connection and on new records, and a new token ends that", async () => {
      await connect();
      await seed(1, { hostStatus: "approved", hostReadAt: minutes(-10) });
      host.answers.set(1, failed("auth"));
      await refresh.runPullRequestRefresh();
      const { pausedUntil } = await connection();
      expect(Math.abs(pausedUntil!.getTime() - minutes(30).getTime())).toBeLessThan(20_000);
      expect(await connections.getGitHostConnection({ ...w.person, workspaceAdmin: true } as AuthContext, "forge")).toMatchObject({ connected: true, problem: "auth" });
      await records.recordBranch(w.person, { taskUuid }, { repository: "https://forge.test/acme/web", branch: "feat/b", pullRequestUrl: "https://forge.test/acme/web/pull/2", status: "draft" });
      await vi.waitFor(async () => expect(await shown()).toEqual({ 1: ["approved", "host", "auth"], 2: ["draft", "report", "auth"] }), { timeout: 5_000 });
      expect(host.asked).toEqual([[1]]);
      host.answers.clear();
      await connect(w, "forge", "new-token");
      await refresh.runPullRequestRefresh();
      expect(await shown()).toEqual({ 1: ["open", "host", null], 2: ["open", "host", null] });
    });

    it("an answer for a token that was replaced during the read doesn't touch the new connection", async () => {
      await connect();
      await seed(1);
      host.answers.set(1, failed("auth"));
      const release = hold();
      const tick = refresh.runPullRequestRefresh();
      await asked(1);
      await connect(w, "forge", "new-token");
      release();
      await tick;
      expect(await connection()).toMatchObject({ lastError: null, pausedUntil: null });
    });

    it("a pull request that was closed before a failed check is read again by the timer", async () => {
      await connect();
      const reopened = { hostStatus: "closed", hostReadAt: minutes(-60), reportedStatus: "open", reportedAt: minutes(-5) };
      await seedDone(1, { ...reopened, hostError: "rate_limited" });
      await seedDone(2, { ...reopened, hostError: "rate_limited", reportedAt: minutes(-90) });
      await seedDone(3, { ...reopened, reportedAt: minutes(-90) });
      expect(await shown()).toMatchObject({ 1: ["open", "report", "rate_limited"] });
      host.answers.set(1, { status: "merged" });
      await refresh.runPullRequestRefresh();
      expect(host.asked).toEqual([[1, 2]]);
      expect(await shown()).toMatchObject({ 1: ["merged", "host", null] });
    });

    it("open pages are updated when a problem appears, not each time it is found again", async () => {
      await connect();
      const uuid = await seed(1);
      await db.ideaBranchTask.create({ data: { branchUuid: uuid, taskUuid } });
      const pages = async () => {
        bus.emitChange.mockClear();
        await refresh.runPullRequestRefresh();
        return updatedPages();
      };
      const both = [`idea:${ideaUuid}`, `task:${taskUuid}`];
      host.answers.set(1, failed("timeout"));
      expect(await pages()).toEqual(both);
      expect(await pages()).toEqual([]);
      await db.gitHostConnection.updateMany({ where: { companyUuid: w.companyUuid }, data: { lastError: "rate_limited", pausedUntil: minutes(5) } });
      expect(await pages()).toEqual(both);
      expect(await pages()).toEqual([]);
      expect(host.asked).toHaveLength(2);
    });

    it("a pull request without access is no problem of the connection", async () => {
      await connect();
      await db.gitHostConnection.updateMany({ where: { companyUuid: w.companyUuid }, data: { lastError: "timeout", lastOkAt: null } });
      await seed(1);
      host.answers.set(1, failed("no_access"));
      await refresh.runPullRequestRefresh();
      expect(await shown()).toEqual({ 1: ["open", "report", "no_access"] });
      expect(await connection()).toMatchObject({ lastError: null, lastOkAt: null });
    });

    it.each([
      ["works again", { ok: true as const, account: "reader", tokenExpiresAt: null }, null],
      ["is still refused", failed("auth"), "auth"],
    ])("without a pull request left to read, a connection that %s says so once its pause has ended", async (_name, answer, problem) => {
      await connect();
      await seed(1, { hostStatus: "merged" });
      const check = vi.spyOn(forge, "checkConnection").mockResolvedValue(answer);
      const settings = async () => (await connections.getGitHostConnection({ ...w.person, workspaceAdmin: true } as AuthContext, "forge")).problem;
      const pause = (pausedUntil: Date) => db.gitHostConnection.updateMany({ where: { companyUuid: w.companyUuid }, data: { lastError: "auth", pausedUntil } });
      await pause(minutes(5));
      await refresh.runPullRequestRefresh();
      expect(check).not.toHaveBeenCalled();
      expect(await settings()).toBe("auth");
      await pause(minutes(-1));
      await refresh.runPullRequestRefresh();
      expect(await settings()).toBe(problem);
      // Now the connection is fine, or paused again.
      await refresh.runPullRequestRefresh();
      expect(check).toHaveBeenCalledOnce();
      expect(host.asked).toEqual([]);
    });

    it("the longer of two pauses counts", async () => {
      await connect();
      const { secret } = await connection();
      const longer = minutes(20);
      for (const until of [minutes(1), longer, minutes(2)]) await connections.noteReadResults(w.companyUuid, "forge", secret, [failed("rate_limited", until)]);
      expect(await connection()).toMatchObject({ pausedUntil: longer });
    });

    it("a read that started before a pause doesn't end it", async () => {
      await connect();
      const { secret } = await connection();
      const pausedUntil = minutes(20);
      await connections.noteReadResults(w.companyUuid, "forge", secret, [failed("rate_limited", pausedUntil)]);
      await connections.noteReadResults(w.companyUuid, "forge", secret, [{ ok: true }]);
      expect(await connection()).toMatchObject({ lastError: "rate_limited", pausedUntil });
    });
  });

  describe("with a token from the environment", () => {
    const give = (company: string | undefined, token: string | undefined = "env-token") => {
      vi.stubEnv("GIT_HOST_COMPANY_UUID", company);
      vi.stubEnv("GIT_HOST_FORGE_TOKEN", token);
    };
    const settings = (world = w) => connections.getGitHostConnection({ ...world.person, workspaceAdmin: true } as AuthContext, "forge");
    const envState = () => db.gitHostEnvironmentState.findFirst({ where: { companyUuid: w.companyUuid } });

    it("reads for the named workspace without a saved connection or an encryption key", async () => {
      const key = process.env.CHORUS_SECRETS_KEY;
      vi.stubEnv("CHORUS_SECRETS_KEY", undefined);
      try {
        give(` ${w.companyUuid.toUpperCase()} `, " env-token ");
        const tokenExpiresAt = new Date("2027-01-31T09:30:00Z");
        const check = vi.spyOn(forge, "checkConnection").mockResolvedValue({ ok: true, account: "robot", tokenExpiresAt });
        await seed(1);
        expect(await settings()).toMatchObject({ connected: true, account: null, lastOkAt: null, envVar: "GIT_HOST_FORGE_TOKEN" });
        await refresh.runPullRequestRefresh();
        await refresh.runPullRequestRefresh();
        expect(host.tokens).toEqual(["env-token", "env-token"]);
        expect(await shown()).toEqual({ 1: ["open", "host", null] });
        expect(await settings()).toMatchObject({ account: "robot", tokenExpiresAt: tokenExpiresAt.toISOString(), lastOkAt: expect.any(String), problem: null });
        expect(check).toHaveBeenCalledOnce();
        expect(await db.gitHostConnection.count()).toBe(0);
        expect(JSON.stringify(await envState())).not.toContain("env-token");
      } finally {
        vi.stubEnv("CHORUS_SECRETS_KEY", key);
      }
    });

    it("reads when a page opens and when a pull request is recorded", async () => {
      give(w.companyUuid);
      await records.recordBranch(w.person, { taskUuid }, { repository: "https://forge.test/acme/web", branch: "feat/a", pullRequestUrl: "https://forge.test/acme/web/pull/7", status: "draft" });
      await asked(1);
      await db.ideaBranch.updateMany({ data: { hostCheckedAt: minutes(-5) } });
      state.auth = w.person;
      await openPage();
      await asked(2);
    });

    it.each([
      ["missing", () => undefined], ["empty", () => " "], ["malformed", () => "*"], ["unknown", () => "00000000-0000-4000-8000-000000000000"],
    ])("connects no workspace when the UUID is %s", async (_name, company) => {
      give(company());
      const check = vi.spyOn(forge, "checkConnection");
      await seed(1);
      await refresh.runPullRequestRefresh();
      await openPage();
      expect(await shown()).toEqual({ 1: ["open", "report", "not_connected"] });
      expect(await settings()).toMatchObject({ connected: false, envVar: null });
      expect([host.tokens, check.mock.calls, await db.gitHostEnvironmentState.count()]).toEqual([[], [], 0]);
    });

    it("never serves another workspace", async () => {
      give(w.companyUuid);
      const other = await createWorld(db);
      const idea = await other.newIdea();
      const theirs = await seed(2, {}, { world: other, idea });
      await seed(1);
      await refresh.runPullRequestRefresh();
      await refresh.refreshBranches(other.companyUuid, [theirs]);
      expect(host.asked).toEqual([[1]]);
      expect(await settings(other)).toMatchObject({ connected: false, envVar: null });
      expect((await row(theirs)).hostCheckedAt).toBeNull();
      // With a connection of its own, it uses only that one.
      await connect(other, "forge", "their-token");
      host.tokens.length = 0;
      await refresh.runPullRequestRefresh();
      expect(host.tokens.sort()).toEqual(["env-token", "their-token"]);
    });

    it("wins over a saved token, which comes back with its own state", async () => {
      await connect();
      await db.gitHostConnection.updateMany({ data: { lastError: "timeout" } });
      const saved = await connection();
      await seed(1);
      give(w.companyUuid);
      expect(await settings()).toMatchObject({ envVar: "GIT_HOST_FORGE_TOKEN", problem: null });
      await expect(connect()).rejects.toMatchObject({ code: "ENV_OVERRIDE" });
      host.answers.set(1, failed("auth"));
      await refresh.runPullRequestRefresh();
      expect(host.tokens).toEqual(["env-token"]);
      expect(await connection()).toEqual(saved);
      give(undefined, undefined);
      expect(await settings()).toMatchObject({ connected: true, envVar: null, account: "reader", problem: "timeout" });
      host.answers.clear();
      await refresh.runPullRequestRefresh();
      expect(host.tokens).toEqual(["env-token", "secret-token"]);
    });

    it("a token with the wrong shape is not sent, and the saved one stays in use", async () => {
      await connect();
      await seed(1);
      give(w.companyUuid, "wrong-token");
      await refresh.runPullRequestRefresh();
      expect(host.tokens).toEqual(["secret-token"]);
    });

    it.each(["auth", "rate_limited"] as const)("a pause after %s holds after a restart, and a changed token starts clean", async (code) => {
      give(w.companyUuid);
      await seed(1);
      host.answers.set(1, failed(code, minutes(20)));
      await refresh.runPullRequestRefresh();
      expect(await envState()).toMatchObject({ lastError: code, pausedUntil: expect.any(Date), accountLogin: null });

      vi.resetModules();
      const restarted = await import("../refresh");
      expect(restarted).not.toBe(refresh);
      const removeAgain = (await import("../../git-hosts/registry")).registerGitHostForTests(forge);
      try {
        host.answers.clear();
        await restarted.runPullRequestRefresh();
        expect(host.tokens).toEqual(["env-token"]);
        expect(await shown()).toEqual({ 1: ["open", "report", code] });
        expect((await settings()).problem).toBe(code);

        give(w.companyUuid, "new-token");
        expect((await settings()).problem).toBeNull();
        await restarted.runPullRequestRefresh();
        expect(host.tokens).toEqual(["env-token", "new-token"]);
        expect(await envState()).toMatchObject({ lastError: null, pausedUntil: null, accountLogin: "reader" });
        expect(await shown()).toEqual({ 1: ["open", "host", null] });
      } finally {
        removeAgain();
      }
    });

    it("keeps the longer pause, and an answer for the old token changes nothing", async () => {
      give(w.companyUuid);
      const old = await connections.getConnectionContext(w.companyUuid, "forge");
      if (!old?.ok) throw new Error("not connected");
      const longer = minutes(20);
      for (const until of [longer, minutes(1)]) await connections.noteReadResults(w.companyUuid, "forge", old.secret, [failed("rate_limited", until)]);
      expect(await envState()).toMatchObject({ pausedUntil: longer });
      give(w.companyUuid, "new-token");
      await connections.noteReadResults(w.companyUuid, "forge", old.secret, [failed("auth")]);
      expect(await settings()).toMatchObject({ problem: null });
      expect(await envState()).toMatchObject({ lastError: "rate_limited" });
    });

    it("shows a failed read although the first check of the account succeeds", async () => {
      give(w.companyUuid);
      await seed(1);
      host.answers.set(1, failed("upstream"));
      await refresh.runPullRequestRefresh();
      expect(await settings()).toMatchObject({ account: "reader", problem: "upstream", lastOkAt: null });
    });

    it("stores nothing for a workspace that was deleted during the read", async () => {
      const gone = randomUUID();
      give(gone);
      const context = await connections.getConnectionContext(gone, "forge");
      if (!context?.ok) throw new Error("not connected");
      await connections.noteReadResults(gone, "forge", context.secret, [{ ok: true }]);
      expect(await db.gitHostEnvironmentState.count()).toBe(0);
    });

    // The embedded database has one connection, so nothing runs during a deletion there.
    it.skipIf(embedded === "1")("stores nothing for a workspace whose deletion is running", async () => {
      const { uuid: gone } = await db.company.create({ data: { name: "Gone" } });
      give(gone);
      const context = await connections.getConnectionContext(gone, "forge");
      if (!context?.ok) throw new Error("not connected");
      let noted: Promise<void> | undefined;
      await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT uuid FROM "Company" WHERE uuid = ${gone} FOR UPDATE`;
        noted = connections.noteReadResults(gone, "forge", context.secret, [{ ok: true }]);
        await vi.waitFor(async () => expect(await db.$queryRaw`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`).toHaveLength(1), { timeout: 4_000 });
        await tx.$executeRaw`DELETE FROM "Company" WHERE uuid = ${gone}`;
      }, { timeout: 10_000 });
      await noted;
      expect(await db.gitHostEnvironmentState.count()).toBe(0);
    });

    it("two servers that store the first state at once both succeed", async () => {
      give(w.companyUuid);
      const context = await connections.getConnectionContext(w.companyUuid, "forge");
      if (!context?.ok) throw new Error("not connected");
      await Promise.all(Array.from({ length: 5 }, () => connections.noteReadResults(w.companyUuid, "forge", context.secret, [{ ok: true }])));
      expect(await db.gitHostEnvironmentState.count()).toBe(1);
      expect(await envState()).toMatchObject({ lastError: null, lastOkAt: expect.any(Date) });
    });
  });

  describe("what it stores", () => {
    it("drops the answer for a pull request that was corrected or removed during the read", async () => {
      await connect();
      const corrected = await seed(1);
      const removed = await seed(2);
      for (const number of [1, 2]) host.answers.set(number, { status: "merged", headBranch: "feat/old" });
      host.answers.set(3, { status: "draft" });
      const release = hold();
      const tick = refresh.runPullRequestRefresh();
      await asked(1);
      await records.updateBranchRecord(w.person, ideaUuid, corrected, { pullRequestUrl: "https://forge.test/acme/web/pull/3", status: "open" });
      await records.removeBranchRecord(w.person, ideaUuid, removed);
      release();
      await tick;
      await vi.waitFor(async () => expect(await row(corrected)).toMatchObject({ prNumber: 3, branch: "feat/a", hostStatus: "draft" }), { timeout: 5_000 });
      expect((await activities()).map(({ action }) => action)).toEqual(["branch_record_changed", "branch_record_removed"]);
    });

    it("drops an answer when the same pull request was read again since", async () => {
      await connect();
      const uuid = await seed(1);
      const release = hold();
      const slow = refresh.runPullRequestRefresh();
      await asked(1);
      host.gate = Promise.resolve();
      host.answers.set(1, { status: "approved" });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await refresh.refreshBranches(w.companyUuid, [uuid]);
      host.answers.set(1, { status: "draft" });
      release();
      await slow;
      expect(await row(uuid)).toMatchObject({ hostStatus: "approved" });
    });

    it("stores the conflict, the approved commit and the reviews, and updates open pages only when one of them changes", async () => {
      await connect();
      const uuid = await seed(1);
      const review = { id: "r1", author: "reviewer", state: "changes_requested" as const, hasComments: true, submittedAt: new Date("2026-12-24T10:00:00Z"), url: "https://forge.test/r1" };
      host.answers.set(1, { hasConflict: true, changesRequested: true, approvedSha: "old", reviews: [review] });
      await refresh.runPullRequestRefresh();
      expect(await row(uuid)).toMatchObject({ hasConflict: true, changesRequested: true, approvedSha: "old", reviews: [{ ...review, submittedAt: "2026-12-24T10:00:00.000Z" }] });
      bus.emitChange.mockClear();
      await refresh.runPullRequestRefresh();
      expect(updatedPages()).toEqual([]);
      host.answers.set(1, { hasConflict: null, changesRequested: true, approvedSha: "old", reviews: [{ ...review, id: "r2" }, review] });
      await refresh.runPullRequestRefresh();
      expect(updatedPages()).toEqual([`idea:${ideaUuid}`]);
      expect(await row(uuid)).toMatchObject({ hasConflict: null, reviews: [{ id: "r2" }, { id: "r1" }] });
    });

    it("keeps a stored approval while its commit can't be read, but not after a new commit or when it was withdrawn", async () => {
      await connect();
      const uuid = await seed(1);
      const approved = async (answer: Partial<PullRequestFacts>) => {
        host.answers.set(1, answer);
        await refresh.runPullRequestRefresh();
        return (await row(uuid)).approvedSha;
      };
      expect(await approved({ approvedSha: undefined })).toBeNull();
      expect(await approved({ approvedSha: "abc" })).toBe("abc");
      bus.emitChange.mockClear();
      expect(await approved({ approvedSha: undefined })).toBe("abc");
      expect(updatedPages()).toEqual([]);
      expect(await approved({ approvedSha: null })).toBeNull();
      expect(await approved({ approvedSha: "abc" })).toBe("abc");
      expect(await approved({ approvedSha: undefined, headSha: "def" })).toBeNull();
    });

    it("writes an activity only when a pull request becomes merged or closed, and the activity notifies nobody", async () => {
      await connect();
      await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "user", assigneeUuid: w.person.actorUuid } });
      // What the watch tells has its own tests. Finished work has no news about its end.
      await db.task.update({ where: { uuid: taskUuid }, data: { status: "done" } });
      const uuid = await seed(1);
      await db.ideaBranchTask.create({ data: { branchUuid: uuid, taskUuid } });
      const read = async (status: PullRequestFacts["status"]) => {
        host.answers.set(1, { status });
        bus.emitChange.mockClear();
        await refresh.refreshBranches(w.companyUuid, [uuid]);
        return { activities: (await activities()).length, pages: updatedPages().length };
      };
      expect(await read("draft")).toEqual({ activities: 0, pages: 2 });
      expect(await read("draft")).toEqual({ activities: 0, pages: 0 });
      expect(await read("approved")).toEqual({ activities: 0, pages: 2 });
      expect(await read("closed")).toEqual({ activities: 1, pages: 2 });
      expect(await read("closed")).toEqual({ activities: 1, pages: 0 });
      expect(await read("open")).toEqual({ activities: 1, pages: 2 });
      expect(await read("merged")).toEqual({ activities: 2, pages: 2 });
      const about = { actorType: "system", targetUuid: ideaUuid, projectUuid: w.projectUuid, value: { repo: "acme/web", branch: "feat/a", pullRequest: 1 } };
      expect(await activities()).toEqual([{ action: "pull_request_closed", ...about }, { action: "pull_request_merged", ...about }]);
      const { handleActivity } = await import("@/services/notification-listener");
      const published = bus.emit.mock.calls.filter(([name]) => name === "activity").map(([, event]) => event);
      expect(published).toHaveLength(2);
      for (const event of published) await handleActivity(event);
      expect(await db.notification.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
    });

    it("two reads that start in the same millisecond write one activity", async () => {
      await connect();
      const uuid = await seed(1);
      host.answers.set(1, { status: "merged" });
      const release = hold();
      vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
      try {
        const reads = [refresh.refreshBranches(w.companyUuid, [uuid]), refresh.refreshBranches(w.companyUuid, [uuid])];
        await asked(2);
        release();
        await Promise.all(reads);
      } finally {
        vi.useRealTimers();
      }
      expect(await row(uuid)).toMatchObject({ hostStatus: "merged" });
      expect((await activities()).map(({ action }) => action)).toEqual(["pull_request_merged"]);
    });

    it("when the idea moves during the read, the others are stored, and the next check stores its merge in the new project", async () => {
      await connect();
      const uuid = await seed(1);
      const next = await seed(2, {}, { idea: await w.newIdea() });
      host.answers.set(1, { status: "merged" });
      const release = hold();
      const tick = refresh.runPullRequestRefresh();
      await asked(1);
      const projectUuid = await w.newProject("other");
      await db.idea.update({ where: { uuid: ideaUuid }, data: { projectUuid } });
      release();
      await tick;
      expect(await row(uuid)).toMatchObject({ hostStatus: null });
      expect(await row(next)).toMatchObject({ hostStatus: "open" });
      await refresh.runPullRequestRefresh();
      expect(await row(uuid)).toMatchObject({ hostStatus: "merged" });
      expect(await activities()).toMatchObject([{ action: "pull_request_merged", projectUuid }]);
    });
  });

  describe("when the host doesn't know the merge state yet", () => {
    const UNKNOWN = { hasConflict: null, canMerge: null };

    it("a tick asks once more, ten seconds later, only about the open ones that are unknown", async () => {
      await connect();
      const uuid = await seed(1);
      const draft = await seed(2);
      await seed(3);
      await seed(4);
      host.answers = new Map<number, Partial<PullRequestFacts>>([[1, UNKNOWN], [2, { status: "draft", hasConflict: null, canMerge: false }], [4, { ...UNKNOWN, status: "merged" }]]);
      pause.delay.mockImplementationOnce(async () => {
        expect(await row(uuid)).toMatchObject({ hostStatus: "open", hasConflict: null, canMerge: null });
        host.answers.set(1, { hasConflict: true, canMerge: false }).set(2, { status: "draft", canMerge: false });
      });
      await refresh.runPullRequestRefresh();
      expect(pause.delay.mock.calls).toEqual([[10_000, undefined, { signal: expect.any(AbortSignal) }]]);
      expect(host.asked).toEqual([[1, 2, 3, 4], [1, 2]]);
      expect(await row(uuid)).toMatchObject({ hasConflict: true, canMerge: false });
      expect(await row(draft)).toMatchObject({ hasConflict: false });
      await refresh.runPullRequestRefresh();
      expect(pause.delay).toHaveBeenCalledOnce();
      expect(host.asked).toHaveLength(3);
    });

    it("one that stays unknown is asked about twice in a tick, and not about more often", async () => {
      await connect();
      await seed(1);
      host.answers.set(1, UNKNOWN);
      await refresh.runPullRequestRefresh();
      expect(host.asked).toEqual([[1], [1]]);
    });

    it.each(["timeout", "rate_limited"] as const)("a second read that fails keeps what the first one stored (%s)", async (code) => {
      await connect();
      const uuid = await seed(1);
      host.answers.set(1, { ...UNKNOWN, changesRequested: true });
      pause.delay.mockImplementationOnce(async () => void host.answers.set(1, failed(code, minutes(5))));
      await refresh.runPullRequestRefresh();
      expect(host.asked).toHaveLength(2);
      expect(await row(uuid)).toMatchObject({ hostStatus: "open", hostError: null, changesRequested: true, hasConflict: null });
      expect((await connection()).pausedUntil !== null).toBe(code === "rate_limited");
    });

    it("a connection that is paused meanwhile isn't asked, and its records show no problem", async () => {
      await connect();
      const uuid = await seed(1);
      host.answers.set(1, UNKNOWN);
      pause.delay.mockImplementationOnce(async () => void await db.gitHostConnection.updateMany({ data: { lastError: "rate_limited", pausedUntil: minutes(5) } }));
      await refresh.runPullRequestRefresh();
      expect(host.asked).toEqual([[1]]);
      expect(await row(uuid)).toMatchObject({ hostStatus: "open", hostError: null });
    });

    // Embedded mode has no lock connection.
    it.skipIf(embedded === "1")("a server that loses its lock during the wait stops waiting and asks nothing more", async () => {
      await connect();
      await seed(1);
      host.answers.set(1, UNKNOWN);
      pause.delay.mockImplementationOnce(async (...args) => {
        const { signal } = args[2] as { signal: AbortSignal };
        const aborted = new Promise<void>((resolve) => { signal.addEventListener("abort", () => resolve(), { once: true }); });
        await db.$queryRaw`SELECT pg_terminate_backend(pid)::text FROM pg_locks WHERE locktype = 'advisory' AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
        await aborted;
        signal.throwIfAborted();
      });
      await refresh.runPullRequestRefresh();
      expect(pause.delay).toHaveBeenCalledOnce();
      expect(host.asked).toEqual([[1]]);
    });

    it("recording a pull request and opening its idea don't wait for the second answer", async () => {
      await connect();
      await seed(1);
      host.answers.set(1, UNKNOWN);
      await refresh.refreshIdeaBranches(w.companyUuid, ideaUuid);
      expect(host.asked).toEqual([[1]]);
      expect(pause.delay).not.toHaveBeenCalled();
    });
  });

  it("a slow tick is not started twice, and the next one runs after it", async () => {
    await connect();
    await seed(1);
    const release = hold();
    const slow = refresh.runPullRequestRefresh();
    await asked(1);
    expect(await Promise.race([refresh.runPullRequestRefresh(), asked(2)])).toBe(false);
    release();
    expect(await slow).toBe(true);
    expect(host.asked).toHaveLength(1);
    expect(await refresh.runPullRequestRefresh()).toBe(true);
    expect(host.asked).toHaveLength(2);
  });

  // Needs row locks, so only on PostgreSQL. The answer arrives while another write holds the row.
  describe.skipIf(embedded === "1")("when the answer waits for another write", () => {
    async function answerDuring(change: (tx: Prisma.TransactionClient) => Promise<unknown>) {
      const release = hold();
      const tick = refresh.runPullRequestRefresh();
      await asked(1);
      await db.$transaction(async (tx) => {
        await change(tx);
        release();
        await vi.waitFor(async () => expect(await countLockWaits(db, APP)).toBe(1), { timeout: 5_000, interval: 10 });
      }, { timeout: 15_000 });
      await tick;
    }

    it.each(["approved", "merged"] as const)("a corrected pull request doesn't get the old one's status (%s)", async (status) => {
      await connect();
      const uuid = await seed(1);
      host.answers.set(1, { status });
      await answerDuring((tx) => tx.ideaBranch.update({ where: { uuid }, data: { prNumber: 2, hostCheckedAt: null } }));
      expect(await row(uuid)).toMatchObject({ prNumber: 2, hostStatus: null, hostError: null, headSha: null });
      expect(await activities()).toEqual([]);
    });

    it("a new token isn't paused by the answer for the old one", async () => {
      await connect();
      await seed(1);
      host.answers.set(1, failed("auth"));
      await answerDuring((tx) => tx.gitHostConnection.updateMany({ where: { companyUuid: w.companyUuid }, data: { secret: "new" } }));
      expect(await connection()).toMatchObject({ secret: "new", lastError: null, pausedUntil: null });
    });
  });

  // Embedded mode has one server instance and no lock.
  it.skipIf(embedded === "1")("two server instances never run a tick at the same time", async () => {
    await connect();
    await seed(1);
    vi.resetModules();
    const second: typeof refresh = await import("../refresh");
    expect(second.runPullRequestRefresh).not.toBe(refresh.runPullRequestRefresh);
    const removeSecondHost = (await import("../../git-hosts/registry")).registerGitHostForTests(forge);
    const release = hold();
    const first = refresh.runPullRequestRefresh();
    await asked(1);
    expect(await Promise.race([second.runPullRequestRefresh(), asked(2)])).toBe(false);
    release();
    expect(await first).toBe(true);
    expect(host.asked).toHaveLength(1);
    expect(await second.runPullRequestRefresh()).toBe(true);
    expect(host.asked).toHaveLength(2);
    removeSecondHost();
  });
});
