import logger from "@/lib/logger";

const log = logger.child({ module: "git-hosts" });

export const GIT_HOST_ERROR_CODES = ["auth", "no_access", "rate_limited", "timeout", "upstream"] as const;
export type GitHostErrorCode = (typeof GIT_HOST_ERROR_CODES)[number];

// `retryAt` is set for rate_limited. Messages reach clients: never put an upstream body or the token in one.
export type GitHostFailure = { ok: false; code: GitHostErrorCode; message: string; retryAt?: Date };
/** Every permission that reading checks needs was refused. The connection itself still works. */
export type GitHostNoPermission = { ok: false; code: "no_permission"; message: string; missingPermissions: string[] };
export type GitHostResult<T extends object = object> = ({ ok: true } & T) | GitHostFailure;

export interface GitHostContext {
  token: string;
  signal: AbortSignal;
}

export interface PullRequestRef {
  repo: string;
  number: number;
}

export const PULL_REQUEST_STATUSES = ["draft", "open", "approved", "merged", "closed"] as const;
export type PullRequestStatus = (typeof PULL_REQUEST_STATUSES)[number];

export interface PullRequestReview {
  id: string;
  author: string | null;
  state: "approved" | "changes_requested" | "commented";
  /** It has a text, or at least one comment on a line. */
  hasComments: boolean;
  submittedAt: Date;
  url: string;
}
export const MAX_REVIEWS = 20;

export interface PullRequestFacts {
  status: PullRequestStatus;
  headBranch: string;
  headSha: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  mergedAt: Date | null;
  // Would the host allow the merge now? null when the host does not know yet.
  canMerge: boolean | null;
  // With the base branch. null when the host does not know yet.
  hasConflict: boolean | null;
  changesRequested: boolean;
  /** The newest commit that a counting approval covers. null: there is none. undefined: there is one, but its commit can't be read now. */
  approvedSha: string | null | undefined;
  /** Submitted reviews without those of the pull request's author. Newest first, at most MAX_REVIEWS. */
  reviews: PullRequestReview[];
}

export interface CommitRef {
  repo: string;
  sha: string;
}

export const MAX_FAILED_CHECKS = 20;
export interface CommitChecks {
  state: "none" | "running" | "passed" | "failed";
  /** At most MAX_FAILED_CHECKS. */
  failed: { name: string; url: string | null }[];
  /** The provider's own IDs. Empty when everything could be read. */
  missingPermissions: string[];
}
export type CommitChecksResult = ({ ok: true } & CommitChecks) | GitHostFailure | GitHostNoPermission;

export interface GitHostAccount {
  account: string;
  tokenExpiresAt: Date | null;
}

export interface GitHostProvider {
  id: string;
  displayName: string;
  /** The domain of its links, without "https://". */
  domain: string;
  /** The environment variable that can hold a token for it, see environment.ts. */
  tokenEnvVar: string;
  /** A page that says how to give the token another permission. */
  permissionsHelpUrl?: string;
  // "Owner/Name" or a link to the repository. null for anything that is not on this host.
  parseRepository(input: string): { repo: string; url: string } | null;
  parsePullRequestUrl(url: string): { repo: string; number: number; url: string } | null;
  branchUrl(repo: string, branch: string): string;
  // Checks the token's shape only, without contacting the host. `error` is shown and logged, so it never contains the token.
  validateToken(token: string): { ok: true } | { ok: false; error: string };
  checkConnection(ctx: GitHostContext): Promise<GitHostResult<GitHostAccount>>;
  // One result per ref, in the same order.
  readPullRequests(ctx: GitHostContext, refs: PullRequestRef[]): Promise<GitHostResult<PullRequestFacts>[]>;
  // Optional: a host without it shows no checks. One result per ref, in the same order. Ask only for repositories that could be read.
  readChecks?(ctx: GitHostContext, refs: CommitRef[]): Promise<CommitChecksResult[]>;
}

// Logs only the error's name: a provider's own error text could contain the token.
function unexpected(providerId: string, error: unknown): GitHostFailure {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === "AbortError" || name === "TimeoutError") return { ok: false, code: "timeout", message: "The Git host did not answer in time" };
  log.error({ providerId, error: typeof name === "string" ? name : "unknown" }, "Git host call failed unexpectedly");
  return { ok: false, code: "upstream", message: "The Git host call failed" };
}

// Call providers through these three, so that a provider that throws still gives results.
export async function checkGitHostConnection(provider: GitHostProvider, ctx: GitHostContext): Promise<GitHostResult<GitHostAccount>> {
  try {
    return await provider.checkConnection(ctx);
  } catch (error) {
    return unexpected(provider.id, error);
  }
}

export async function readGitHostPullRequests(provider: GitHostProvider, ctx: GitHostContext, refs: PullRequestRef[]): Promise<GitHostResult<PullRequestFacts>[]> {
  if (refs.length === 0) return [];
  try {
    return await provider.readPullRequests(ctx, refs);
  } catch (error) {
    const failure = unexpected(provider.id, error);
    return refs.map(() => failure);
  }
}

/** null: this host can't report checks. */
export async function readGitHostChecks(provider: GitHostProvider, ctx: GitHostContext, refs: CommitRef[]): Promise<CommitChecksResult[] | null> {
  if (!provider.readChecks) return null;
  if (refs.length === 0) return [];
  try {
    return await provider.readChecks(ctx, refs);
  } catch (error) {
    const failure = unexpected(provider.id, error);
    return refs.map(() => failure);
  }
}
