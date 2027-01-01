// The label of a pull request and the lines below it, for every screen. Pure, so that the pages can call it too.
import { missingMerge, readyState } from "@/services/pull-request-rules";
import type { PrState } from "@/services/pull-request-review.service";
import type { TaskBlockPullRequest } from "@/lib/task-block";
import type { BranchView } from "./view.service";

export type PullRequestLabel = "draft" | "waiting_for_review" | "changes_requested" | "approved" | "ready" | "merged" | "closed";

export type PullRequestLine =
  /** null: the review isn't among those that are known. */
  | { kind: "changes_requested"; by: string | null; url: string | null }
  /** `url`: null when the host gives no link to the check. */
  | { kind: "checks_failed"; count: number; named: { name: string; url: string | null }[]; more: number }
  | { kind: "checks_running" | "checks_unreadable" | "conflict" | "waiting_for_host" }
  | { kind: "older_approval"; sha: string };

export interface ShownPullRequest {
  /** null: no pull request, or its status is not known yet. */
  label: PullRequestLabel | null;
  lines: PullRequestLine[];
}

type Facts = NonNullable<BranchView["pullRequest"]>;
type Status = Pick<BranchView["status"], "status" | "source">;

const NAMED_CHECKS = 3;

/** The newest request for changes of a reviewer who didn't approve later. `reviews`: newest first. */
export function openRequest<R extends Pick<Facts["reviews"][number], "author" | "state">>(reviews: R[]): R | null {
  const decided = new Set<string | null>();
  for (const review of reviews) {
    if (review.state === "commented" || decided.has(review.author)) continue;
    if (review.state === "changes_requested") return review;
    decided.add(review.author);
  }
  return null;
}

function labelOf(facts: Facts, { status, source }: Status): PullRequestLabel | null {
  if (status === null || status === "draft" || status === "merged" || status === "closed") return status;
  const { changesRequested, approvedSha, headSha, canMerge, readySha } = facts;
  // Of a report, and of a record that wasn't read since Chorus knows reviews, only the status counts.
  if (source !== "host" || changesRequested === null) return status === "approved" ? "approved" : "waiting_for_review";
  if (changesRequested) return "changes_requested";
  if (approvedSha === null || approvedSha !== headSha) return "waiting_for_review";
  // The host often doesn't know for a moment whether it allows the merge. What was ready stays ready then.
  const { ready } = readyState({ status, changesRequested, approvedSha, headSha, canMerge: canMerge ?? (readySha === headSha || null) });
  return ready ? "ready" : "approved";
}

function checksLine({ checks, checksError }: Facts): PullRequestLine[] {
  if (checksError === "no_permission" || (checksError && !checks)) return [{ kind: "checks_unreadable" }];
  if (checks?.state === "running") return [{ kind: "checks_running" }];
  if (checks?.state !== "failed") return [];
  const { failed } = checks;
  return [{ kind: "checks_failed", count: failed.length, named: failed.slice(0, NAMED_CHECKS), more: Math.max(0, failed.length - NAMED_CHECKS) }];
}

/**
 * `shared`: the review state of a pull request that several tasks share. It is the label then, so only the lines are used, and a line
 * says what the label of a pull request of its own would say.
 */
export function shownPullRequest({ pullRequest, status }: { pullRequest: Facts | null; status: Status }, shared?: PrState): ShownPullRequest {
  const label = pullRequest && labelOf(pullRequest, status);
  const isOver = (state: string | null | undefined) => state === "merged" || state === "closed" || state === "ready" || state === "unknown";
  if (!pullRequest || !label || status.source !== "host" || isOver(shared ?? label)) return { label, lines: [] };

  const { changesRequested, hasConflict, approvedSha, headSha, canMerge } = pullRequest;
  const request = changesRequested && (shared || label === "draft") ? openRequest(pullRequest.reviews) : undefined;
  const showsOlderApproval = approvedSha !== null && approvedSha !== headSha && (shared ? shared === "in_review" : label === "waiting_for_review");
  const lines: PullRequestLine[] = [
    ...(request !== undefined ? [{ kind: "changes_requested" as const, by: request?.author ?? null, url: request?.url ?? null }] : []),
    ...checksLine(pullRequest),
    ...(hasConflict ? [{ kind: "conflict" as const }] : []),
    ...(showsOlderApproval ? [{ kind: "older_approval" as const, sha: approvedSha }] : []),
  ];
  // A shared one has this line from its review state.
  if (!lines.length && !shared && label === "approved" && changesRequested !== null && missingMerge(canMerge).length) lines.push({ kind: "waiting_for_host" });
  return { label, lines };
}

/** The label of the pull request that a blocked task waits for. */
export const awaitedLabel = ({ status }: Pick<TaskBlockPullRequest, "status">): PullRequestLabel | null => status === "open" ? "waiting_for_review" : status;
