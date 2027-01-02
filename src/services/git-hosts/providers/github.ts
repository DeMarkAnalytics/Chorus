import { createHash } from "node:crypto";
import { z } from "zod";
import { PRODUCT_NAME } from "@/lib/brand";
import { SOURCE_DOCS_URL } from "@/lib/fork-release";
import {
  MAX_REVIEWS, type CommitChecks, type CommitChecksResult, type CommitRef, type GitHostAccount, type GitHostContext, type GitHostFailure,
  type GitHostProvider, type GitHostResult, type PullRequestFacts, type PullRequestRef, type PullRequestReview, type PullRequestStatus,
} from "../provider";

// Fixed on purpose: a configurable address would let the token be sent to another server.
const API_ORIGIN = "https://api.github.com";
const WEB_ORIGIN = "https://github.com";
export const GITHUB_TIMEOUT_MS = 10_000;
// GitHub needs 5 s to work out the merge state of 25 pull requests in a busy repository, and 10 s for 50 (measured 2026-12-31).
export const GITHUB_BATCH_SIZE = 25;
// GitHub asks for at least a minute when a rate-limit answer names no time.
const DEFAULT_RETRY_MS = 60_000;
const MAX_GRAPHQL_INT = 2_147_483_647;

const OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

function repository(owner: string | undefined, rawName: string | undefined): { repo: string; url: string } | null {
  const name = rawName?.replace(/\.git$/, "");
  if (!owner || !name || !OWNER.test(owner) || !NAME.test(name) || name === "." || name === "..") return null;
  return { repo: `${owner}/${name}`, url: `${WEB_ORIGIN}/${owner}/${name}` };
}

// Completes a link copied without its "https://".
const withOrigin = (input: string) => input.trim().replace(/^github\.com\//i, `${WEB_ORIGIN}/`);

// Path segments of a link on https://github.com, or null for any other address.
function linkSegments(input: string): string[] | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.origin !== WEB_ORIGIN || url.username || url.password) return null;
  return url.pathname.replace(/^\/|\/$/g, "").split("/");
}

function parseRepository(input: string) {
  const text = withOrigin(input);
  const segments = text.includes(":") ? linkSegments(text) : text.split("/");
  return segments?.length === 2 ? repository(segments[0], segments[1]) : null;
}

// Also accepts the PR's own pages, such as /pull/12/files.
function parsePullRequestUrl(input: string) {
  const [owner, name, kind, digits] = linkSegments(withOrigin(input)) ?? [];
  const found = repository(owner, name);
  if (!found || kind !== "pull" || !/^[1-9]\d{0,9}$/.test(digits ?? "")) return null;
  const number = Number(digits);
  return number <= MAX_GRAPHQL_INT ? { repo: found.repo, number, url: `${found.url}/pull/${number}` } : null;
}

function validateToken(token: string): { ok: true } | { ok: false; error: string } {
  return /^github_pat_[A-Za-z0-9_]{1,500}$/.test(token)
    ? { ok: true }
    : { ok: false, error: "Use a fine-grained personal access token. It starts with github_pat_. A classic token that can read private repositories can also write to them." };
}

const errorSchema = z.object({ type: z.string().nullish(), message: z.string().nullish(), path: z.array(z.union([z.string(), z.number()])).nullish() });
const bodySchema = z.object({ data: z.record(z.string(), z.unknown()).nullish(), errors: z.array(errorSchema).nullish() });
type GraphqlError = z.infer<typeof errorSchema>;
type Answer = { data: Record<string, unknown>; errors: GraphqlError[]; headers: Headers };

const failure = (code: GitHostFailure["code"], message: string, retryAt?: Date): GitHostFailure => ({ ok: false, code, message, ...(retryAt && { retryAt }) });
const upstream = () => failure("upstream", "GitHub gave an unexpected answer");
const noAccess = () => failure("no_access", "GitHub can't find this pull request, or the token can't read it");

