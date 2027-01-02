// The rules for a pull request: what is new about it, whether it can be merged, and what is remembered. Pure: nothing here reads or writes.
import type { PullRequestWatch } from "@/generated/prisma/client";
import type { PullRequestReview } from "@/services/git-hosts/provider";
import type { CountedStatus } from "@/services/idea-branches/counted-status";

export type PullRequestNews = "changes_requested" | "review" | "conflict" | "checks_failed" | "approved" | "merged" | "closed";

export interface WatchedFacts {
  status: CountedStatus;
  /** Whether the host's last answer counts. Of a report, only the status can be news. */
  fromHost: boolean;
  headSha: string | null;
  /** null: the host doesn't know yet, or nobody reported it. */
  canMerge: boolean | null;
  hasConflict: boolean | null;
  changesRequested: boolean;
  approvedSha: string | null;
  /** There is an approval, but its commit can't be read now. Also while `approvedSha` still has an earlier one. */
  approvalUnread: boolean;
  /** Newest first, without those of the author. */
  reviews: PullRequestReview[];
  checksState: string | null;
  checksSha: string | null;
  checksFailed: { name: string; url: string | null }[];
}

export type Told = Omit<PullRequestWatch, "branchUuid">;
export type Marks = Partial<Told>;
export const NOTHING_TOLD: Told = {
  startedAt: null, reviewToldAt: null, changesToldSha: null, conflictToldSha: null, checksToldSha: null, approvedToldSha: null, finishedTold: null,
  readySha: null, readySince: null, readyToldSha: null, readyAssumed: false, hiddenSha: null, hiddenByUuid: null,
};

export const isFinishedStatus = (status: CountedStatus): status is "merged" | "closed" => status === "merged" || status === "closed";
const isOpen = (status: CountedStatus) => status === "open" || status === "approved" || status === "draft";
const isNewestApproved = ({ approvedSha, headSha }: Pick<WatchedFacts, "approvedSha" | "headSha">) => approvedSha !== null && approvedSha === headSha;

const newReviews = ({ reviews }: Pick<WatchedFacts, "reviews">, { reviewToldAt }: Told) => reviews.filter(({ submittedAt }) => !reviewToldAt || submittedAt > reviewToldAt);

/** The requests for changes that still count: their reviewer didn't approve later. `reviews`: newest first. */
export function standingRequests<R extends { author: string | null; state: string }>(reviews: R[]): R[] {
  const approvedBy = new Set<string | null>();
  return reviews.filter(({ author, state }) => {
    if (state === "approved") approvedBy.add(author);
    return state === "changes_requested" && !approvedBy.has(author);
  });
}

/** The review requests that the message names for `changes_requested`: the new ones, or else the newest one. */
export function changeRequests(facts: WatchedFacts, told: Told): PullRequestReview[] {
  const reviews = standingRequests(facts.reviews);
  const fresh = newReviews({ reviews }, told);
  return fresh.length ? fresh : reviews.slice(0, 1);
}

/** The new approval whose comments the message names for `approved`. */
export function approvalWithComments(facts: WatchedFacts, told: Told): PullRequestReview | undefined {
  const newest = newReviews(facts, told).find(({ state }) => state === "approved");
  return newest?.hasComments ? newest : undefined;
}

/** The new reviews with comments that the message doesn't name in another line already. */
export function otherReviews(facts: WatchedFacts, told: Told, news: PullRequestNews[]): PullRequestReview[] {
  const named = [
    ...(news.includes("changes_requested") ? changeRequests(facts, told) : []),
    ...(news.includes("approved") ? [approvalWithComments(facts, told)] : []),
  ];
  return newReviews(facts, told).filter((review) => review.hasComments && !named.includes(review));
}

/** What is new about a pull request. `to`: a person isn't told about an approval or a merge, because the person merges. */
export function newsOf(facts: WatchedFacts, told: Told, taskFinished: boolean, to: "agent" | "person" = "agent"): PullRequestNews[] {
  const { status, headSha } = facts;
  if (isFinishedStatus(status)) {
    return told.finishedTold !== status && !taskFinished && (status === "closed" || to === "agent") ? [status] : [];
  }
  if (!facts.fromHost || !isOpen(status) || headSha === null) return [];
  // After a push, the request of an earlier review still counts. Only a newer one is news, or each push of the fix would wake the agent.
  const isNewRequest = told.changesToldSha === null || newReviews({ reviews: standingRequests(facts.reviews) }, told).length > 0;
  const news: PullRequestNews[] = [
    ...(facts.changesRequested && told.changesToldSha !== headSha && isNewRequest ? ["changes_requested" as const] : []),
    ...(facts.hasConflict && told.conflictToldSha !== headSha ? ["conflict" as const] : []),
    ...(facts.checksState === "failed" && facts.checksSha === headSha && told.checksToldSha !== headSha ? ["checks_failed" as const] : []),
    ...(to === "agent" && !taskFinished && isNewestApproved(facts) && !facts.changesRequested && told.approvedToldSha !== headSha ? ["approved" as const] : []),
  ];
  if (!otherReviews(facts, told, news).length) return news;
  return news[0] === "changes_requested" ? ["changes_requested", "review", ...news.slice(1)] : ["review", ...news];
}

