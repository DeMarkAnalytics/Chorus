import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logLines = vi.hoisted(() => [] as unknown[][]);
vi.mock("@/lib/logger", () => {
  const record = (...args: unknown[]) => { logLines.push(args); };
  const log = { info: record, warn: record, error: record, debug: record, child: () => log };
  return { default: log };
});

import { githubProvider as github, GITHUB_BATCH_SIZE, GITHUB_TIMEOUT_MS } from "../providers/github";
import type { PullRequestRef } from "../provider";

const TOKEN = "github_pat_SECRETvalue123";
const NOW = new Date("2026-12-25T12:00:00Z");
const fetchMock = vi.fn();
const ctx = () => ({ token: TOKEN, signal: new AbortController().signal });
const refs = (count: number): PullRequestRef[] => Array.from({ length: count }, (_, index) => ({ repo: "acme/app", number: index + 1 }));

const pr = (over: Record<string, unknown> = {}) => ({
  state: "OPEN", isDraft: false, mergedAt: null, additions: 10, deletions: 2, changedFiles: 3, headRefOid: "abc123", headRefName: "feat/x",
  mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE", repository: { nameWithOwner: "acme/app", isPrivate: true }, author: { login: "author" }, reviewDecision: "REVIEW_REQUIRED",
  latestOpinionatedReviews: { nodes: [] }, reviews: { nodes: [] }, ...over,
});
const reviews = (...states: string[]) => ({ nodes: states.map(state => ({ state, submittedAt: "2026-12-24T10:00:00Z", fullDatabaseId: null })) });
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const found = (...prs: unknown[]) => json({ data: Object.fromEntries(prs.map((item, index) => [`r${index}`, { pullRequest: item }])) });
const sent = (call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body) as { query: string; variables: Record<string, unknown> };

