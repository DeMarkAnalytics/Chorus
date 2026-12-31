// Structured Team review requests (chorus_request_review). The ONLY way a wake is
// routed into a purpose-scoped `review:<type>:<uuid>` session: free comment text never
// switches session purpose. The server validates the request, renders the familiar
// human-readable envelope as a normal comment, and threads the review anchor to the
// named reviewer's wake alone.

import { randomUUID } from "node:crypto";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import type { AuthContext } from "@/types/auth";
import { formatSessionAnchor, type SessionAnchorEntityType } from "@/lib/session-anchor";
import { buildMentionMarker, escapeMentions } from "@/lib/mention-format";
import { oneLine } from "@/lib/one-line";
import * as commentService from "@/services/comment.service";
import * as activityService from "@/services/activity.service";
import { resolveDirectIdeaUuid } from "@/services/lineage.service";
import { resolveAssigneeAgentUuid } from "@/lib/uuid-resolver";
import { getIdeaTeamProductDelegate } from "@/services/idea-team.service";
import { findLiveRuns } from "@/services/daemon-execution.service";
import { MERGED_TURN_STATUS } from "@/services/daemon-session.service";
import { enrichAgentLiveness, type Mentionable } from "@/services/mention.service";
import { computeProjectAccess, filterRecipientsByProjectAccess, levelAtLeast } from "@/services/project-access.service";

import {
  pickReviewer, reviewCandidates, reviewRequestsOf, type NoReviewerReason, type ReviewRequestRecord,
} from "./review-picker.service";
import { getReviewScope, isUnmerged, listReviewGroups } from "./pull-request-review.service";
import { getReviewVersion, lockReviewTarget, resolveWorkAuthors, type ReviewTargetType } from "./review-verdict.service";
export type { ReviewTargetType } from "./review-verdict.service";

export interface RequestReviewParams {
  companyUuid: string;
  actorUuid: string;
  auth?: AuthContext;
  targetType: ReviewTargetType;
  targetUuid: string;
  /** Without it, Chorus picks the reviewer and may answer `self_review`. */
  reviewerUuid?: string;
  round: number;
  note?: string;
  /** For an idea with shared pull requests: the branch to review, and whether to review all of it or only the new commits. */
  branch?: string;
  reviewKind?: "full" | "new_commits";
}

/** `no_idea`: the item belongs to no Idea. `not_delivered`: the picked reviewer could not be woken. */
export type SelfReviewReason = NoReviewerReason | "no_idea" | "not_delivered";

export type RequestReviewResult =
  | {
    decision: "requested"; reviewRequestUuid: string; commentUuid: string | null;
    targetType: ReviewTargetType; targetUuid: string; reviewerUuid: string; round: number;
    sessionId: string | null; turnUuid: string | null;
  }
  /** Nobody else can review now: the agent that asked starts its own reviewer sub-agent. */
  | { decision: "self_review"; reason: SelfReviewReason };

export class ReviewRequestError extends Error {}

/** Another call recorded a request for the item after this one had looked. The call decides again. */
class ConcurrentReviewRequest extends Error {}

export const MAX_REVIEW_ROUNDS = 3;
/** How long a stored request may wait for the wake of its reviewer before another call takes it for lost. */
const DISPATCH_MS = 10_000;
const DISPATCH_POLL_MS = 100;
/** Clients that report their runs without the session, also the run of a review. */
const SESSIONLESS_CLIENT_TYPES = ["openclaw", "hermes"];
const KIND: Record<ReviewTargetType, string> = { task: "task", proposal: "proposal", idea: "code" };

async function agentName(companyUuid: string, uuid: string | null): Promise<string> {
  if (!uuid) return "unknown";
  return (await prisma.agent.findFirst({ where: { uuid, companyUuid }, select: { name: true } }))?.name ?? "unknown";
}

interface ReviewTarget { projectUuid: string; title: string; assigneeType?: string | null; assigneeUuid?: string | null }

