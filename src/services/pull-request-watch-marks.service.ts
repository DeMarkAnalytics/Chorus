// What is remembered of each watched pull request, and the quiet start for those from before the workspace was connected.
import type { IdeaBranch } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { enqueuePullRequestNotice } from "@/services/external-comms/user-notices-enqueue";
import type { PullRequestReview } from "@/services/git-hosts/provider";
import type { Recipient } from "@/services/idea-notice.service";
import { isUnmerged, loadReviewGroups, lockReviewState, reviewFacts } from "@/services/pull-request-review.service";
import { NOTHING_TOLD, quietMarks, readyMarks, type Marks, type WatchedFacts } from "@/services/pull-request-rules";
import type { ResearchDb } from "@/services/research-eligibility.service";

export function watchedFacts(row: IdeaBranch, options: { connected: boolean }): WatchedFacts {
  const { status, source, headSha, canMerge } = reviewFacts(row, options);
  const reviews = (row.reviews ?? []) as unknown as (Omit<PullRequestReview, "submittedAt"> & { submittedAt: string })[];
  // Next to a report, what the host said earlier about reviews and checks is out of date.
  if (source !== "host") {
    return {
      status, fromHost: false, headSha, canMerge, hasConflict: null, changesRequested: false, approvedSha: null, approvalUnread: false, reviews: [],
      checksState: null, checksSha: null, checksFailed: [],
    };
  }
  return {
    status, fromHost: true, headSha, canMerge, hasConflict: row.hasConflict, changesRequested: row.changesRequested ?? false, approvedSha: row.approvedSha,
    approvalUnread: row.approvalUnread,
    reviews: reviews.map((review) => ({ ...review, submittedAt: new Date(review.submittedAt) })),
    checksState: row.checksState, checksSha: row.checksSha, checksFailed: (row.checksFailed ?? []) as unknown as WatchedFacts["checksFailed"],
  };
}

/** "Not now" counts for the person who chose it: the idea can get another one. */
export const notHiddenBy = (userUuid: string, sha: string) =>
  ({ OR: [{ hiddenSha: null }, { hiddenSha: { not: sha } }, { hiddenByUuid: null }, { hiddenByUuid: { not: userUuid } }] });

export const saveMarks = (db: ResearchDb, branchUuid: string, marks: Marks) =>
  db.pullRequestWatch.upsert({ where: { branchUuid }, create: { branchUuid, ...marks }, update: marks });

/**
 * Saves that the person was told that a pull request can be merged, for one of its own and for a shared one: it can become the other
 * kind later. `person`: also gets it in the connected messenger. null when the messages are turned off.
 */
export async function markReadyAsTold(
  tx: ResearchDb, { companyUuid, branchUuid, sha }: { companyUuid: string; branchUuid: string; sha: string }, person: Recipient | null, toldAt: Date,
): Promise<void> {
  const told = await tx.pullRequestWatch.findUnique({ where: { branchUuid } }) ?? NOTHING_TOLD;
  await saveMarks(tx, branchUuid, { ...readyMarks({ ready: true, missing: [] }, sha, told, toldAt), readyToldSha: sha, readyAssumed: false });
  await tx.pullRequestReviewState.upsert({ where: { branchUuid }, create: { branchUuid, readyToldAt: toldAt }, update: { readyToldAt: toldAt } });
  if (person) await enqueuePullRequestNotice(tx, { companyUuid, branchUuid, sha }, person.uuid);
}

/** What the quiet start assumed was wrong, so it is told later. For a shared pull request, the review state remembers that. */
export const forgetAssumedReady = (tx: ResearchDb, branchUuid: string) =>
  tx.pullRequestReviewState.updateMany({ where: { branchUuid }, data: { readyToldAt: null } });

/** A newer review of a shared pull request makes it news again. */
export const isReadyTold = (readyToldAt: Date | null | undefined, reviewedAt: Date | null): boolean =>
  Boolean(readyToldAt && !(reviewedAt && readyToldAt < reviewedAt));