async function readOne(over: Record<string, unknown>) {
  fetchMock.mockResolvedValueOnce(found(pr(over)));
  const [result] = await github.readPullRequests(ctx(), refs(1));
  if (!result.ok) throw new Error(result.code);
  return result;
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  logLines.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("links", () => {
  const app = { repo: "Acme/app.js", url: "https://github.com/Acme/app.js" };

  it.each(["Acme/app.js", " Acme/app.js ", "https://github.com/Acme/app.js", "https://github.com/Acme/app.js/", "https://github.com/Acme/app.js.git", "github.com/Acme/app.js"])(
    "reads the repository %j", input => expect(github.parseRepository(input)).toEqual(app));

  it.each([
    "", "app", "a/b/c", "github.com/Acme", "gitlab.com/Acme/app", "/app", "Acme/", "Acme/..", "Acme/a b", "-acme/app", "http://github.com/Acme/app", "https://gitlab.com/Acme/app",
    "https://github.com.evil.test/Acme/app", "https://evil.test/github.com/Acme/app", "https://user:pw@github.com/Acme/app", "https://github.com:8443/Acme/app",
    "https://api.github.com/Acme/app", "git@github.com:Acme/app.git", "https://github.com/Acme/app/pull/1", "https://github.com/Acme/a%2Fb", "https://",
  ])("refuses the repository %j", input => expect(github.parseRepository(input)).toBeNull());

  it.each(["https://github.com/Acme/app.js/pull/12", "https://github.com/Acme/app.js/pull/12/files", "https://github.com/Acme/app.js/pull/12?w=1#x",
    "github.com/Acme/app.js/pull/12", " GitHub.com/Acme/app.js/pull/12/files "])(
    "reads the PR link %j", input => expect(github.parsePullRequestUrl(input)).toEqual({ repo: "Acme/app.js", number: 12, url: "https://github.com/Acme/app.js/pull/12" }));

  it.each([
    "Acme/app/pull/12", "https://github.com/Acme/app", "https://github.com/Acme/app/pull/0", "https://github.com/Acme/app/pull/x", "https://github.com/Acme/app/issues/12",
    "https://github.com/Acme/app/pull/2147483648", "https://gitlab.com/Acme/app/pull/12", "http://github.com/Acme/app/pull/12", "https://github.com.evil.test/Acme/app/pull/12",
    "https://user@github.com/Acme/app/pull/12", "gitlab.com/Acme/app/pull/12", "github.com.evil.test/Acme/app/pull/12", "evil.test/github.com/Acme/app/pull/12",
    "user@github.com/Acme/app/pull/12", "github.com:8443/Acme/app/pull/12", "www.github.com/Acme/app/pull/12", "//github.com/Acme/app/pull/12",
    "github.com/Acme/app", "github.com/Acme/app/pull/x", "github.com/Acme/app/issues/12", "github.com/https://github.com/Acme/app/pull/12",
  ])("refuses the PR link %j", input => expect(github.parsePullRequestUrl(input)).toBeNull());

  it("escapes a branch name but keeps its slashes", () => {
    expect(github.branchUrl("Acme/app", "idea/a#b?c")).toBe("https://github.com/Acme/app/tree/idea/a%23b%3Fc");
  });
});

describe("help", () => {
  it("links to the section about adding a permission", () => {
    const [file, anchor] = github.permissionsHelpUrl!.split("/docs/")[1].split("#");
    const headings = [...readFileSync(path.resolve(__dirname, "../../../../docs", file), "utf8").matchAll(/^#+ (.+)$/gm)].map(([, title]) => title);
    expect(headings.map((title) => title.toLowerCase().replaceAll(" ", "-"))).toContain(anchor);
  });
});

describe("token shape", () => {
  it("accepts a fine-grained token", () => expect(github.validateToken(TOKEN)).toEqual({ ok: true }));

  it.each(["ghp_classic", "gho_oauth", "", "github_pat_", "github_pat_a b", "github_pat_a\nb", `x${TOKEN}`])("refuses %j and gives the reason without the token", token => {
    const result = github.validateToken(token);
    expect(result).toEqual({ ok: false, error: expect.stringContaining("fine-grained") });
    if (token) expect(JSON.stringify(result)).not.toContain(JSON.stringify(token).slice(1, -1) === "github_pat_" ? "github_pat_\"" : token);
  });
});

describe("requests", () => {
  it("go only to the fixed address, without following redirects, with input as variables", async () => {
    fetchMock.mockResolvedValueOnce(found(pr(), pr()));
    await github.readPullRequests(ctx(), [{ repo: "acme/app", number: 7 }, { repo: "other/lib.js", number: 8 }]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.github.com/graphql");
    expect(init).toMatchObject({ method: "POST", redirect: "manual", headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(sent().variables).toEqual({ o0: "acme", n0: "app", p0: 7, o1: "other", n1: "lib.js", p1: 8 });
    expect(sent().query).not.toMatch(/acme|lib\.js|mutation/);
  });

  it("treats a redirect as an unexpected answer and sends nothing more", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://evil.test/graphql" } }));
    expect(await github.checkConnection(ctx())).toMatchObject({ ok: false, code: "upstream" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not send a reference that is not a repository on this host", async () => {
    fetchMock.mockResolvedValueOnce(json({ data: { r1: { pullRequest: pr() } } }));
    const results = await github.readPullRequests(ctx(), [{ repo: 'a") { x } #', number: 1 }, { repo: "acme/app", number: 2 }, { repo: "acme/app", number: 1.5 }]);
    expect(results.map(result => result.ok || result.code)).toEqual(["no_access", true, "no_access"]);
    expect(sent().variables).toEqual({ o1: "acme", n1: "app", p1: 2 });
    fetchMock.mockClear();
    expect(await github.readPullRequests(ctx(), [{ repo: "nope", number: 1 }])).toMatchObject([{ code: "no_access" }]);
    expect(await github.readPullRequests(ctx(), [])).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("reading pull requests", () => {
  it("reads 25 in one request and returns them in order", async () => {
    fetchMock.mockResolvedValueOnce(found(...refs(25).map(({ number }) => pr({ additions: number }))));
    const results = await github.readPullRequests(ctx(), refs(25));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(results.map(result => result.ok && result.additions)).toEqual(refs(25).map(({ number }) => number));
  });

  it("splits more than 25 into several requests", async () => {
    fetchMock.mockResolvedValueOnce(found(...refs(25).map(() => pr()))).mockResolvedValueOnce(found(pr({ additions: 99 })));
    const results = await github.readPullRequests(ctx(), refs(GITHUB_BATCH_SIZE + 1));
    expect(sent(1).variables).toEqual({ o0: "acme", n0: "app", p0: 26 });
    expect(results).toHaveLength(26);
    expect(results[25]).toMatchObject({ ok: true, additions: 99 });
  });

  it.each([["auth", () => json({ message: "Bad credentials" }, 401)], ["rate_limited", () => json({}, 429)]])(
    "stops after %s and gives that result to every PR that is left", async (code, answer) => {
      fetchMock.mockResolvedValueOnce(answer());
      const results = await github.readPullRequests(ctx(), refs(120));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(results).toHaveLength(120);
      expect(results.every(result => !result.ok && result.code === code)).toBe(true);
    });

  it("goes on with the next request after another failure", async () => {
    fetchMock.mockResolvedValueOnce(json({}, 502)).mockResolvedValueOnce(found(pr()));
    const results = await github.readPullRequests(ctx(), refs(26));
    expect(results[24]).toMatchObject({ ok: false, code: "upstream" });
    expect(results[25]).toMatchObject({ ok: true });
  });

  it("maps every fact", async () => {
    expect(await readOne({ state: "MERGED", mergedAt: "2026-12-24T10:00:00Z", mergeStateStatus: "UNKNOWN", mergeable: "UNKNOWN" })).toEqual({
      ok: true, status: "merged", headBranch: "feat/x", headSha: "abc123", additions: 10, deletions: 2, changedFiles: 3, mergedAt: new Date("2026-12-24T10:00:00Z"), canMerge: false,
      hasConflict: null, changesRequested: false, approvedSha: null, reviews: [],
    });
  });

  it.each([
    ["merged", { state: "MERGED", reviewDecision: "APPROVED" }],
    ["closed", { state: "CLOSED", isDraft: true }],
    ["draft", { isDraft: true, reviewDecision: "APPROVED" }],
    ["approved", { reviewDecision: "APPROVED" }],
    ["open", { reviewDecision: "REVIEW_REQUIRED", latestOpinionatedReviews: reviews("APPROVED") }],
    ["open", { reviewDecision: "CHANGES_REQUESTED" }],
    // No review is required: the reviews decide.
    ["approved", { reviewDecision: null, latestOpinionatedReviews: reviews("DISMISSED", "APPROVED") }],
    ["open", { reviewDecision: null, latestOpinionatedReviews: reviews("APPROVED", "CHANGES_REQUESTED") }],
    ["open", { reviewDecision: null }],
    ["open", { reviewDecision: null, latestOpinionatedReviews: null }],
  ])("gives the status %s for %j", async (status, over) => expect((await readOne(over)).status).toBe(status));

  it.each([
    ["CLEAN", true], ["HAS_HOOKS", true], ["UNSTABLE", true], ["UNKNOWN", null], ["DIRTY", false], ["BLOCKED", false], ["BEHIND", false], ["DRAFT", false], ["NEW_STATE", false],
  ])("gives canMerge for %s as %s", async (mergeStateStatus, expected) => expect((await readOne({ mergeStateStatus })).canMerge).toBe(expected));

  it.each([{ isDraft: true }, { state: "MERGED" }, { state: "CLOSED" }])("never says that %j can be merged", async over => {
    expect((await readOne({ ...over, mergeStateStatus: "CLEAN" })).canMerge).toBe(false);
    expect((await readOne({ ...over, mergeStateStatus: "UNKNOWN" })).canMerge).toBe(false);
  });

  it("reads the others when a repository or PR is missing or not allowed", async () => {
    fetchMock.mockResolvedValueOnce(json({
      data: { r0: null, r1: { pullRequest: pr() }, r2: { pullRequest: null }, r3: { pullRequest: null }, r4: { pullRequest: pr({ state: "ODD" }) } },
      errors: [
        { type: "NOT_FOUND", path: ["r0"], message: "Could not resolve to a Repository" },
        { type: "NOT_FOUND", path: ["r2", "pullRequest"], message: "Could not resolve to a PullRequest" },
        { type: "FORBIDDEN", path: ["r3", "pullRequest"], message: "Resource not accessible by personal access token" },
      ],
    }));
    const results = await github.readPullRequests(ctx(), refs(5));
    expect(results.map(result => result.ok || result.code)).toEqual(["no_access", true, "no_access", "no_access", "upstream"]);
  });

  it("does not trust a PR when one of its fields was refused", async () => {
    // reviewDecision is null here because it was refused, not because no review is required.
    fetchMock.mockResolvedValueOnce(json({
      data: { r0: { pullRequest: pr({ reviewDecision: null, latestOpinionatedReviews: reviews("APPROVED") }) }, r1: { pullRequest: pr() } },
      errors: [{ type: "FORBIDDEN", path: ["r0", "pullRequest", "reviewDecision"] }, { type: "INTERNAL", path: ["r1", "pullRequest", "mergeStateStatus"] }],
    }));
    expect((await github.readPullRequests(ctx(), refs(2))).map(result => result.ok || result.code)).toEqual(["no_access", "upstream"]);
  });

  it.each([
    ["path", { type: "INTERNAL", message: "Something failed", path: null }],
    ["type", { type: null, message: "Something failed", path: ["r1", "pullRequest"] }],
    ["message", { type: "INTERNAL", message: null, path: ["r1", "pullRequest"] }],
  ])("reads the other PRs when an error has null as its %s", async (_, error) => {
    fetchMock.mockResolvedValueOnce(json({ data: { r0: { pullRequest: pr() }, r1: { pullRequest: null } }, errors: [error] }));
    const [first, second] = await github.readPullRequests(ctx(), refs(2));
    expect(first).toMatchObject({ ok: true, status: "open" });
    expect(second).toMatchObject({ ok: false, code: "upstream" });
  });

  it("keeps what was read when GitHub stops the query half way", async () => {
    fetchMock.mockResolvedValueOnce(json({ data: { r0: { pullRequest: pr() }, r1: null }, errors: [{ type: "RESOURCE_LIMITS_EXCEEDED", message: "Resource limits" }] }));
    expect((await github.readPullRequests(ctx(), refs(2))).map(result => result.ok || result.code)).toEqual([true, "upstream"]);
    fetchMock.mockResolvedValueOnce(json({ data: null, errors: [{ type: "FORBIDDEN", message: "Forbidden for this token" }] }));
    expect(await github.readPullRequests(ctx(), refs(1))).toMatchObject([{ code: "no_access" }]);
  });
});

describe("reviews and conflicts", () => {
  // Each approval has an ID of its own, because the commit of one is remembered.
  let nextId = 100;
  const commits = new Map<string, string | null>();
  const opinion = (state: string, oid: string | null, submittedAt = "2026-12-24T10:00:00Z") => {
    const fullDatabaseId = String(nextId++);
    commits.set(fullDatabaseId, oid);
    return { state, submittedAt, fullDatabaseId };
  };
  const answerReviews = (reply = (id: string) => json({ commit_id: commits.get(id) })) =>
    fetchMock.mockImplementation(async (url: string) => reply(/^https:\/\/api\.github\.com\/repos\/acme\/app\/pulls\/\d+\/reviews\/(\d+)$/.exec(url)![1]));
  const review = (over: Record<string, unknown> = {}) => ({
    id: "r1", state: "COMMENTED", submittedAt: "2026-12-24T10:00:00Z", url: "https://github.com/acme/app/pull/1#pullrequestreview-1", body: "Please rename it", author: { login: "reviewer" }, comments: { totalCount: 0 }, ...over,
  });

  it.each([["CONFLICTING", true], ["MERGEABLE", false], ["UNKNOWN", null]])("reads %s as hasConflict %s", async (mergeable, expected) =>
    expect((await readOne({ mergeable })).hasConflict).toBe(expected));

  it.each<[string, boolean, Record<string, unknown>]>([
    ["the host's decision", true, { reviewDecision: "CHANGES_REQUESTED" }],
    ["one of two reviewers, without a required review", true, { reviewDecision: null, latestOpinionatedReviews: { nodes: [opinion("APPROVED", "abc123"), opinion("CHANGES_REQUESTED", "abc123")] } }],
    ["a dismissed review", false, { reviewDecision: null, latestOpinionatedReviews: { nodes: [opinion("DISMISSED", "abc123")] } }],
  ])("finds requested changes by %s: %s", async (_name, expected, over) => expect((await readOne(over)).changesRequested).toBe(expected));

  it.each<[string, string | null, string | null, unknown[]]>([
    ["the newest commit, also when an older one was approved later", "abc123", "APPROVED", [opinion("APPROVED", "old", "2026-12-24T12:00:00Z"), opinion("APPROVED", "abc123")]],
    ["the commit of the latest approval", "old2", "APPROVED", [opinion("APPROVED", "old1"), opinion("APPROVED", "old2", "2026-12-24T12:00:00Z")]],
    ["an approval while another reviewer requests changes", "abc123", "CHANGES_REQUESTED", [opinion("APPROVED", "abc123"), opinion("CHANGES_REQUESTED", "abc123")]],
    ["an approval without a required review", "abc123", null, [opinion("APPROVED", "abc123")]],
    ["nothing while more approvals are required", null, "REVIEW_REQUIRED", [opinion("APPROVED", "abc123")]],
    ["nothing for a dismissed approval", null, null, [opinion("DISMISSED", "abc123")]],
    ["nothing when the commit is gone", null, "APPROVED", [opinion("APPROVED", null)]],
  ])("gives as approved commit %s", async (_name, expected, reviewDecision, nodes) => {
    answerReviews();
    expect((await readOne({ reviewDecision, latestOpinionatedReviews: { nodes } })).approvedSha).toBe(expected);
  });

  it("asks for the commit of an approval once, with the token, and not for a finished pull request", async () => {
    answerReviews();
    const over = { reviewDecision: "APPROVED", latestOpinionatedReviews: { nodes: [opinion("APPROVED", "abc123")] } };
    expect((await readOne({ ...over, state: "MERGED" })).approvedSha).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await readOne(over)).approvedSha).toBe("abc123");
    expect((await readOne({ ...over, headRefOid: "newer" })).approvedSha).toBe("abc123");
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[2]).toMatchObject([`https://api.github.com/repos/acme/app/pulls/1/reviews/${nextId - 1}`, { redirect: "manual", headers: { Authorization: `Bearer ${TOKEN}` } }]);
  });

  it.each<[string, () => Response, number]>([
    ["a server error", () => json({}, 502), 3], ["a refusal", () => json({ message: "Resource not accessible by personal access token" }, 403), 3],
    ["a rate limit, which stops the other questions", () => json({}, 429), 1],
  ])("still reads the pull requests when an approval can't be read: %s", async (_name, reply, questions) => {
    const nodes = [opinion("APPROVED", "abc123"), opinion("APPROVED", "abc123"), opinion("APPROVED", "abc123")];
    answerReviews(reply);
    expect(await readOne({ reviewDecision: "APPROVED", latestOpinionatedReviews: { nodes } })).toMatchObject({ ok: true, status: "approved", approvedSha: undefined });
    expect(fetchMock).toHaveBeenCalledTimes(1 + questions);
    // After the longest wait of these answers.
    vi.setSystemTime(NOW.getTime() + 61_000);
    answerReviews();
    expect((await readOne({ reviewDecision: "APPROVED", latestOpinionatedReviews: { nodes } })).approvedSha).toBe("abc123");
  });

  it("doesn't fall back to an older approval when the newest one can't be read", async () => {
    const [older, newest] = [opinion("APPROVED", "old"), opinion("APPROVED", "abc123", "2026-12-24T12:00:00Z")];
    const over = { reviewDecision: "APPROVED", latestOpinionatedReviews: { nodes: [older, newest] } };
    answerReviews(id => (id === newest.fullDatabaseId ? json({}, 502) : json({ commit_id: commits.get(id) })));
    expect((await readOne(over)).approvedSha).toBeUndefined();
    // The older one is enough when it covers the newest commit.
    expect((await readOne({ ...over, headRefOid: "old" })).approvedSha).toBe("old");
    answerReviews();
    expect((await readOne(over)).approvedSha).toBe("abc123");
  });

  it("gives an approval without an ID as unknown, unless another one covers the newest commit", async () => {
    answerReviews();
    const unknown = { ...opinion("APPROVED", null), fullDatabaseId: null };
    const read = (...nodes: unknown[]) => readOne({ reviewDecision: "APPROVED", latestOpinionatedReviews: { nodes } });
    expect((await read(unknown)).approvedSha).toBeUndefined();
    expect((await read(unknown, opinion("APPROVED", "old"))).approvedSha).toBeUndefined();
    expect((await read(unknown, opinion("APPROVED", "abc123"))).approvedSha).toBe("abc123");
  });

  it("asks for the commit of an approval under the current name of a renamed repository", async () => {
    const approval = opinion("APPROVED", "abc123");
    fetchMock.mockImplementation(async (url: string) => (url.includes("/repos/acme-two/app-two/") ? json({ commit_id: "abc123" }) : new Response(null, { status: 301 })));
    expect((await readOne({ repository: { nameWithOwner: "acme-two/app-two", isPrivate: true }, reviewDecision: "APPROVED", latestOpinionatedReviews: { nodes: [approval] } })).approvedSha).toBe("abc123");
    expect(fetchMock.mock.calls.slice(1).map(([url]) => url)).toEqual([`https://api.github.com/repos/acme-two/app-two/pulls/1/reviews/${approval.fullDatabaseId}`]);
  });

  it("at a rate limit, sends few questions and no more until the time that GitHub gives", async () => {
    const own = { ...ctx(), token: "github_pat_limited" };
    const approved = () => found(...refs(25).map(() => pr({ reviewDecision: "APPROVED", latestOpinionatedReviews: { nodes: [opinion("APPROVED", "abc123")] } })));
    const isLimited = { value: true };
    let questions = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/graphql")) return approved();
      questions += 1;
      return isLimited.value ? json({}, 429, { "retry-after": "900" }) : json({ commit_id: "abc123", workflow_runs: [], statuses: [] });
    });
    const read = async (token = own) => (await github.readPullRequests(token, refs(25))).map(result => result.ok && result.approvedSha);
    expect(await read()).toEqual(Array(25).fill(undefined));
    expect(questions).toBe(5);
    isLimited.value = false;
    vi.setSystemTime(NOW.getTime() + 899_000);
    expect(await read()).toEqual(Array(25).fill(undefined));
    expect(await github.readChecks!(own, [{ repo: "acme/app", sha: "a".repeat(40) }])).toMatchObject([{ code: "rate_limited", retryAt: new Date(NOW.getTime() + 900_000) }]);
    expect(questions).toBe(5);
    // Another token has a limit of its own.
    expect(await read({ ...own, token: "github_pat_free" })).toEqual(Array(25).fill("abc123"));
    vi.setSystemTime(NOW.getTime() + 901_000);
    expect(await read()).toEqual(Array(25).fill("abc123"));
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ["GitHub doesn't answer in time", () => Promise.reject(new DOMException("slow", "TimeoutError"))],
    ["the time of a rate limit is already over", () => json({}, 429, { "retry-after": "0" })],
  ])("stops asking for approvals in all batches of a read when %s", async (_name, reply) => {
    const count = GITHUB_BATCH_SIZE + 5;
    let questions = 0;
    fetchMock.mockImplementation(async (url: string, init: { body?: string }) => {
      if (!url.endsWith("/graphql")) {
        questions += 1;
        return reply();
      }
      const asked = Object.keys(JSON.parse(init.body!).variables).filter(name => name.startsWith("p")).length;
      return found(...refs(asked).map(() => pr({ reviewDecision: "APPROVED", latestOpinionatedReviews: { nodes: [opinion("APPROVED", "abc123")] } })));
    });
    const results = await github.readPullRequests(ctx(), refs(count));
    expect(results.map(result => result.ok && [result.status, result.approvedSha])).toEqual(Array(count).fill(["approved", undefined]));
    expect(questions).toBe(5);
  });

  it("leaves out the author's own reviews and gives the others newest first", async () => {
    const { reviews } = await readOne({ reviews: { nodes: [
      review(), review({ id: "own", author: { login: "author" } }), null, review({ id: "odd", state: "PENDING", submittedAt: null }),
      review({ id: "r2", state: "APPROVED", submittedAt: "2026-12-24T12:00:00Z", author: null, body: "" }),
      review({ id: "r3", state: "CHANGES_REQUESTED", submittedAt: "2026-12-24T11:00:00Z" }),
    ] } });
    expect(reviews.map(({ id, state, author }) => [id, state, author])).toEqual([["r2", "approved", null], ["r3", "changes_requested", "reviewer"], ["r1", "commented", "reviewer"]]);
    expect(reviews[2]).toEqual({
      id: "r1", author: "reviewer", state: "commented", hasComments: true, submittedAt: new Date("2026-12-24T10:00:00Z"), url: "https://github.com/acme/app/pull/1#pullrequestreview-1",
    });
  });

  describe("in a public repository", () => {
    const node = (id: string, authorCanPushToRepository: boolean, type = "User") => ({ id, authorCanPushToRepository, author: { __typename: type } });
    const PUBLIC = { repository: { nameWithOwner: "acme/app", isPrivate: false } };
    const read = async (over: Record<string, unknown>, { w0, errors }: { w0: unknown; errors: unknown[] }) => {
      fetchMock.mockResolvedValueOnce(json({ data: { r0: { pullRequest: pr(over) }, w0 }, errors }));
      return (await github.readPullRequests(ctx(), refs(1)))[0];
    };

    it("only the reviews of people with write access and of apps count", async () => {
      const nodes = ["stranger", "writer", "app", "gone"].map((id) => review({ id, state: "CHANGES_REQUESTED", author: id === "gone" ? null : { login: id } }));
      const w0 = { pullRequest: { reviews: { nodes: [node("stranger", false), node("writer", true), null, node("app", false, "Bot"), { ...node("gone", false), author: null }] } } };
      fetchMock.mockResolvedValueOnce(json({ data: { r0: { pullRequest: pr({ ...PUBLIC, reviews: { nodes } }) }, w0 } }));
      const [result] = await github.readPullRequests(ctx(), refs(1));
      expect(result.ok && result.reviews.map(({ id }) => id)).toEqual(["writer", "app"]);
      // Both questions must be about the same reviews.
      expect(sent().query.match(/ reviews\((.*?)\)/g)).toEqual(Array(2).fill(" reviews(last: 50, states: [APPROVED, CHANGES_REQUESTED, COMMENTED])"));
    });

    it.each<[string, unknown, (string | number)[]]>([
      ["no answer", undefined, ["w0", "pullRequest", "reviews"]], ["no reviews", { pullRequest: { reviews: null } }, ["w0", "pullRequest", "reviews"]],
      ["one review without an answer", { pullRequest: { reviews: { nodes: [null, node("r2", true)] } } }, ["w0", "pullRequest", "reviews", "nodes", 0, "authorCanPushToRepository"]],
    ])("an open one isn't read when the host doesn't say who can write (%s), and everything else is", async (_name, w0, path) => {
      const refused = { w0, errors: [{ type: "FORBIDDEN", path, message: "Resource not accessible by personal access token" }] };
      const nodes = [review(), review({ id: "r2" })];
      expect(await read({ ...PUBLIC, reviews: { nodes } }, refused)).toMatchObject({ ok: false, code: "upstream" });
      expect(await read({ ...PUBLIC, state: "MERGED", mergedAt: "2026-12-24T10:00:00Z", reviews: { nodes } }, refused)).toMatchObject({ ok: true, status: "merged", reviews: [] });
      expect(await read({ reviews: { nodes } }, refused)).toMatchObject({ ok: true, reviews: [{ id: "r1" }, { id: "r2" }] });
    });
  });

  it.each([["a text", "Looks wrong", 0, true], ["a comment on a line", "", 1, true], ["neither", " \n", 0, false]])(
    "knows whether a review has comments: %s", async (_name, body, totalCount, expected) => {
      const { reviews } = await readOne({ reviews: { nodes: [review({ body, comments: { totalCount } })] } });
      expect(reviews.map(({ hasComments }) => hasComments)).toEqual([expected]);
      expect(JSON.stringify(reviews)).not.toContain("Looks wrong");
    });

  it("keeps the newest 20", async () => {
    const nodes = Array.from({ length: 30 }, (_, index) => review({ id: `r${index}`, submittedAt: new Date(NOW.getTime() + index * 1000).toISOString() }));
    const { reviews } = await readOne({ reviews: { nodes } });
    expect(reviews.map(({ id }) => id)).toEqual(Array.from({ length: 20 }, (_, index) => `r${29 - index}`));
  });
});

describe("checks", () => {
  let nextSha = 0;
  // A commit of its own for each test, because answers are remembered.
  const commit = () => ({ repo: "acme/app", sha: (++nextSha).toString(16).padStart(40, "0") });
  const run = (over: Record<string, unknown> = {}) => ({
    workflow_id: 1, event: "push", run_number: 1, name: "Test", status: "completed", conclusion: "success", html_url: "https://github.com/acme/app/actions/runs/1", repository: { id: 1 }, head_repository: { id: 1 }, ...over,
  });
  const status = (over: Record<string, unknown> = {}) => ({ context: "deploy", state: "success", target_url: "https://ci.test/1", ...over });
  const noStatuses = () => json({ state: "pending", total_count: 0, statuses: [] });
  const refused = () => json({ message: "Resource not accessible by personal access token" }, 403, { "x-ratelimit-remaining": "4999" });
  type Reply = () => Response | Promise<Response>;
  const answer = (runs: Reply, statuses: Reply) => fetchMock.mockImplementation(async (url: string) => (url.includes("/actions/runs?") ? runs() : statuses()));
  const read = async (runs: unknown[], statuses: unknown[] = []) => {
    answer(() => json({ total_count: runs.length, workflow_runs: runs }), () => json({ state: "pending", total_count: statuses.length, statuses }));
    return (await github.readChecks!(ctx(), [commit()]))[0];
  };

  it("asks for the runs and the statuses of the commit, with the token and without following redirects", async () => {
    answer(() => json({ workflow_runs: [] }), noStatuses);
    const ref = commit();
    await github.readChecks!(ctx(), [ref]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `https://api.github.com/repos/acme/app/actions/runs?head_sha=${ref.sha}&per_page=100&exclude_pull_requests=true`,
      `https://api.github.com/repos/acme/app/commits/${ref.sha}/status?per_page=100`,
    ]);
    for (const [, init] of fetchMock.mock.calls) expect(init).toMatchObject({ redirect: "manual", headers: { Authorization: `Bearer ${TOKEN}` } });
  });

  it("a run of a fork with the same commit never replaces the repository's own one of the same workflow and event", async () => {
    const fork = { run_number: 9, head_repository: { id: 2 } };
    const waits = run({ ...fork, conclusion: "action_required" }), fails = run({ ...fork, conclusion: "failure" });
    for (const order of [[waits, run({ conclusion: "failure" })], [run({ conclusion: "failure" }), waits]]) expect(await read(order)).toMatchObject({ state: "failed" });
    for (const order of [[fails, run()], [run(), fails]]) expect(await read(order)).toMatchObject({ state: "passed", failed: [] });
  });

  it("the failed run of a pull request from a fork counts next to runs that GitHub gives to the repository", async () => {
    for (const head_repository of [{ id: 2 }, null]) {
      const failed = run({ event: "pull_request", head_repository, conclusion: "failure" });
      expect(await read([failed, run({ workflow_id: 2, event: "dynamic" }), run({ event: "pull_request_review" })])).toMatchObject({ state: "failed", failed: [{ name: "Test" }] });
    }
  });

  it("asks under the current name of a renamed repository, until the old name belongs to another one", async () => {
    const ref = { ...commit(), repo: "Acme/Old" };
    const readPullRequest = async (nameWithOwner: string) => {
      fetchMock.mockResolvedValueOnce(found(pr({ repository: { nameWithOwner, isPrivate: true } })));
      await github.readPullRequests(ctx(), [{ repo: "acme/old", number: 1 }]);
    };
    const askedFor = async () => {
      fetchMock.mockReset().mockImplementation(async (url: string) => (url.includes("/actions/runs?") ? json({ workflow_runs: [run()] }) : noStatuses()));
      expect(await github.readChecks!(ctx(), [ref])).toMatchObject([{ ok: true, state: "passed" }]);
      return fetchMock.mock.calls.map(([url]) => url.split("/").slice(4, 6).join("/"));
    };
    await readPullRequest("acme/new");
    expect(await askedFor()).toEqual(["acme/new", "acme/new"]);
    await readPullRequest("acme/old");
    expect(await askedFor()).toEqual(["Acme/Old", "Acme/Old"]);
  });

  it.each([{ repo: "acme/app/x", sha: "a".repeat(40) }, { repo: "acme/app", sha: "main" }, { repo: "acme/app", sha: `${"a".repeat(40)}?x` }])("sends nothing for %j", async ref => {
    expect(await github.readChecks!(ctx(), [ref])).toMatchObject([{ ok: false, code: "no_access" }]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each<[string, string, unknown[], unknown[]]>([
    ["no run and no status", "none", [], []],
    ["everything passed", "passed", [run()], [status()]],
    ["a skipped, a neutral and a cancelled run", "passed", [run({ conclusion: "skipped" }), run({ workflow_id: 2, conclusion: "neutral" }), run({ workflow_id: 3, conclusion: "cancelled" })], []],
    ["a run that is queued", "running", [run(), run({ workflow_id: 2, status: "queued", conclusion: null })], []],
    ["a run that a person has to allow", "running", [run({ conclusion: "action_required" })], []],
    ["a pending status", "running", [run()], [status({ state: "pending" })]],
    ["a failed run", "failed", [run({ conclusion: "failure" })], []],
    ["a run that took too long", "failed", [run({ conclusion: "timed_out" })], []],
    ["a run that could not start", "failed", [run({ conclusion: "startup_failure" })], []],
    ["a failed status", "failed", [], [status({ state: "failure" })]],
    ["a status with an error, while a run goes on", "failed", [run({ status: "in_progress", conclusion: null })], [status({ state: "error" })]],
    ["an older failure of the same workflow", "passed", [run({ run_number: 1, conclusion: "failure" }), run({ run_number: 2 })], []],
    ["an older failure that comes after the newer run", "passed", [run({ run_number: 2 }), run({ run_number: 1, conclusion: "failure" })], []],
    ["a failure for another event", "failed", [run({ run_number: 1, event: "pull_request", conclusion: "failure" }), run({ run_number: 2 })], []],
  ])("%s: %s", async (_name, state, runs, statuses) => expect(await read(runs, statuses)).toMatchObject({ ok: true, state, missingPermissions: [] }));

  it("names the failed checks with their links, but only links to web pages", async () => {
    expect(await read([run({ name: "Build", conclusion: "failure" }), run({ workflow_id: 2, name: null, conclusion: "failure" })],
      [status({ context: "lint", state: "failure" }), status({ context: "odd", state: "error", target_url: "javascript:alert(1)" }), status({ context: "bare", state: "error", target_url: null })])).toMatchObject({
      failed: [
        { name: "Build", url: "https://github.com/acme/app/actions/runs/1" }, { name: "Workflow", url: "https://github.com/acme/app/actions/runs/1" },
        { name: "lint", url: "https://ci.test/1" }, { name: "odd", url: null }, { name: "bare", url: null },
      ],
    });
    // The message and the page say how many failed.
    const many = await read(Array.from({ length: 30 }, (_, index) => run({ workflow_id: index, conclusion: "failure" })));
    expect(many.ok && many.failed).toHaveLength(30);
  });

  describe("when a permission is missing", () => {
    it("the other one still counts", async () => {
      answer(() => refused(), () => json({ state: "failure", statuses: [status({ state: "failure" })] }));
      expect(await github.readChecks!(ctx(), [commit()])).toEqual([{ ok: true, state: "failed", failed: [{ name: "deploy", url: "https://ci.test/1" }], missingPermissions: ["actions"] }]);
      answer(() => json({ workflow_runs: [run()] }), () => refused());
      expect(await github.readChecks!(ctx(), [commit()])).toEqual([{ ok: true, state: "passed", failed: [], missingPermissions: ["commit_statuses"] }]);
    });

    it("both together are a failure that names both", async () => {
      answer(() => refused(), () => refused());
      expect(await github.readChecks!(ctx(), [commit()])).toEqual([{ ok: false, code: "no_permission", message: expect.any(String), missingPermissions: ["actions", "commit_statuses"] }]);
    });
  });

  it.each<[string, Reply]>([
    ["rate_limited", () => json({ message: "API rate limit exceeded" }, 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(NOW.getTime() / 1000 + 900) })],
    ["auth", () => json({ message: "Bad credentials" }, 401)],
  ])("stops after %s and gives that result to every commit that is left", async (code, reply) => {
    answer(reply, noStatuses);
    // A token of its own, because a rate limit is remembered.
    const results = await github.readChecks!({ ...ctx(), token: `github_pat_${code}` }, Array.from({ length: 30 }, commit));
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(10);
    expect(results).toHaveLength(30);
    expect(results.every(result => !result.ok && result.code === code)).toBe(true);
  });

  it.each<[string, string, Reply]>([
    ["upstream", "a server error", () => json({}, 502)], ["upstream", "an odd body", () => json({ statuses: 1 })], ["upstream", "a redirect", () => new Response(null, { status: 302 })],
    ["no_access", "a repository that is gone", () => json({ message: "Not Found" }, 404)], ["timeout", "no answer in time", () => Promise.reject(new DOMException("slow", "TimeoutError"))],
  ])("gives %s for %s, and reads the next commit", async (code, _name, reply) => {
    const [first, second] = [commit(), commit()];
    fetchMock.mockImplementation(async (url: string) => (url.includes("/actions/runs?") ? json({ workflow_runs: [run()] }) : url.includes(first.sha) ? reply() : noStatuses()));
    expect(await github.readChecks!(ctx(), [first, second])).toMatchObject([{ ok: false, code }, { ok: true, state: "passed" }]);
  });

  it("asks again with the tag of the last answer, and an unchanged answer gives the same result", async () => {
    const ref = commit();
    answer(() => json({ workflow_runs: [run({ conclusion: "failure" })] }, 200, { etag: 'W/"runs"' }), () => json({ statuses: [] }, 200, { etag: 'W/"statuses"' }));
    const first = await github.readChecks!(ctx(), [ref]);
    fetchMock.mockReset().mockImplementation(async () => new Response(null, { status: 304 }));
    expect(await github.readChecks!(ctx(), [ref])).toEqual(first);
    expect(await github.readChecks!(ctx(), [ref])).toEqual(first);
    expect(fetchMock.mock.calls.map(([, { headers }]) => headers["If-None-Match"])).toEqual(['W/"runs"', 'W/"statuses"', 'W/"runs"', 'W/"statuses"']);
    // Another token may not see the same.
    fetchMock.mockReset().mockImplementation(async () => refused());
    expect(await github.readChecks!({ ...ctx(), token: "github_pat_other" }, [ref])).toMatchObject([{ code: "no_permission" }]);
    expect(fetchMock.mock.calls.every(([, { headers }]) => !("If-None-Match" in headers))).toBe(true);
  });

  it("puts neither the token nor GitHub's text in a result", async () => {
    answer(() => json({ message: `upstream text ${TOKEN}` }, 403), () => json({ message: `upstream text ${TOKEN}` }, 500));
    expect(JSON.stringify([await github.readChecks!(ctx(), [commit()]), logLines])).not.toMatch(/SECRETvalue|upstream text/);
  });
});

describe("errors", () => {
  const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
  const reset = String(NOW.getTime() / 1000 + 900);

  it.each<[string, () => Response, Date]>([
    ["429 with retry-after", () => json({}, 429, { "retry-after": "30" }), at(30)],
    ["429 without a time", () => json({}, 429), at(60)],
    ["403 with retry-after", () => json({}, 403, { "retry-after": "5" }), at(5)],
    ["403 with no requests left", () => json({}, 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset }), at(900)],
    ["403 that names a secondary limit", () => json({ message: "You have exceeded a secondary rate limit" }, 403, { "x-ratelimit-remaining": "10", "x-ratelimit-reset": reset }), at(60)],
    ["200 with a RATE_LIMITED error", () => json({ errors: [{ type: "RATE_LIMITED" }] }, 200, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset }), at(900)],
    ["200 with a RATE_LIMIT error", () => json({ errors: [{ type: "RATE_LIMIT" }] }, 200, { "retry-after": "nonsense" }), at(60)],
    ["200 with only a message", () => json({ errors: [{ message: "You have exceeded a secondary rate limit" }] }), at(60)],
    ["a reset time that has passed", () => json({}, 429, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1" }), at(0)],
  ])("reads %s as rate_limited with the time to retry", async (_name, answer, retryAt) => {
    fetchMock.mockResolvedValueOnce(answer());
    expect(await github.checkConnection(ctx())).toEqual({ ok: false, code: "rate_limited", message: expect.any(String), retryAt });
  });

  it.each<[string, () => Response]>([
    ["403 for another reason", () => json({ message: "Forbidden" }, 403, { "x-ratelimit-remaining": "4999", "x-ratelimit-reset": reset })],
    ["502", () => json({}, 502)],
    ["a body that is not JSON", () => new Response("<html>")],
    ["a body of another shape", () => json([1])],
    ["no account", () => json({ data: { viewer: null } })],
    ["no data", () => json({})],
  ])("reads %s as upstream", async (_name, answer) => {
    fetchMock.mockResolvedValueOnce(answer());
    expect(await github.checkConnection(ctx())).toEqual({ ok: false, code: "upstream", message: expect.any(String) });
  });

  it("reads 401 as auth", async () => {
    fetchMock.mockResolvedValueOnce(json({ message: "Bad credentials" }, 401));
    expect(await github.checkConnection(ctx())).toMatchObject({ ok: false, code: "auth" });
  });

  const waitForAbort = (_url: string, { signal }: RequestInit) => new Promise((_, reject) => {
    if (signal!.aborted) reject(signal!.reason);
    signal!.addEventListener("abort", () => reject(signal!.reason));
  });

  it("gives up after 10 seconds", async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    fetchMock.mockImplementation(waitForAbort);
    const pending = github.readPullRequests(ctx(), refs(2));
    deadline.abort(new DOMException("too slow", "TimeoutError"));
    expect(await pending).toMatchObject([{ ok: false, code: "timeout" }, { ok: false, code: "timeout" }]);
    expect(timeout).toHaveBeenCalledWith(GITHUB_TIMEOUT_MS);
    expect(GITHUB_TIMEOUT_MS).toBe(10_000);
  });

  it("also covers a body that never ends, and the caller's own signal", async () => {
    const caller = new AbortController();
    fetchMock.mockResolvedValueOnce({ status: 200, headers: new Headers(), json: () => Promise.reject(new DOMException("too slow", "TimeoutError")) });
    expect(await github.checkConnection(ctx())).toMatchObject({ code: "timeout" });
    fetchMock.mockImplementation(waitForAbort);
    const pending = github.checkConnection({ token: TOKEN, signal: caller.signal });
    caller.abort();
    expect(await pending).toMatchObject({ code: "timeout" });
  });

  it("puts neither the token nor GitHub's text in a result or a log line", async () => {
    // Node's own fetch quotes a bad header value like this.
    fetchMock.mockRejectedValueOnce(new TypeError(`Headers.append: "Bearer ${TOKEN}" is an invalid header value.`));
    const results: unknown[] = [await github.checkConnection(ctx())];
    fetchMock.mockResolvedValueOnce(json({ message: `upstream text ${TOKEN}` }, 500));
    results.push(await github.checkConnection(ctx()));
    fetchMock.mockResolvedValueOnce(json({ data: { r0: null }, errors: [{ type: "FORBIDDEN", path: ["r0"], message: `upstream text ${TOKEN}` }] }));
    results.push(...await github.readPullRequests(ctx(), refs(1)));
    expect(results).toMatchObject([{ code: "upstream" }, { code: "upstream" }, { code: "no_access" }]);
    expect(JSON.stringify([results, logLines])).not.toMatch(/SECRETvalue|upstream text/);
  });
});

describe("checking a connection", () => {
  it.each([
    ["2027-01-31 09:30:00 UTC", new Date("2027-01-31T09:30:00Z")],
    ["2027-01-31 09:30:00 +0100", new Date("2027-01-31T08:30:00Z")],
    ["2027-01-31 09:30:00 -0530", new Date("2027-01-31T15:00:00Z")],
    ["2027-99-31 09:30:00 UTC", null],
    ["next year", null],
    [undefined, null],
  ])("gives the account and reads the expiry %j", async (header, tokenExpiresAt) => {
    fetchMock.mockResolvedValueOnce(json({ data: { viewer: { login: "octo" } } }, 200, header ? { "github-authentication-token-expiration": header } : {}));
    expect(await github.checkConnection(ctx())).toEqual({ ok: true, account: "octo", tokenExpiresAt });
  });
});