async function targetProject(companyUuid: string, targetType: ReviewTargetType, targetUuid: string): Promise<ReviewTarget | null> {
  const where = { uuid: targetUuid, companyUuid };
  const select = { projectUuid: true, title: true } as const;
  if (targetType === "task") return prisma.task.findFirst({ where, select: { ...select, assigneeType: true, assigneeUuid: true } });
  if (targetType === "proposal") return prisma.proposal.findFirst({ where, select });
  return prisma.idea.findFirst({ where, select });
}

async function isOnline(companyUuid: string, agent: { uuid: string; name: string }): Promise<boolean> {
  const presence: Mentionable[] = [{ uuid: agent.uuid, name: agent.name, type: "agent" }];
  await enrichAgentLiveness(companyUuid, presence);
  return presence[0].online === true;
}

/** Adds fields to the stored value of review requests. A replaced or undelivered request keeps its other fields. */
async function patchRequests(db: ExtendedTransactionClient, companyUuid: string, uuids: string[], patch: Record<string, unknown>) {
  if (!uuids.length) return;
  await db.$executeRaw`
    UPDATE "Activity" SET value = COALESCE(value, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb
    WHERE "companyUuid" = ${companyUuid} AND action = 'review_requested' AND uuid = ANY(${uuids}::text[])`;
}

/** What the reviewer of a shared branch has to know, as lines of the request. `branch` and `reviewKind` are null when nothing is shared. */
interface RequestScope { branch: string | null; reviewKind: "full" | "new_commits" | null; lines: string[] }

const quoted = (text: string) => escapeMentions(oneLine(text));