const integerHeader = (headers: Headers, name: string) => {
  const value = headers.get(name);
  return value && /^\d{1,10}$/.test(value) ? Number(value) : null;
};

function rateLimited(headers: Headers): GitHostFailure {
  const wait = integerHeader(headers, "retry-after");
  const reset = headers.get("x-ratelimit-remaining") === "0" ? integerHeader(headers, "x-ratelimit-reset") : null;
  const at = wait !== null ? Date.now() + wait * 1000 : reset !== null ? Math.max(reset * 1000, Date.now()) : Date.now() + DEFAULT_RETRY_MS;
  return failure("rate_limited", "GitHub's rate limit is reached", new Date(at));
}

const mentionsRateLimit = (message: unknown) => typeof message === "string" && /rate limit/i.test(message);

type Reply = { ok: true; status: number; headers: Headers; raw: unknown };

/** Sends the token to GitHub's API and nowhere else. A refused token and a rate limit are failures; every other status is up to the caller. */
async function request(ctx: GitHostContext, path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<Reply | GitHostFailure> {
  let response: Response;
  let raw: unknown;
  try {
    response = await fetch(`${API_ORIGIN}${path}`, {
      ...init,
      // A redirect is answered as an error, so the token never goes to another address.
      redirect: "manual",
      cache: "no-store",
      headers: { Authorization: `Bearer ${ctx.token}`, "User-Agent": encodeURIComponent(PRODUCT_NAME), ...init.headers },
      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(GITHUB_TIMEOUT_MS)]),
    });
    raw = await response.json().catch(error => {
      if (error instanceof SyntaxError) return null;
      throw error;
    });
  } catch (error) {
    // Never pass the error on: a fetch error can quote the request's headers.
    const name = (error as { name?: unknown } | null)?.name;
    return name === "AbortError" || name === "TimeoutError" ? failure("timeout", "GitHub did not answer in time") : failure("upstream", "GitHub can't be reached");
  }

  const { status, headers } = response;
  if (status === 401) return failure("auth", "GitHub rejected the token");
  if (status === 429 || (status === 403 && (headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0"
    || mentionsRateLimit((raw as { message?: unknown } | null)?.message)))) return rateLimited(headers);
  return { ok: true, status, headers, raw };
}

async function graphql(ctx: GitHostContext, query: string, variables: Record<string, string | number>): Promise<({ ok: true } & Answer) | GitHostFailure> {
  const reply = await request(ctx, "/graphql", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }) });
  if (!reply.ok) return reply;
  const { status, headers, raw } = reply;
  const body = bodySchema.safeParse(raw);
  if (status !== 200 || !body.success) return upstream();
  const errors = body.data.errors ?? [];
  // GitHub answers an exceeded rate limit with status 200.
  if (errors.some(({ type, message }) => type === "RATE_LIMITED" || type === "RATE_LIMIT" || (!body.data.data && mentionsRateLimit(message)))) return rateLimited(headers);
  return { ok: true, data: body.data.data ?? {}, errors, headers };
}

