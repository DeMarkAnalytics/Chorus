// Reading the checks of recorded pull requests, on a real Prisma engine: PGlite, and PostgreSQL when RESEARCH_DATABASE_URL is set.
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@/types/auth";
import type { Prisma, PrismaClient } from "../../../generated/prisma/client";
import type { CommitChecks, CommitChecksResult, CommitRef, GitHostFailure, GitHostProvider } from "../../git-hosts/provider";
import { createWorld, startDatabase, startPostgresDatabase, type World } from "../../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, lockUrl: "" }));
vi.mock("@/lib/prisma", () => ({
  get prisma() { return state.db; },
  createDedicatedDatabaseClient: () => new pg.Client({ connectionString: state.lockUrl }),
}));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const backends = [
  { name: "PGlite", start: startDatabase, embedded: "1" },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "idea_checks", `idea-checks-${process.pid}`), embedded: "" }] : []),
];
const sha = (number: number) => number.toString(16).padStart(40, "0");
const MINUTE = 60_000;

describe.each(backends)("reading checks on $name", { timeout: 60_000 }, ({ start, embedded }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let ideaUuid: string;
  let checks: typeof import("../checks");
  let refresh: typeof import("../refresh");
  let connections: typeof import("../../git-hosts/connection.service");
  const cleanUp: (() => void)[] = [];

  type Answer = Partial<CommitChecks> | Exclude<CommitChecksResult, { ok: true }>;
  const host = { answers: new Map<string, Answer>(), asked: [] as string[][], during: async () => {} };
  const link = /^https:\/\/(?:forge|plain)\.test\/(\w+\/\w+)$/;
  const plain: GitHostProvider = {
    id: "plain", displayName: "Plain", domain: "plain.test", tokenEnvVar: "GIT_HOST_PLAIN_TOKEN",
    parseRepository: (input) => { const found = link.exec(input); return found && { repo: found[1], url: input }; },
    parsePullRequestUrl: () => null,
    branchUrl: (repo, branch) => `https://plain.test/${repo}/${branch}`,
    validateToken: () => ({ ok: true }),
    checkConnection: async () => ({ ok: true, account: "reader", tokenExpiresAt: null }),
    readPullRequests: async (_ctx, refs) => refs.map(({ number }) => ({
      ok: true as const, status: "open" as const, headBranch: "feat/a", headSha: sha(number), additions: 1, deletions: 1, changedFiles: 1, mergedAt: null, canMerge: true,
      hasConflict: false, changesRequested: false, approvedSha: null, reviews: [],
    })),
  };
  const forge: GitHostProvider = {
    ...plain, id: "forge", displayName: "Forge", domain: "forge.test", tokenEnvVar: "GIT_HOST_FORGE_TOKEN",
    readChecks: async (_ctx, refs: CommitRef[]) => {
      host.asked.push(refs.map((ref) => ref.sha));
      await host.during();
      return refs.map((ref) => {
        const answer = host.answers.get(ref.sha) ?? {};
        return "code" in answer ? answer : { ok: true as const, state: "passed" as const, failed: [], missingPermissions: [], ...answer };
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
    checks = await import("../checks");
    refresh = await import("../refresh");
    connections = await import("../../git-hosts/connection.service");
    const { registerGitHostForTests } = await import("../../git-hosts/registry");
    cleanUp.push(registerGitHostForTests(forge), registerGitHostForTests(plain));
  }, 60_000);
  afterAll(async () => {
    cleanUp.forEach((remove) => remove());
    vi.unstubAllEnvs();
    await (await backend?.catch(() => undefined))?.stop();
  }, 60_000);

  beforeEach(async () => {
    await db.gitHostConnection.deleteMany();
    w = await createWorld(db);
    ideaUuid = await w.newIdea();
    Object.assign(host, { answers: new Map(), asked: [], during: async () => {} });
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const connect = (hostId = "forge", token = "secret-token") =>
    connections.setGitHostConnection({ ...w.person, workspaceAdmin: true } as AuthContext, hostId, { token }, new AbortController().signal);
  const connection = () => db.gitHostConnection.findFirstOrThrow({ where: { companyUuid: w.companyUuid } });
  const pass = (hostId = "forge") => checks.refreshChecks(w.companyUuid, hostId, new AbortController().signal);
  const repository = async (hostId: string, idea = ideaUuid) => {
    const key = { ideaUuid: idea, hostId, repoKey: "acme/web" };
    return db.ideaRepository.upsert({
      where: { ideaUuid_hostId_repoKey: key }, update: {},
      create: { ...key, companyUuid: w.companyUuid, repo: "acme/web", url: "u", addedByType: "user", addedByUuid: "x" },
    });
  };
  /** An open pull request that the host has answered for. Its newest commit is `sha(prNumber)`. */
  async function seed(prNumber: number, over: Partial<Prisma.IdeaBranchUncheckedCreateInput> = {}, { hostId = "forge", idea = ideaUuid } = {}) {
    return (await db.ideaBranch.create({ data: {
      companyUuid: w.companyUuid, repositoryUuid: (await repository(hostId, idea)).uuid, branch: "feat/a", prNumber, hostStatus: "open", hostReadAt: new Date(), headSha: sha(prNumber), ...over,
    } })).uuid;
  }
  const row = (uuid: string) => db.ideaBranch.findUniqueOrThrow({ where: { uuid } });
  const read = (minutesAgo: number, over: Partial<Prisma.IdeaBranchUncheckedCreateInput> = {}) =>
    ({ checksState: "passed", checksReadAt: new Date(Date.now() - minutesAgo * MINUTE), ...over });
  const failure = (code: GitHostFailure["code"], retryAt?: Date): GitHostFailure => ({ ok: false, code, message: code, retryAt });

  it("the timer stores the checks of the newest commit, with the names and links of failed ones", async () => {
    await connect();
    const uuid = await seed(7);
    const failed = [{ name: "build", url: "https://forge.test/build" }, { name: "lint", url: null }];
    host.answers.set(sha(7), { state: "failed", failed });
    expect(await refresh.runPullRequestRefresh()).toBe(true);
    expect(host.asked).toEqual([[sha(7)]]);
    expect(await row(uuid)).toMatchObject({ checksSha: sha(7), checksState: "failed", checksFailed: failed, checksError: null, checksReadAt: expect.any(Date) });
    expect(await connection()).toMatchObject({ lastError: null, missingPermissions: [] });
  });

  it("reads only open pull requests and drafts that the host could be asked about", async () => {
    await connect();
    for (const add of [
      () => seed(1), () => seed(2, { hostStatus: "draft" }), () => seed(3, { hostStatus: "approved" }), () => seed(4, { hostStatus: "merged" }), () => seed(5, { hostStatus: "closed" }),
      () => seed(6, { hostStatus: null, headSha: null }), () => seed(7, { hostError: "no_access" }), () => seed(8, {}, { hostId: "plain" }),
    ]) await add();
    await pass();
    expect(host.asked.map((shas) => shas.sort())).toEqual([[sha(1), sha(2), sha(3)]]);
  });

  it("reads only the pull requests of its own company", async () => {
    await connect();
    await seed(1);
    const other = await createWorld(db);
    const { uuid: repositoryUuid } = await db.ideaRepository.create({ data: {
      companyUuid: other.companyUuid, ideaUuid: await other.newIdea(), hostId: "forge", repoKey: "other/web", repo: "other/web", url: "u", addedByType: "user", addedByUuid: "x",
    } });
    const { uuid } = await db.ideaBranch.create({ data: { companyUuid: other.companyUuid, repositoryUuid, branch: "feat/a", prNumber: 2, hostStatus: "open", headSha: sha(2) } });
    await pass();
    expect(host.asked).toEqual([[sha(1)]]);
    expect(await row(uuid)).toMatchObject({ checksState: null, checksReadAt: null });
  });

  it("reads a finished result again after 30 minutes or for a new commit, and any other result in each pass", async () => {
    await connect();
    const records = [
      read(5, { checksSha: sha(1) }), read(5, { checksSha: sha(2), checksState: "failed" }), read(31, { checksSha: sha(3) }), read(5, { checksSha: "older" }),
      read(5, { checksSha: sha(5), checksState: "none" }), read(5, { checksSha: sha(6), checksState: "running" }), read(5, { checksSha: sha(7), checksError: "timeout" }),
    ];
    for (const [index, over] of records.entries()) await seed(index + 1, over);
    await pass();
    expect(host.asked.map((shas) => shas.sort())).toEqual([[sha(3), sha(4), sha(5), sha(6), sha(7)]]);
  });

  it("asks for at most 55 commits, those that waited longest first, and once for a commit that two ideas record", async () => {
    await connect();
    const { uuid: repositoryUuid } = await repository("forge");
    await db.ideaBranch.createMany({ data: Array.from({ length: 70 }, (_, index) => ({
      companyUuid: w.companyUuid, repositoryUuid, branch: "feat/a", prNumber: index + 1, hostStatus: "open", headSha: sha(index + 1),
      // 1 to 5 were never read; the higher the number, the longer ago the others were.
      ...(index >= 5 && read(index, { checksSha: sha(index + 1), checksState: "running" })),
    })) });
    const twin = await seed(1, {}, { idea: await w.newIdea() });
    await pass();
    expect(host.asked).toHaveLength(1);
    const expected = [1, 2, 3, 4, 5, ...Array.from({ length: 50 }, (_, index) => 70 - index)].map(sha);
    expect([...host.asked[0]].sort()).toEqual(expected.sort());
    expect(await row(twin)).toMatchObject({ checksState: "passed" });
    await pass();
    expect(host.asked[1].sort()).toEqual(Array.from({ length: 15 }, (_, index) => sha(index + 6)).sort());
  });

  it("without the permissions, the pull request is still read, and the connection names what is missing until it is granted", async () => {
    await connect();
    const uuid = await seed(1, { hostStatus: "draft" });
    host.answers.set(sha(1), { ok: false, code: "no_permission", message: "refused", missingPermissions: ["runs", "statuses"] });
    await refresh.runPullRequestRefresh();
    expect(await row(uuid)).toMatchObject({ hostStatus: "open", hostError: null, canMerge: true, checksState: null, checksError: "no_permission" });
    expect(await connection()).toMatchObject({ lastError: null, pausedUntil: null, missingPermissions: ["runs", "statuses"] });

    // One was granted. What it allows counts, and a finished result doesn't hide the other one.
    host.answers.set(sha(1), { state: "failed", failed: [{ name: "build", url: null }], missingPermissions: ["statuses"] });
    await pass();
    expect(await row(uuid)).toMatchObject({ checksState: "failed", checksFailed: [{ name: "build", url: null }], checksError: null });
    expect((await connection()).missingPermissions).toEqual(["statuses"]);

    host.answers.set(sha(1), {});
    await pass();
    expect((await connection()).missingPermissions).toEqual([]);
    await pass();
    expect(host.asked).toHaveLength(3);
  });

  it("a new token starts without missing permissions, and a pass that learns nothing keeps them", async () => {
    await connect();
    await seed(1);
    await db.gitHostConnection.updateMany({ data: { missingPermissions: ["runs"] } });
    host.answers.set(sha(1), failure("timeout"));
    await pass();
    expect((await connection()).missingPermissions).toEqual(["runs"]);
    await connect("forge", "another-token");
    expect((await connection()).missingPermissions).toEqual([]);
  });

  it("an error keeps the last result", async () => {
    await connect();
    const uuid = await seed(1, read(31, { checksSha: sha(1), checksState: "failed", checksFailed: [{ name: "build", url: null }] }));
    host.answers.set(sha(1), failure("upstream"));
    await pass();
    expect(await row(uuid)).toMatchObject({ checksSha: sha(1), checksState: "failed", checksFailed: [{ name: "build", url: null }], checksError: "upstream" });
  });

  it("a rate limit pauses only the checks", async () => {
    vi.useFakeTimers({ now: new Date(), toFake: ["Date"] });
    await connect();
    const uuid = await seed(1);
    host.answers.set(sha(1), failure("rate_limited", new Date(Date.now() + 10 * MINUTE)));
    await refresh.runPullRequestRefresh();
    expect(await row(uuid)).toMatchObject({ hostStatus: "open", hostError: null, checksError: "rate_limited", checksReadAt: null });
    expect(await connection()).toMatchObject({ lastError: null, pausedUntil: null });
    host.answers.clear();
    vi.setSystemTime(Date.now() + 9 * MINUTE);
    await refresh.runPullRequestRefresh();
    expect(host.asked).toHaveLength(1);
    expect((await row(uuid)).hostReadAt).toEqual(new Date());
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    await refresh.runPullRequestRefresh();
    expect(await row(uuid)).toMatchObject({ checksState: "passed", checksError: null });
  });

  it("drops the answer for a commit that is no longer the newest, or when the lock was lost", async () => {
    await connect();
    const uuid = await seed(1);
    host.during = async () => { await db.ideaBranch.update({ where: { uuid }, data: { headSha: sha(2) } }); };
    await pass();
    expect(await row(uuid)).toMatchObject({ checksSha: null, checksState: null, checksReadAt: null });
    const lost = new AbortController();
    host.during = async () => lost.abort();
    await checks.refreshChecks(w.companyUuid, "forge", lost.signal);
    expect(await row(uuid)).toMatchObject({ checksSha: null, checksReadAt: null });
  });

  it("updates open pages only when the checks changed", async () => {
    await connect();
    await seed(1);
    const updates = () => bus.emitChange.mock.calls.filter(([event]) => event.entityUuid === ideaUuid).length;
    host.answers.set(sha(1), { state: "running" });
    await pass();
    expect(updates()).toBe(1);
    await pass();
    expect(updates()).toBe(1);
    host.answers.set(sha(1), { state: "failed", failed: [{ name: "build", url: null }] });
    await pass();
    expect(updates()).toBe(2);
  });

  it("a host that can't report checks works without them", async () => {
    await connect("plain");
    const uuid = await seed(1, { hostStatus: "draft" }, { hostId: "plain" });
    expect(await refresh.runPullRequestRefresh()).toBe(true);
    expect(await row(uuid)).toMatchObject({ hostStatus: "open", checksState: null, checksError: null, checksReadAt: null });
    expect(await connection()).toMatchObject({ lastError: null, missingPermissions: [] });
  });

  // The number of requests does not depend on the database.
  it.runIf(embedded)("with 200 approved pull requests of a renamed repository whose checks never finish, an hour takes fewer than 2,500 REST requests", async () => {
    vi.useFakeTimers({ now: new Date(), toFake: ["Date"] });
    const requests = { rest: 0, graphql: 0 };
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (!url.endsWith("/graphql")) {
        requests.rest += 1;
        if (!url.includes("/repos/acme/renamed/")) return new Response(null, { status: 301 });
        const [, approved] = /\/pulls\/(\d+)\/reviews\/9$/.exec(url) ?? [];
        if (approved) return Response.json({ commit_id: sha(Number(approved)) });
        // Never a tag and never finished: the most requests that can be needed.
        return Response.json(url.includes("/actions/runs?")
          ? { workflow_runs: [{ repository: { id: 1 }, head_repository: { id: 1 }, workflow_id: 1, event: "push", run_number: 1, name: "Test", status: "in_progress", conclusion: null, html_url: "https://github.com/acme/web/actions/runs/1" }] }
          : { statuses: [] });
      }
      const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, number> };
      if (query.includes("viewer")) return Response.json({ data: { viewer: { login: "reader" } } });
      requests.graphql += 1;
      return Response.json({ data: Object.fromEntries(Object.entries(variables).filter(([name]) => name.startsWith("p")).map(([name, number]) => [`r${name.slice(1)}`, { pullRequest: {
        state: "OPEN", isDraft: false, mergedAt: null, additions: 1, deletions: 1, changedFiles: 1, headRefOid: sha(number), headRefName: "feat/a", mergeStateStatus: "CLEAN",
        mergeable: "MERGEABLE", repository: { nameWithOwner: "acme/renamed", isPrivate: true }, author: { login: "author" }, reviewDecision: "APPROVED",
        latestOpinionatedReviews: { nodes: [{ state: "APPROVED", submittedAt: "2026-12-24T10:00:00Z", fullDatabaseId: "9" }] }, reviews: { nodes: [] },
      } }])) });
    }));
    await connect("github", "github_pat_test");
    const { uuid: repositoryUuid } = await repository("github");
    await db.ideaBranch.createMany({ data: Array.from({ length: 200 }, (_, index) => ({ companyUuid: w.companyUuid, repositoryUuid, branch: "feat/a", prNumber: index + 1 })) });
    const passes = (60 * MINUTE) / refresh.REFRESH_INTERVAL_MS;
    for (let index = 0; index < passes; index++) {
      // The second whole tick shows that no approval is asked for again. After it, only the checks need REST requests.
      if (index < 2) expect(await refresh.runPullRequestRefresh()).toBe(true);
      else await pass("github");
      vi.setSystemTime(Date.now() + refresh.REFRESH_INTERVAL_MS);
    }
    // 20 passes with 55 commits, and one request for each approval.
    expect(requests).toEqual({ rest: 2_400, graphql: 16 });
    expect(await db.ideaBranch.count({ where: { repositoryUuid, checksState: "running", approvedSha: { equals: db.ideaBranch.fields.headSha } } })).toBe(200);
  }, 120_000);
});