async function requestScope({ companyUuid, targetType, targetUuid, branch, reviewKind }: RequestReviewParams): Promise<RequestScope> {
  const none: RequestScope = { branch: null, reviewKind: null, lines: [] };
  if (targetType !== "idea") {
    if (branch !== undefined || reviewKind !== undefined) throw new ReviewRequestError("branch and reviewKind are only for the review of an idea");
    const scope = targetType === "task" ? await getReviewScope(prisma, companyUuid, targetUuid) : null;
    return scope ? { ...none, lines: [
      ...scope.branches.flatMap(({ branchNameWarning }) => branchNameWarning ?? []).slice(0, 1),
      ...scope.branches.map((found) => `Shared branch: ${quoted(found.branch)} in ${quoted(found.repository)}, pull request: ${quoted(found.pullRequestUrl ?? "none yet")}`),
      `Commits of this task: only those with the line "${scope.commitLine}"`,
    ] } : none;
  }
  const groups = await listReviewGroups(prisma, { companyUuid, ideaUuid: targetUuid });
  const unfinished = groups.filter(({ merged }) => !merged);
  const group = branch === undefined ? unfinished[0] : groups.find((found) => found.branch === branch);
  if (branch === undefined && unfinished.length > 1) {
    throw new ReviewRequestError(`this idea has several branches that are not merged; name one in branch: ${unfinished.map((found) => found.branch).join(", ")}`);
  }
  if (!group) {
    if (branch === undefined && reviewKind === undefined) return none;
    throw new ReviewRequestError(branch === undefined ? "this idea has no shared branch to review" : "branch is not in reviewGroups of this idea");
  }
  const open = group.pullRequests.filter(isUnmerged);
  if (group.pullRequests.length && !open.length) throw new ReviewRequestError("every recorded pull request of this branch is merged or closed; record the open one before you ask for its review");
  const hasReview = open.some(({ reviewedSha }) => reviewedSha);
  if (reviewKind === "new_commits" && !hasReview) throw new ReviewRequestError("no open pull request of this branch has a passed review yet; ask for a full review");
  const kind = reviewKind ?? (hasReview ? "new_commits" : "full");
  return { branch: group.branch, reviewKind: kind, lines: [
    `Shared branch: ${quoted(group.branch)}`,
    `Review kind: ${kind} (${kind === "full" ? "the whole diff of each open pull request" : "only the commits after the reviewed one, and the whole diff of a pull request without one"})`,
    ...open.map(({ url, repository, number, reviewedSha }) => `Open pull request: ${quoted(url ?? `${repository}#${number}`)}, reviewed commit: ${reviewedSha ?? "none"}`),
  ] };
}

const openOnly = (requests: ReviewRequestRecord[], branch: string | null) => requests.filter((request) => request.open && request.branch === branch);

/**
 * The requests of an item, once no other call is still waking the reviewer of one. A request is stored
 * before that wake, so a call at the same moment waits for its outcome instead of answering too early.
 */
async function settledRequests(target: { companyUuid: string; targetType: ReviewTargetType; targetUuid: string }) {
  for (let waited = 0; ; waited += DISPATCH_POLL_MS) {
    const requests = await reviewRequestsOf(target);
    const sending = requests.some(({ open, turnUuid, createdAt }) => open && !turnUuid && Date.now() - createdAt.getTime() < DISPATCH_MS);
    if (!sending || waited >= DISPATCH_MS) return requests;
    await new Promise((resolve) => setTimeout(resolve, DISPATCH_POLL_MS));
  }
}

/**
 * True when the reviewer's turn is over and nothing goes on with the review. A turn that is not found counts as
 * still going: a missing wake is easier to repair than two reviews.
 */
async function reviewStopped(
  { companyUuid, targetType, targetUuid }: { companyUuid: string; targetType: ReviewTargetType; targetUuid: string }, turnUuid: string | null,
): Promise<boolean> {
  if (!turnUuid) return false;
  const turn = await prisma.daemonSessionTurn.findFirst({
    where: { uuid: turnUuid, session: { companyUuid } },
    select: { seq: true, status: true, session: { select: { uuid: true, agentUuid: true, sessionId: true, directIdeaUuid: true } } },
  });
  if (!turn || turn.status === "pending" || turn.status === "running") return false;
  const { uuid: sessionUuid, agentUuid, sessionId, directIdeaUuid } = turn.session;
  // An older turn is one of an earlier round, unless this turn was merged into it.
  const goesOn = await prisma.daemonSessionTurn.findFirst({
    where: { sessionUuid, status: { in: ["pending", "running"] }, ...(turn.status !== MERGED_TURN_STATUS && { seq: { gt: turn.seq } }) },
    select: { uuid: true },
  });
  if (goesOn) return false;
  // A resumed run can have no turn in this session. From other clients, a run without a session is not the review.
  const withoutSession = await prisma.daemonConnection.findMany({
    where: { companyUuid, agentUuid, clientType: { in: SESSIONLESS_CLIENT_TYPES } }, select: { uuid: true, clientType: true },
  });
  const openClaw = withoutSession.filter(({ clientType }) => clientType === "openclaw");
  const runs = await findLiveRuns(companyUuid, { agentUuid, OR: [
    { sessionId },
    { sessionId: "", entityType: targetType, entityUuid: targetUuid, connectionUuid: { in: withoutSession.map(({ uuid }) => uuid) } },
    // OpenClaw reports a wake that it got by its turn as a run on the Idea of the session.
    ...(directIdeaUuid ? [{ sessionId: "", entityType: "idea", entityUuid: directIdeaUuid, connectionUuid: { in: openClaw.map(({ uuid }) => uuid) } }] : []),
  ] });
  return runs.length === 0;
}

export async function requestReview(params: RequestReviewParams): Promise<RequestReviewResult> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await requestReviewOnce(params);
    } catch (error) {
      if (!(error instanceof ConcurrentReviewRequest)) throw error;
      if (attempt === 2) throw new ReviewRequestError("other review requests for this item kept arriving at the same moment; call again");
    }
  }
}