// "2027-01-31 09:30:00 UTC" or "2027-01-31 09:30:00 +0100". GitHub leaves the header out for a token that never expires.
function tokenExpiry(headers: Headers): Date | null {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) (?:UTC|([+-]\d{2})(\d{2}))$/.exec(headers.get("github-authentication-token-expiration") ?? "");
  if (!match) return null;
  const date = new Date(`${match[1]}T${match[2]}${match[3] ? `${match[3]}:${match[4]}` : "Z"}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

const viewerSchema = z.object({ login: z.string().min(1) });

async function checkConnection(ctx: GitHostContext): Promise<GitHostResult<GitHostAccount>> {
  const answer = await graphql(ctx, "query { viewer { login } }", {});
  if (!answer.ok) return answer;
  const viewer = viewerSchema.safeParse(answer.data.viewer);
  return viewer.success ? { ok: true, account: viewer.data.login, tokenExpiresAt: tokenExpiry(answer.headers) } : upstream();
}

/** How many pull requests or commits are asked about at once over REST. GitHub limits parallel requests. */
const PARALLEL_READS = 5;
const MAX_REMEMBERED = 1_000;
/** The last answer per token and address, for `If-None-Match`: GitHub doesn't count an unchanged answer to a request with a token. */
const remembered = new Map<string, { etag: string; data: unknown }>();

/** The commit of each approval that was asked for. It never changes. */
const approvedCommits = new Map<string, string>();

/** The current name of each renamed or moved repository. GraphQL still answers under the old name, REST only redirects.
 *  readPullRequests fills it, and the timer calls that before readChecks. */
const currentNames = new Map<string, string>();

/** The last rate limit of each token over REST, until its `retryAt`. GraphQL has a limit of its own. */
const restLimits = new Map<string, GitHostFailure>();

function remember<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value!);
}

function noteCurrentName(asked: string, nameWithOwner: string): string {
  const current = parseRepository(nameWithOwner)?.repo ?? asked;
  if (current.toLowerCase() === asked.toLowerCase()) currentNames.delete(asked.toLowerCase());
  else remember(currentNames, asked.toLowerCase(), current);
  return current;
}

type Refused = { ok: false; code: "no_permission" };

async function rest<T extends object>(ctx: GitHostContext, path: string, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | GitHostFailure | Refused> {
  const tokenKey = createHash("sha256").update(ctx.token).digest("hex");
  const limit = restLimits.get(tokenKey);
  if (limit?.retryAt && limit.retryAt > new Date()) return limit;
  restLimits.delete(tokenKey);
  const key = `${tokenKey} ${path}`;
  const known = remembered.get(key);
  const reply = await request(ctx, path, {
    headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(known && { "If-None-Match": known.etag }) },
  });
  if (!reply.ok) {
    if (reply.code === "rate_limited") remember(restLimits, tokenKey, reply);
    return reply;
  }
  if (reply.status === 304 && known) {
    remember(remembered, key, known);
    return { ok: true, data: known.data as T };
  }
  // "Resource not accessible by personal access token". request() has sorted out the rate limits.
  if (reply.status === 403) return { ok: false, code: "no_permission" };
  if (reply.status === 404) return noAccess();
  const body = schema.safeParse(reply.raw);
  if (reply.status !== 200 || !body.success) return upstream();
  const etag = reply.headers.get("etag");
  if (etag) remember(remembered, key, { etag, data: body.data });
  return { ok: true, data: body.data };
}

const time = z.string().datetime({ offset: true });
const loginSchema = z.object({ login: z.string() }).nullable();
const reviewSchema = z.object({
  id: z.string(),
  state: z.string(),
  submittedAt: time.nullable(),
  url: z.string(),
  body: z.string(),
  author: loginSchema,
  comments: z.object({ totalCount: z.number().int() }),
});
const pullRequestSchema = z.object({
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean(),
  mergedAt: time.nullable(),
  additions: z.number().int(),
  deletions: z.number().int(),
  changedFiles: z.number().int(),
  headRefOid: z.string(),
  headRefName: z.string(),
  mergeStateStatus: z.string(),
  mergeable: z.string(),
  repository: z.object({ nameWithOwner: z.string(), isPrivate: z.boolean() }),
  author: loginSchema,
  reviewDecision: z.string().nullable(),
  latestOpinionatedReviews: z.object({ nodes: z.array(z.object({ state: z.string(), submittedAt: time.nullable(), fullDatabaseId: z.string().nullable() }).nullable()).nullable() }).nullable(),
  reviews: z.object({ nodes: z.array(reviewSchema.nullable()).nullable() }).nullable(),
});
type PullRequest = z.infer<typeof pullRequestSchema>;
const reviewersSchema = z.object({ pullRequest: z.object({ reviews: z.object({
  nodes: z.array(z.object({ id: z.string(), authorCanPushToRepository: z.boolean(), author: z.object({ __typename: z.string() }).nullable() }).nullable()),
}) }) });

const LAST_REVIEWS = "last: 50, states: [APPROVED, CHANGES_REQUESTED, COMMENTED]";
// Asked for under an alias of its own, so that a token that may not read it still gets the pull request.
const REVIEWERS = `reviews(${LAST_REVIEWS}) { nodes { id authorCanPushToRepository author { __typename } } }`;
// The author's own reviews are left out only after the answer: each reply of theirs in a thread counts as one, so more than MAX_REVIEWS are read.
const FIELDS = `fragment PullRequestFields on PullRequest {
  state isDraft mergedAt additions deletions changedFiles headRefOid headRefName mergeStateStatus mergeable reviewDecision
  repository { nameWithOwner isPrivate }
  author { login }
  latestOpinionatedReviews(first: 50, writersOnly: true) { nodes { state submittedAt fullDatabaseId } }
  reviews(${LAST_REVIEWS}) { nodes { id state submittedAt url body author { login } comments { totalCount } } }
}`;

function statusOf(pr: PullRequest): PullRequestStatus {
  if (pr.state === "MERGED") return "merged";
  if (pr.state === "CLOSED") return "closed";
  if (pr.isDraft) return "draft";
  // null means that the repository requires no review, so the reviews themselves decide.
  if (pr.reviewDecision === null) {
    const states = (pr.latestOpinionatedReviews?.nodes ?? []).map(review => review?.state);
    return states.includes("APPROVED") && !states.includes("CHANGES_REQUESTED") ? "approved" : "open";
  }
  return pr.reviewDecision === "APPROVED" ? "approved" : "open";
}

// UNSTABLE: only checks that are not required fail.
const MERGEABLE = new Set(["CLEAN", "HAS_HOOKS", "UNSTABLE"]);

function canMerge(pr: PullRequest): boolean | null {
  if (pr.state !== "OPEN" || pr.isDraft) return false;
  return pr.mergeStateStatus === "UNKNOWN" ? null : MERGEABLE.has(pr.mergeStateStatus);
}

/** The latest approval or request for changes of each reviewer with write access. Others don't count on GitHub either. */
const opinions = (pr: PullRequest) => (pr.latestOpinionatedReviews?.nodes ?? []).filter(review => review !== null);

/** Submitted ones, newest first. */
const submitted = <T extends { submittedAt: string | null }>(reviews: (T | null)[]) => reviews
  .flatMap(review => (review?.submittedAt ? [{ ...review, submittedAt: new Date(review.submittedAt) }] : [])).sort((a, b) => b.submittedAt.getTime() - a.submittedAt.getTime());

const approvalSchema = z.object({ commit_id: z.string().nullable() });
/** undefined: it can't be read now. */
type CommitLookup = (reviewId: string) => Promise<string | null | undefined>;

/**
 * GraphQL gives the commit of a review only to a token that can read the code. REST gives it to one that can read pull requests.
 * A failure is not remembered, so the next read asks again.
 */
function commitLookup(ctx: GitHostContext, asking: { stopped: boolean }, { repo, number }: PullRequestRef): CommitLookup {
  return async reviewId => {
    const path = `/repos/${repo}/pulls/${number}/reviews/${reviewId}`;
    const known = approvedCommits.get(path);
    if (known) return known;
    if (asking.stopped || !/^\d+$/.test(reviewId)) return undefined;
    const review = await rest(ctx, path, approvalSchema);
    if (!review.ok) {
      // The next questions would fail the same way, and each one can take the full time limit.
      asking.stopped ||= review.code === "auth" || review.code === "rate_limited" || review.code === "timeout";
      return undefined;
    }
    const { commit_id: sha } = review.data;
    if (sha) remember(approvedCommits, path, sha);
    return sha;
  };
}

async function approvedSha(pr: PullRequest, commitOf: CommitLookup): Promise<string | null | undefined> {
  // REVIEW_REQUIRED: approved by somebody, but the repository requires more than that.
  if (pr.state !== "OPEN" || pr.reviewDecision === "REVIEW_REQUIRED") return null;
  const commits: (string | null | undefined)[] = [];
  for (const { state, fullDatabaseId } of submitted(opinions(pr))) {
    if (state !== "APPROVED") continue;
    const sha = fullDatabaseId ? await commitOf(fullDatabaseId) : undefined;
    if (sha === pr.headRefOid) return sha;
    commits.push(sha);
  }
  // The unknown one can be for the newest commit, so an older approval is no answer.
  return commits.includes(undefined) ? undefined : commits.find(sha => sha) ?? null;
}

const REVIEW_STATES: Record<string, PullRequestReview["state"] | undefined> = { APPROVED: "approved", CHANGES_REQUESTED: "changes_requested", COMMENTED: "commented" };

/** The reviews of people with write access and of installed apps. undefined: it can't be read now. */
function trustedReviews(alias: string, { data, errors }: Answer): Set<string> | undefined {
  const found = reviewersSchema.safeParse(data[alias]);
  // An error on one review leaves only a null in its place.
  if (!found.success || errors.some(({ path }) => path?.[0] === alias)) return undefined;
  return new Set(found.data.pullRequest.reviews.nodes.flatMap((review) => (review && (review.authorCanPushToRepository || review.author?.__typename === "Bot") ? [review.id] : [])));
}

/** `trusted`: null when every review counts. */
function reviews(pr: PullRequest, trusted: Set<string> | null): PullRequestReview[] {
  return submitted(pr.reviews?.nodes ?? []).flatMap(({ id, state, submittedAt, url, body, author, comments }) => {
    const known = REVIEW_STATES[state];
    // Two deleted accounts can't be told apart, so such a review counts as the author's.
    if (!known || author?.login === pr.author?.login || trusted?.has(id) === false) return [];
    return [{ id, author: author?.login ?? null, state: known, hasComments: body.trim() !== "" || comments.totalCount > 0, submittedAt, url }];
  }).slice(0, MAX_REVIEWS);
}

async function facts(pr: PullRequest, trusted: Set<string> | null, commitOf: CommitLookup): Promise<GitHostResult<PullRequestFacts>> {
  return {
    ok: true,
    status: statusOf(pr),
    headBranch: pr.headRefName,
    headSha: pr.headRefOid,
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changedFiles,
    mergedAt: pr.mergedAt ? new Date(pr.mergedAt) : null,
    canMerge: canMerge(pr),
    hasConflict: pr.mergeable === "UNKNOWN" ? null : pr.mergeable === "CONFLICTING",
    changesRequested: pr.reviewDecision === "CHANGES_REQUESTED" || opinions(pr).some(({ state }) => state === "CHANGES_REQUESTED"),
    approvedSha: await approvedSha(pr, commitOf),
    reviews: reviews(pr, trusted),
  };
}

const isNoAccess = ({ type }: GraphqlError) => type === "NOT_FOUND" || type === "FORBIDDEN";

async function resultFor(index: number, answer: Answer, commitsIn: (nameWithOwner: string) => CommitLookup): Promise<GitHostResult<PullRequestFacts>> {
  const { data, errors } = answer;
  const alias = `r${index}`;
  // An error on one nested field leaves the others filled in. Such an answer can give a wrong status, so it counts as failed.
  const own = errors.filter(({ path }) => path?.[0] === alias);
  if (own.length) return own.some(isNoAccess) ? noAccess() : upstream();
  const pr = pullRequestSchema.safeParse((data[alias] as { pullRequest?: unknown } | null | undefined)?.pullRequest);
  if (pr.success) {
    // Everybody can review in a public repository, and a review can wake an agent.
    const trusted = pr.data.repository.isPrivate ? null : trustedReviews(`w${index}`, answer);
    // Of a finished one, only the status matters.
    if (trusted === undefined && pr.data.state === "OPEN") return upstream();
    return facts(pr.data, trusted === undefined ? new Set() : trusted, commitsIn(pr.data.repository.nameWithOwner));
  }
  return errors.some(error => !error.path && isNoAccess(error)) ? noAccess() : upstream();
}

type Lookup = { owner: string; name: string; number: number };

function lookup({ repo, number }: PullRequestRef): Lookup | null {
  const [owner, name] = parseRepository(repo)?.repo.split("/") ?? [];
  return owner && Number.isInteger(number) && number > 0 && number <= MAX_GRAPHQL_INT ? { owner, name, number } : null;
}

async function readBatch(ctx: GitHostContext, asking: { stopped: boolean }, lookups: (Lookup | null)[]): Promise<{ results: GitHostResult<PullRequestFacts>[]; failed?: GitHostFailure }> {
  const variables: Record<string, string | number> = {};
  const declarations: string[] = [];
  const selections: string[] = [];
  lookups.forEach((item, index) => {
    if (!item) return;
    Object.assign(variables, { [`o${index}`]: item.owner, [`n${index}`]: item.name, [`p${index}`]: item.number });
    declarations.push(`$o${index}: String!, $n${index}: String!, $p${index}: Int!`);
    const selection = (alias: string, fields: string) => `${alias}${index}: repository(owner: $o${index}, name: $n${index}) { pullRequest(number: $p${index}) { ${fields} } }`;
    selections.push(selection("r", "...PullRequestFields"), selection("w", REVIEWERS));
  });
  if (!selections.length) return { results: lookups.map(noAccess) };
  const answer = await graphql(ctx, `query(${declarations.join(", ")}) {\n${selections.join("\n")}\n}\n${FIELDS}`, variables);
  if (!answer.ok) return { results: lookups.map(item => item ? answer : noAccess()), failed: answer };
  const results: GitHostResult<PullRequestFacts>[] = [];
  while (results.length < lookups.length) {
    results.push(...await Promise.all(lookups.slice(results.length, results.length + PARALLEL_READS).map((item, index) => item
      ? resultFor(results.length + index, answer, name => commitLookup(ctx, asking, { repo: noteCurrentName(`${item.owner}/${item.name}`, name), number: item.number }))
      : noAccess())));
  }
  return { results };
}

async function readPullRequests(ctx: GitHostContext, refs: PullRequestRef[]): Promise<GitHostResult<PullRequestFacts>[]> {
  const results: GitHostResult<PullRequestFacts>[] = [];
  const asking = { stopped: false };
  while (results.length < refs.length) {
    const batch = await readBatch(ctx, asking, refs.slice(results.length, results.length + GITHUB_BATCH_SIZE).map(lookup));
    results.push(...batch.results);
    // The next requests would fail the same way, and more requests make a rate limit worse.
    if (batch.failed?.code === "auth" || batch.failed?.code === "rate_limited") {
      const { failed } = batch;
      results.push(...refs.slice(results.length).map(() => failed));
    }
  }
  return results;
}

// ===== Checks =====

const runsSchema = z.object({ workflow_runs: z.array(z.object({
  workflow_id: z.number(), event: z.string(), run_number: z.number(), name: z.string().nullish(), status: z.string().nullable(), conclusion: z.string().nullable(), html_url: z.string(),
  repository: z.object({ id: z.number() }), head_repository: z.object({ id: z.number() }).nullish(),
})) });
const statusesSchema = z.object({ statuses: z.array(z.object({ context: z.string(), state: z.string(), target_url: z.string().nullable() })) });

type Check = { name: string; url: string | null; state: "running" | "passed" | "failed" };
const FAILED_RUN = new Set(["failure", "timed_out", "startup_failure"]);

function runChecks({ workflow_runs: runs }: z.infer<typeof runsSchema>): Check[] {
  // Anybody can open a pull request with the same commit from a fork, and its runs are listed too. They never replace an own one.
  const isOwn = (run: (typeof runs)[number]) => run.head_repository?.id === run.repository.id;
  const newest = new Map<string, (typeof runs)[number]>();
  for (const run of runs) {
    const key = `${run.workflow_id} ${run.event}`;
    const known = newest.get(key);
    if (!known || (isOwn(run) === isOwn(known) ? run.run_number > known.run_number : isOwn(run))) newest.set(key, run);
  }
  return [...newest.values()].map(({ name, html_url: url, status, conclusion }) => ({
    name: name || "Workflow", url,
    // action_required: the run waits until a person allows it.
    state: status !== "completed" || conclusion === "action_required" ? "running" : FAILED_RUN.has(conclusion ?? "") ? "failed" : "passed",
  }));
}

/** By the statuses themselves: GitHub's combined state is "pending" when there are none. */
const statusChecks = ({ statuses }: z.infer<typeof statusesSchema>): Check[] => statuses.map(({ context, state, target_url: url }) => ({
  name: context,
  // Any app with access can set this address.
  url: url && /^https?:\/\//i.test(url) ? url : null,
  state: state === "failure" || state === "error" ? "failed" : state === "pending" ? "running" : "passed",
}));

function combine(checks: Check[]): Pick<CommitChecks, "state" | "failed"> {
  const failed = checks.filter(({ state }) => state === "failed").map(({ name, url }) => ({ name, url }));
  const state = failed.length ? "failed" : checks.some(check => check.state === "running") ? "running" : checks.length ? "passed" : "none";
  return { state, failed };
}

async function readCommit(ctx: GitHostContext, { repo, sha }: CommitRef): Promise<CommitChecksResult> {
  const found = parseRepository(repo);
  if (!found || !/^[0-9a-f]{40,64}$/i.test(sha)) return noAccess();
  const name = currentNames.get(found.repo.toLowerCase()) ?? found.repo;
  // Fine-grained tokens can't use the Checks API, so these two calls replace it.
  const [runs, statuses] = await Promise.all([
    rest(ctx, `/repos/${name}/actions/runs?head_sha=${sha}&per_page=100&exclude_pull_requests=true`, runsSchema),
    rest(ctx, `/repos/${name}/commits/${sha}/status?per_page=100`, statusesSchema),
  ]);
  const missingPermissions: string[] = [];
  const checks: Check[] = [];
  if (runs.ok) checks.push(...runChecks(runs.data));
  else if (runs.code === "no_permission") missingPermissions.push("actions");
  else return runs;
  if (statuses.ok) checks.push(...statusChecks(statuses.data));
  else if (statuses.code === "no_permission") missingPermissions.push("commit_statuses");
  else return statuses;
  if (missingPermissions.length === 2) return { ok: false, code: "no_permission", message: "The token can't read checks", missingPermissions };
  return { ok: true, ...combine(checks), missingPermissions };
}

async function readChecks(ctx: GitHostContext, refs: CommitRef[]): Promise<CommitChecksResult[]> {
  const results: CommitChecksResult[] = [];
  while (results.length < refs.length) {
    const answers = await Promise.all(refs.slice(results.length, results.length + PARALLEL_READS).map(ref => readCommit(ctx, ref)));
    results.push(...answers);
    // The next requests would fail the same way, and more requests make a rate limit worse.
    const stop = answers.find(answer => !answer.ok && (answer.code === "auth" || answer.code === "rate_limited"));
    if (stop) results.push(...refs.slice(results.length).map(() => stop));
  }
  return results;
}

export const githubProvider: GitHostProvider = {
  id: "github",
  displayName: "GitHub",
  domain: "github.com",
  tokenEnvVar: "GIT_HOST_GITHUB_TOKEN",
  permissionsHelpUrl: `${SOURCE_DOCS_URL}/CONNECT_GITHUB.md#add-a-permission-to-an-existing-token`,
  parseRepository,
  parsePullRequestUrl,
  branchUrl: (repo, branch) => `${WEB_ORIGIN}/${repo}/tree/${branch.split("/").map(encodeURIComponent).join("/")}`,
  validateToken,
  checkConnection,
  readPullRequests,
  readChecks,
};