/** Everything that a message says, so that it isn't said again. */
export function marksAfter(facts: WatchedFacts, told: Told, news: PullRequestNews[]): Marks {
  const { headSha, status, reviews: [newest] } = facts;
  return {
    ...(newest && (!told.reviewToldAt || newest.submittedAt > told.reviewToldAt) && { reviewToldAt: newest.submittedAt }),
    ...(news.includes("changes_requested") && { changesToldSha: headSha }),
    ...(news.includes("conflict") && { conflictToldSha: headSha }),
    ...(news.includes("checks_failed") && { checksToldSha: headSha }),
    ...(news.includes("approved") && { approvedToldSha: headSha }),
    ...(isFinishedStatus(status) && { finishedTold: status }),
  };
}

/** What no longer holds, so that it is told when it happens again. An unknown conflict or status changes nothing. */
export function clearedMarks(facts: WatchedFacts, told: Told): Marks {
  // Also a request that came and went between two passes.
  const isRequested = facts.changesRequested || newReviews(facts, told).some(({ state }) => state === "changes_requested");
  // The quiet start counts an approval as told before its commit can be read.
  const isOfOlderCommit = !facts.approvalUnread && facts.approvedSha !== null && !isNewestApproved(facts);
  return {
    ...(told.approvedToldSha !== null && (isRequested || (isOfOlderCommit && told.approvedToldSha === facts.headSha)) && { approvedToldSha: null }),
    ...(told.conflictToldSha !== null && facts.fromHost && facts.hasConflict === false && { conflictToldSha: null }),
    ...(told.finishedTold !== null && isOpen(facts.status) && { finishedTold: null }),
  };
}

/** For a record from before the workspace was connected: all facts of the first read count as told. `told`: what was told without a connection. */
export function quietMarks(facts: WatchedFacts, told: Told): Marks {
  const { headSha, status, reviews: [newest] } = facts;
  // Also an approval whose commit isn't known. The status alone doesn't say so for a draft.
  const isApproved = isNewestApproved(facts) || facts.approvalUnread || (facts.approvedSha === null && status === "approved");
  // Assumes that a merge the host doesn't know about yet is possible. `assumptionMarks` takes that back when it isn't.
  const { ready } = readyState({ ...facts, approvedSha: isApproved ? headSha : null, canMerge: facts.canMerge ?? true });
  const wasTold = told.readyToldSha === headSha;
  return {
    reviewToldAt: newest?.submittedAt ?? null,
    changesToldSha: facts.changesRequested ? headSha : null,
    // Also while they are unknown: the host often works them out only after the first question, and checks are read in turns.
    conflictToldSha: facts.hasConflict === false ? null : headSha,
    checksToldSha: headSha,
    approvedToldSha: isApproved ? headSha : null,
    readyToldSha: ready || wasTold ? headSha : null,
    readyAssumed: ready && !wasTold && (facts.canMerge === null || facts.approvalUnread),
    finishedTold: isFinishedStatus(status) ? status : null,
  };
}

// ===== Ready to merge =====

/** What a pull request still needs before a person can merge it. `final_review` and `new_commits` are for one that several tasks share. */
export type MissingForMerge = "status_unknown" | "draft" | "changes_requested" | "approval" | "approval_of_newest_commit" | "final_review" | "new_commits"
  | "merge_not_allowed" | "merge_unknown";
export interface Readiness { ready: boolean; missing: MissingForMerge[] }

/** What the Git host says about the merge itself. */
export const missingMerge = (canMerge: boolean | null): MissingForMerge[] => canMerge ? [] : [canMerge === null ? "merge_unknown" : "merge_not_allowed"];

/** Whether a pull request of one task can be merged. Merged or closed: not ready, and nothing is missing. */
export function readyState(facts: Pick<WatchedFacts, "status" | "headSha" | "approvedSha" | "changesRequested" | "canMerge">): Readiness {
  const { status, approvedSha, changesRequested, canMerge } = facts;
  if (isFinishedStatus(status)) return { ready: false, missing: [] };
  if (status === "unknown") return { ready: false, missing: ["status_unknown"] };
  const missing: MissingForMerge[] = [
    ...(status === "draft" ? ["draft" as const] : []),
    ...(changesRequested ? ["changes_requested" as const] : []),
    ...(isNewestApproved(facts) ? [] : [approvedSha === null ? "approval" as const : "approval_of_newest_commit" as const]),
    ...missingMerge(canMerge),
  ];
  return { ready: !missing.length, missing };
}

/** Since which commit it is ready. While only the host's word on the merge is missing, nothing changes: it often doesn't know for a moment. */
export function readyMarks({ ready, missing }: Readiness, headSha: string | null, told: Told, now: Date): Marks {
  if (ready && headSha !== null) return told.readySha === headSha ? {} : { readySha: headSha, readySince: now };
  if (told.readySha === null || (told.readySha === headSha && missing.length === 1 && missing[0] === "merge_unknown")) return {};
  return { readySha: null, readySince: null };
}

/** Settles what the quiet start assumed: it was right when the pull request is ready, and wrong when the host says something else. */
export function assumptionMarks({ canMerge }: Pick<WatchedFacts, "canMerge">, { ready, missing }: Readiness, told: Told): Marks {
  if (!told.readyAssumed) return {};
  if (ready) return { readyAssumed: false };
  const isWrong = canMerge === false || missing.includes("changes_requested") || missing.includes("approval_of_newest_commit");
  return isWrong ? { readyAssumed: false, readyToldSha: null } : {};
}