async function requestReviewOnce(params: RequestReviewParams): Promise<RequestReviewResult> {
  const { companyUuid, actorUuid, targetType, targetUuid, reviewerUuid, round, note } = params;
  if (!Number.isInteger(round) || round < 1) {
    throw new ReviewRequestError(`round must be an integer from 1 to ${MAX_REVIEW_ROUNDS}`);
  }
  if (round > MAX_REVIEW_ROUNDS) {
    throw new ReviewRequestError(
      `round ${round} is over the limit of ${MAX_REVIEW_ROUNDS} review rounds; stop the review loop and ask a person to decide, do not review it yourself`,
    );
  }
  if (reviewerUuid === actorUuid) {
    throw new ReviewRequestError("reviewer must be a different agent; review your own work in a fresh sub-agent instead");
  }
  const target = await targetProject(companyUuid, targetType, targetUuid);
  if (!target) throw new ReviewRequestError(`${targetType} ${targetUuid} not found`);
  // The answers below say something about a private Team, so the caller is checked before any of them.
  if (params.auth && !levelAtLeast((await computeProjectAccess(params.auth, target.projectUuid)).level, "editor")) {
    throw new ReviewRequestError("Editor access required to request a review");
  }
  const directIdeaUuid = await resolveDirectIdeaUuid(companyUuid, targetType, targetUuid);
  if (!directIdeaUuid) {
    if (!reviewerUuid) return { decision: "self_review", reason: "no_idea" };
    throw new ReviewRequestError(`${targetType} ${targetUuid} has no direct Idea; review requests need Idea lineage`);
  }

  const reviewTarget = { companyUuid, targetType, targetUuid };
  const scope = await requestScope(params);
  const requests = await settledRequests(reviewTarget);
  // Each shared branch of an idea has its own review, so a request for one says nothing about another.
  const open = openOnly(requests, scope.branch);
  const seenOpen = new Map(open.map(({ uuid, turnUuid }) => [uuid, turnUuid]));
  const version = await getReviewVersion(prisma, reviewTarget);
  // A request without a turn after the wait was never sent: the call that stored it stopped, or is very late.
  const sameWork = (request: ReviewRequestRecord) =>
    request.round === round && request.reviewedVersion === version && request.reviewKind === scope.reviewKind && request.turnUuid !== null;
  const alreadyRequested = (request: ReviewRequestRecord): RequestReviewResult => ({
    decision: "requested", reviewRequestUuid: request.uuid, commentUuid: request.commentUuid, targetType, targetUuid,
    reviewerUuid: request.reviewerUuid!, round, sessionId: request.sessionId, turnUuid: request.turnUuid,
  });

  let reviewer: { uuid: string; name: string };
  if (reviewerUuid) {
    const named = await prisma.agent.findFirst({ where: { uuid: reviewerUuid, companyUuid }, select: { uuid: true, name: true } });
    if (!named) throw new ReviewRequestError(`reviewer agent ${reviewerUuid} not found`);
    const allowed = await filterRecipientsByProjectAccess(companyUuid, target.projectUuid, [{ type: "agent", uuid: named.uuid }]);
    if (allowed.length === 0) throw new ReviewRequestError(`reviewer ${named.name} has no access to this project`);
    const authors = await resolveWorkAuthors(prisma, reviewTarget);
    if (authors.some(({ type, uuid }) => type === "agent" && uuid === named.uuid)) {
      throw new ReviewRequestError(`reviewer ${named.name} is an author of this ${targetType}; an author never reviews their own work`);
    }
    reviewer = named;
    const existing = open.find((request) => sameWork(request) && request.reviewerUuid === named.uuid);
    if (existing && !(await reviewStopped(reviewTarget, existing.turnUuid)) && await isOnline(companyUuid, named)) return alreadyRequested(existing);
  } else {
    const { candidates, reason } = await reviewCandidates(reviewTarget, { projectUuid: target.projectUuid, callerUuid: actorUuid });
    const existing = open.find((request) => sameWork(request) && candidates.some(({ agentUuid }) => agentUuid === request.reviewerUuid));
    if (existing && !(await reviewStopped(reviewTarget, existing.turnUuid))) return alreadyRequested(existing);
    if (reason) {
      // Nobody waits for a request whose reviewer is gone, whose review has stopped, or whose work has changed.
      if (open.length) {
        await prisma.$transaction(async (tx) => {
          await lockReviewTarget(tx, reviewTarget);
          await replaceOpenRequests(tx, reviewTarget, scope.branch, seenOpen);
        });
      }
      return { decision: "self_review", reason };
    }
    const picked = await pickReviewer(reviewTarget, candidates, requests);
    reviewer = { uuid: picked.agentUuid, name: picked.agentName };
  }

  // Recipients come from authoritative assignments. A named request without them is a repair problem
  // for the caller. When Chorus picks the reviewer, the caller receives what nobody else is assigned to.
  const idea = await prisma.idea.findFirst({ where: { uuid: directIdeaUuid, companyUuid }, select: { assigneeType: true, assigneeUuid: true } });
  let passUuid = await resolveAssigneeAgentUuid(companyUuid, idea?.assigneeType ?? null, idea?.assigneeUuid ?? null);
  let passRole = "the orchestrator";
  if (!passUuid) {
    if (reviewerUuid) throw new ReviewRequestError(`Idea ${directIdeaUuid} has no agent orchestrator to receive the verdict; assign the Idea first`);
    passUuid = actorUuid;
    passRole = "the requester";
  }
  let failUuid = passUuid;
  let failRole = passRole;
  if (targetType === "task") {
    const developer = await resolveAssigneeAgentUuid(companyUuid, target.assigneeType ?? null, target.assigneeUuid ?? null);
    if (!developer && reviewerUuid) throw new ReviewRequestError(`task ${targetUuid} has no agent developer to receive a FAIL; assign the task first`);
    failUuid = developer ?? actorUuid;
    failRole = developer ? "the task developer" : "the requester";
  } else if (targetType === "proposal") {
    const delegate = await getIdeaTeamProductDelegate(companyUuid, directIdeaUuid);
    if (delegate) { failUuid = delegate; failRole = "the product delegate"; }
  }
  const kind = KIND[targetType];
  const reviewRequestUuid = randomUUID();
  const content = [
    `Team review request — ${kind}, round ${round}`,
    `Target: ${targetType} ${targetUuid} (${escapeMentions(target.title)})`,
    `Review request ID: ${reviewRequestUuid}`,
    `Reviewer protocol: load your host's installed ${kind === "code" ? "code" : kind}-reviewer instructions`,
    `Reviewer: ${buildMentionMarker(reviewer.name, "agent", reviewer.uuid)}`,
    `Expected recipient on PASS / PASS WITH NOTES: ${escapeMentions(await agentName(companyUuid, passUuid))} (agent ${passUuid}), ${passRole}`,
    `Expected recipient on FAIL: ${escapeMentions(await agentName(companyUuid, failUuid))} (agent ${failUuid}), ${failRole}`,
    ...scope.lines,
    ...(note?.trim() ? ["", note.trim()] : []),
  ].join("\n");

  const sessionAnchorHint = formatSessionAnchor("review", targetType as SessionAnchorEntityType, targetUuid);
  let recorded = false;
  let retired = false;
  // A request whose reviewer has a wake turn was delivered, whatever failed after that turn.
  const markUndelivered = () => prisma.$executeRaw`
    UPDATE "Activity" SET value = value || ${JSON.stringify({ delivered: false })}::jsonb
    WHERE "companyUuid" = ${companyUuid} AND action = 'review_requested' AND uuid = ${reviewRequestUuid}
      AND value->>'turnUuid' IS NULL`;
  let comment: commentService.CommentResponse;
  try {
    comment = await commentService.createComment({
      companyUuid, targetType, targetUuid, content, authorType: "agent", authorUuid: actorUuid, auth: params.auth,
      reviewAnchor: {
        agentUuid: reviewer.uuid,
        sessionAnchorHint,
        expectedProjectUuid: target.projectUuid,
        // Runs in the transaction that stores the comment, which holds the lock of the item. So of two
        // calls at the same moment, the second finds the request of the first and posts nothing.
        recordRequestInTx: async (tx, commentUuid) => {
          await replaceOpenRequests(tx, reviewTarget, scope.branch, seenOpen);
          const reviewedVersion = await getReviewVersion(tx, reviewTarget);
          const { publish } = await activityService.createActivityInTx(tx, {
            uuid: reviewRequestUuid, companyUuid, projectUuid: target.projectUuid, targetType, targetUuid,
            actorType: "agent", actorUuid, action: "review_requested",
            value: { kind, round, reviewedVersion, reviewerUuid: reviewer.uuid, commentUuid, ...(scope.branch && { branch: scope.branch, reviewKind: scope.reviewKind }) },
          });
          return () => { recorded = true; publish(); };
        },
        // The daemon can post as soon as its turn commits. Store the turn on the request with it.
        recordWakeInTx: async (tx, { turnUuid, sessionId }) => {
          if (sessionId !== sessionAnchorHint) throw new ReviewRequestError("Review wake resolved to an unexpected session");
          const lockedProjectUuid = await lockReviewTarget(tx, reviewTarget);
          if (lockedProjectUuid !== target.projectUuid) throw new ReviewRequestError("Review target moved during dispatch");
          if (params.auth && !levelAtLeast((await computeProjectAccess(params.auth, lockedProjectUuid, tx)).level, "editor")) {
            throw new ReviewRequestError("Editor access required to request a review");
          }
          // A later call can take this request for lost and retire it. Then its reviewer is not woken.
          const attached = await tx.$executeRaw`
            UPDATE "Activity" SET value = value || ${JSON.stringify({ sessionId, turnUuid })}::jsonb
            WHERE "companyUuid" = ${companyUuid} AND action = 'review_requested' AND uuid = ${reviewRequestUuid}
              AND value->'delivered' IS DISTINCT FROM 'false'::jsonb AND value->'replaced' IS DISTINCT FROM 'true'::jsonb`;
          if (attached !== 1) {
            retired = true;
            throw new ReviewRequestError("Review request was retired before its reviewer was woken");
          }
          return () => {};
        },
      },
    });
  } catch (error) {
    if (retired) throw new ConcurrentReviewRequest();
    if (recorded) await markUndelivered();
    throw error;
  }
  // Another call retired this request while its wake was on the way. That call's answer counts.
  if (retired) throw new ConcurrentReviewRequest();
  const dispatch = comment.reviewDispatch;
  if (dispatch?.turnUuid && dispatch.sessionId === sessionAnchorHint) {
    return {
      decision: "requested", reviewRequestUuid, commentUuid: comment.uuid, targetType, targetUuid,
      reviewerUuid: reviewer.uuid, round, sessionId: sessionAnchorHint, turnUuid: dispatch.turnUuid,
    };
  }
  // The request is stored, but its reviewer got no wake turn. It is never open and can't be answered.
  await markUndelivered();
  if (!reviewerUuid) return { decision: "self_review", reason: "not_delivered" };
  if (!dispatch) {
    throw new ReviewRequestError(`request comment ${comment.uuid} was posted but reviewer ${reviewer.name} could not be notified; no review was dispatched`);
  }
  throw new ReviewRequestError(`request comment ${comment.uuid} was posted but no review wake was queued for ${reviewer.name} (reviewer offline, notify-only, or wake creation failed); no review was dispatched — retry when the reviewer is online`);
}

/**
 * Ends the open requests of an item, or of one shared branch of an idea. Needs the lock of the item. A request that was sent is marked as
 * replaced: a late verdict still answers it. A request without a wake turn was never sent, so it is marked
 * as not delivered, and its wake is refused if it still arrives. A request that the call has not seen,
 * or one that got its wake turn since, means that another call was first: this call decides again.
 */
async function replaceOpenRequests(
  tx: ExtendedTransactionClient, target: { companyUuid: string; targetType: ReviewTargetType; targetUuid: string },
  branch: string | null, seen: Map<string, string | null>,
) {
  const current = openOnly(await reviewRequestsOf(target, tx), branch);
  if (current.some(({ uuid, turnUuid }) => !seen.has(uuid) || seen.get(uuid) !== turnUuid)) throw new ConcurrentReviewRequest();
  const uuids = (sent: boolean) => current.filter(({ turnUuid }) => (turnUuid !== null) === sent).map(({ uuid }) => uuid);
  await patchRequests(tx, target.companyUuid, uuids(true), { replaced: true });
  await patchRequests(tx, target.companyUuid, uuids(false), { delivered: false });
}
