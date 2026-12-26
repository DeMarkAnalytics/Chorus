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
  mergeStateStatus: "BLOCKED", reviewDecision: "REVIEW_REQUIRED", latestOpinionatedReviews: { nodes: [] }, ...over,
});
const reviews = (...states: string[]) => ({ nodes: states.map(state => ({ state })) });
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
  it("reads 50 in one request and returns them in order", async () => {
    fetchMock.mockResolvedValueOnce(found(...refs(50).map(({ number }) => pr({ additions: number }))));
    const results = await github.readPullRequests(ctx(), refs(50));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(results.map(result => result.ok && result.additions)).toEqual(refs(50).map(({ number }) => number));
  });

  it("splits more than 50 into several requests", async () => {
    fetchMock.mockResolvedValueOnce(found(...refs(50).map(() => pr()))).mockResolvedValueOnce(found(pr({ additions: 99 })));
    const results = await github.readPullRequests(ctx(), refs(GITHUB_BATCH_SIZE + 1));
    expect(sent(1).variables).toEqual({ o0: "acme", n0: "app", p0: 51 });
    expect(results).toHaveLength(51);
    expect(results[50]).toMatchObject({ ok: true, additions: 99 });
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
    const results = await github.readPullRequests(ctx(), refs(51));
    expect(results[49]).toMatchObject({ ok: false, code: "upstream" });
    expect(results[50]).toMatchObject({ ok: true });
  });

  it("maps every fact", async () => {
    expect(await readOne({ state: "MERGED", mergedAt: "2026-12-24T10:00:00Z", mergeStateStatus: "UNKNOWN" })).toEqual({
      ok: true, status: "merged", headBranch: "feat/x", headSha: "abc123", additions: 10, deletions: 2, changedFiles: 3, mergedAt: new Date("2026-12-24T10:00:00Z"), canMerge: false,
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