/** Everything that the messages about shared pull requests would say now about these ones. The final review of a group stays due. */
async function countSharedAsTold(tx: ResearchDb, companyUuid: string, ideaUuid: string, branchUuids: string[], now: Date): Promise<void> {
  const loaded = await loadReviewGroups(tx, companyUuid, ideaUuid);
  const states = await tx.pullRequestReviewState.findMany({ where: { branchUuid: { in: branchUuids } }, select: { branchUuid: true, readyToldAt: true } });
  const isUnknown = (branchUuid: string) => loaded.some(({ records }) => records.some(({ uuid, facts }) => uuid === branchUuid && facts.canMerge === null));
  // A replacement can be in two groups, and it is told when it is ready in both.
  const canBeReady = (branchUuid: string) => loaded.every(({ group }) => group.pullRequests.every((pullRequest) =>
    pullRequest.branchUuid !== branchUuid || pullRequest.state === "ready" || (pullRequest.state === "in_review" && isUnknown(branchUuid))));
  for (const { group } of loaded) {
    const quiet = group.pullRequests.filter(({ branchUuid }) => branchUuids.includes(branchUuid));
    for (const { branchUuid, headSha, reviewedSha, reviewedAt, size } of quiet) {
      const isUncovered = headSha !== reviewedSha && group.pullRequests.some((other) => other.reviewedSha);
      const isReady = canBeReady(branchUuid);
      const wasTold = isReadyTold(states.find((row) => row.branchUuid === branchUuid)?.readyToldAt, reviewedAt ? new Date(reviewedAt) : null);
      await saveMarks(tx, branchUuid, { ...(isReady && { readyToldSha: headSha }), readyAssumed: isReady && !wasTold && isUnknown(branchUuid) });
      const marks = {
        ...(isReady && { readyToldAt: now }),
        ...(size?.tooLarge && { sizeToldAt: now }),
        ...(isUncovered && { unreviewedSince: now, unreviewedToldAt: now }),
      };
      if (Object.keys(marks).length) await tx.pullRequestReviewState.upsert({ where: { branchUuid }, create: { branchUuid, ...marks }, update: marks });
    }
    if (group.canLeaveDraft && quiet.some((pullRequest) => isUnmerged(pullRequest) && pullRequest.state === "draft")) {
      const marks = { canLeaveSince: now, leaveDraftToldAt: now };
      await tx.ideaReviewGroup.upsert({
        where: { ideaUuid_branch: { ideaUuid, branch: group.branch } }, create: { ideaUuid, branch: group.branch, ...marks }, update: marks,
      });
    }
  }
}

/** `none`: the host wasn't read since the workspace is watched, so nothing is told yet. `quiet`: the pull request was recorded before that. */
const startOf = (
  { createdAt, prRecordedAt, hostReadAt }: Pick<IdeaBranch, "createdAt" | "prRecordedAt" | "hostReadAt">, watchedSince: Date | undefined,
): "none" | "quiet" | "loud" => {
  if (!watchedSince || !hostReadAt || hostReadAt < watchedSince) return "none";
  return (prRecordedAt ?? createdAt) < watchedSince ? "quiet" : "loud";
};

/** Since when each host of the company is watched. */
const watchStarts = async (db: ResearchDb, companyUuid: string) =>
  new Map((await db.gitHostWatchStart.findMany({ where: { companyUuid } })).map(({ hostId, watchedSince }) => [hostId, watchedSince]));

/** Whether the host was read a moment ago and the watch of this pull request is only about to start. */
export const isAboutToStart = async (db: ResearchDb, row: IdeaBranch, hostId: string): Promise<boolean> =>
  row.hostReadAt !== null && startOf(row, (await watchStarts(db, row.companyUuid)).get(hostId)) !== "none";

/**
 * Starts the watch of each pull request that the host was read for since the workspace is watched. For a record from before that,
 * everything known now counts as told. Call it before anything that tells people or agents about the pull requests of an idea.
 */
export async function startWatches(ideaUuid: string): Promise<void> {
  const unstarted = (db: ResearchDb) => db.ideaBranch.findMany({
    where: { repository: { ideaUuid }, prNumber: { not: null }, hostReadAt: { not: null }, watches: { none: { startedAt: { not: null } } } },
    include: { repository: { select: { hostId: true } }, watches: true },
  });
  const found = await unstarted(prisma);
  const [first] = found;
  if (!first) return;
  const { companyUuid } = first;
  const watchedSince = await watchStarts(prisma, companyUuid);
  // A pull request that was finished before is never read again, so its watch never starts.
  if (found.every((row) => startOf(row, watchedSince.get(row.repository.hostId)) === "none")) return;
  await prisma.$transaction(async (tx) => {
    await lockReviewState(tx, ideaUuid);
    const now = new Date();
    const quiet: string[] = [];
    for (const { repository, watches: [told = NOTHING_TOLD], ...row } of await unstarted(tx)) {
      const start = startOf(row, watchedSince.get(repository.hostId));
      if (start === "none") continue;
      if (start === "quiet") quiet.push(row.uuid);
      // `connected`: what counts here is what the host said.
      await saveMarks(tx, row.uuid, { startedAt: now, ...(start === "quiet" && quietMarks(watchedFacts({ ...row, hostError: null }, { connected: true }), told)) });
    }
    if (!quiet.length) return;
    await countSharedAsTold(tx, companyUuid, ideaUuid, quiet, now);
    // A set that waits for one of them says so on its page.
    await tx.ideaBranch.updateMany({ where: { uuid: { in: quiet }, hostStatus: "closed", closedNotifiedAt: null }, data: { closedNotifiedAt: now } });
  });
}
