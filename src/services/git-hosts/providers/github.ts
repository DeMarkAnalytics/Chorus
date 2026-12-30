import { z } from "zod";
import { PRODUCT_NAME } from "@/lib/brand";
import type {
  GitHostAccount, GitHostContext, GitHostFailure, GitHostProvider, GitHostResult, PullRequestFacts, PullRequestRef, PullRequestStatus,
} from "../provider";

// Fixed on purpose: a configurable address would let the token be sent to another server.
const API_URL = "https://api.github.com/graphql";
const WEB_ORIGIN = "https://github.com";
export const GITHUB_TIMEOUT_MS = 10_000;
export const GITHUB_BATCH_SIZE = 50;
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

async function graphql(ctx: GitHostContext, query: string, variables: Record<string, string | number>): Promise<({ ok: true } & Answer) | GitHostFailure> {
  let response: Response;
  let raw: unknown;
  try {
    response = await fetch(API_URL, {
      method: "POST",
      // A redirect is answered as an error, so the token never goes to another address.
      redirect: "manual",
      cache: "no-store",
      headers: { Authorization: `Bearer ${ctx.token}`, "Content-Type": "application/json", "User-Agent": encodeURIComponent(PRODUCT_NAME) },
      body: JSON.stringify({ query, variables }),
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

const pullRequestSchema = z.object({
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean(),
  mergedAt: z.string().datetime({ offset: true }).nullable(),
  additions: z.number().int(),
  deletions: z.number().int(),
  changedFiles: z.number().int(),
  headRefOid: z.string(),
  headRefName: z.string(),
  mergeStateStatus: z.string(),
  reviewDecision: z.string().nullable(),
  latestOpinionatedReviews: z.object({ nodes: z.array(z.object({ state: z.string() }).nullable()).nullable() }).nullable(),
});
type PullRequest = z.infer<typeof pullRequestSchema>;

const FIELDS = `fragment PullRequestFields on PullRequest {
  state isDraft mergedAt additions deletions changedFiles headRefOid headRefName mergeStateStatus reviewDecision
  latestOpinionatedReviews(first: 50, writersOnly: true) { nodes { state } }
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

function facts(pr: PullRequest): GitHostResult<PullRequestFacts> {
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
  };
}

const isNoAccess = ({ type }: GraphqlError) => type === "NOT_FOUND" || type === "FORBIDDEN";

function resultFor(alias: string, { data, errors }: Answer): GitHostResult<PullRequestFacts> {
  // An error on one nested field leaves the others filled in. Such an answer can give a wrong status, so it counts as failed.
  const own = errors.filter(({ path }) => path?.[0] === alias);
  if (own.length) return own.some(isNoAccess) ? noAccess() : upstream();
  const pr = pullRequestSchema.safeParse((data[alias] as { pullRequest?: unknown } | null | undefined)?.pullRequest);
  if (pr.success) return facts(pr.data);
  return errors.some(error => !error.path && isNoAccess(error)) ? noAccess() : upstream();
}

type Lookup = { owner: string; name: string; number: number };

function lookup({ repo, number }: PullRequestRef): Lookup | null {
  const [owner, name] = parseRepository(repo)?.repo.split("/") ?? [];
  return owner && Number.isInteger(number) && number > 0 && number <= MAX_GRAPHQL_INT ? { owner, name, number } : null;
}

async function readBatch(ctx: GitHostContext, lookups: (Lookup | null)[]): Promise<{ results: GitHostResult<PullRequestFacts>[]; failed?: GitHostFailure }> {
  const variables: Record<string, string | number> = {};
  const declarations: string[] = [];
  const selections: string[] = [];
  lookups.forEach((item, index) => {
    if (!item) return;
    Object.assign(variables, { [`o${index}`]: item.owner, [`n${index}`]: item.name, [`p${index}`]: item.number });
    declarations.push(`$o${index}: String!, $n${index}: String!, $p${index}: Int!`);
    selections.push(`r${index}: repository(owner: $o${index}, name: $n${index}) { pullRequest(number: $p${index}) { ...PullRequestFields } }`);
  });
  if (!selections.length) return { results: lookups.map(noAccess) };
  const answer = await graphql(ctx, `query(${declarations.join(", ")}) {\n${selections.join("\n")}\n}\n${FIELDS}`, variables);
  if (!answer.ok) return { results: lookups.map(item => item ? answer : noAccess()), failed: answer };
  return { results: lookups.map((item, index) => item ? resultFor(`r${index}`, answer) : noAccess()) };
}

async function readPullRequests(ctx: GitHostContext, refs: PullRequestRef[]): Promise<GitHostResult<PullRequestFacts>[]> {
  const results: GitHostResult<PullRequestFacts>[] = [];
  while (results.length < refs.length) {
    const batch = await readBatch(ctx, refs.slice(results.length, results.length + GITHUB_BATCH_SIZE).map(lookup));
    results.push(...batch.results);
    // The next requests would fail the same way, and more requests make a rate limit worse.
    if (batch.failed?.code === "auth" || batch.failed?.code === "rate_limited") {
      const { failed } = batch;
      results.push(...refs.slice(results.length).map(() => failed));
    }
  }
  return results;
}

export const githubProvider: GitHostProvider = {
  id: "github",
  displayName: "GitHub",
  domain: "github.com",
  tokenEnvVar: "GIT_HOST_GITHUB_TOKEN",
  parseRepository,
  parsePullRequestUrl,
  branchUrl: (repo, branch) => `${WEB_ORIGIN}/${repo}/tree/${branch.split("/").map(encodeURIComponent).join("/")}`,
  validateToken,
  checkConnection,
  readPullRequests,
};
