// Who reviews an item. chorus_request_review without a reviewer and the review role of
// chorus_recommend_team_agent both choose from the candidates this file returns.
//
// The candidates are members of a private Team. Callers expose one chosen reviewer or a
// reason, never the list.

import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import type { ProjectAgentTeamDto, ProjectTeamMember } from "@/types/project-agent-team";
import { agentLimitStates } from "./plan-limit.service";
import { canActorAccessProject } from "./project-access.service";
import { resolveWorkAuthors, reviewTeamFor, type ReviewTarget } from "./review-verdict.service";

/** Why nobody can be picked: the first step that leaves no candidate. */
export type NoReviewerReason = "no_reviewer" | "only_author" | "offline" | "plan_limit";

export interface ReviewCandidates {
  candidates: ProjectTeamMember[];
  /** Null when there are candidates. */
  reason: NoReviewerReason | null;
}

export interface ReviewCandidateOptions {
  /** The project of the item. A Team of another project may reach it through the Idea's lineage. */
  projectUuid: string;
  /** The agent that asks. It never reviews its own request. */
  callerUuid?: string | null;
  /** The Team to choose from, when the caller has it already. Otherwise the Team that applies to the item. */
  team?: ProjectAgentTeamDto | null;
}

/**
 * The reviewers that can take the item now: eligible review members of the Team that applies who can
 * reach the project, without the authors and the caller, the offline ones, and those at their plan-limit stop.
 */
export async function reviewCandidates(
  target: ReviewTarget, { projectUuid, callerUuid, team: givenTeam }: ReviewCandidateOptions,
): Promise<ReviewCandidates> {
  const none = (reason: NoReviewerReason): ReviewCandidates => ({ candidates: [], reason });
  const team = givenTeam === undefined ? await reviewTeamFor(target) : givenTeam;

  let members = team?.roles.review.filter(({ eligible }) => eligible) ?? [];
  if (team && team.projectUuid !== projectUuid) {
    // Team members share an owner. On another project, each one must be able to post the verdict.
    const reach = await Promise.all(members.map(({ agentUuid }) =>
      canActorAccessProject(target.companyUuid, { type: "agent", uuid: agentUuid }, projectUuid, "editor")));
    members = members.filter((_member, index) => reach[index]);
  }
  if (!members.length) return none("no_reviewer");

  const authors = await resolveWorkAuthors(prisma, target);
  members = members.filter(({ agentUuid }) =>
    agentUuid !== callerUuid && !authors.some(({ type, uuid }) => type === "agent" && uuid === agentUuid));
  if (!members.length) return none("only_author");

  members = members.filter(({ online }) => online);
  if (!members.length) return none("offline");

  const limits = await agentLimitStates(target.companyUuid, members.map(({ agentUuid }) => agentUuid));
  members = members.filter(({ agentUuid }) => limits.get(agentUuid) !== "stop");
  if (!members.length) return none("plan_limit");

  return { candidates: members, reason: null };
}

/** One `review_requested` activity of an item, as the routing reads it. */
export interface ReviewRequestRecord {
  uuid: string;
  round: number | null;
  reviewedVersion: string | null;
  /** For a whole-idea review of one shared branch: the branch, and `full` or `new_commits`. */
  branch: string | null;
  reviewKind: string | null;
  reviewerUuid: string | null;
  commentUuid: string | null;
  sessionId: string | null;
  /** Stored with the wake of the reviewer. Until then the call that made the request is still sending it. */
  turnUuid: string | null;
  createdAt: Date;
  /** False once the wake of its reviewer failed, or a later call ended the request unsent. Such a request is never open and never answered. */
  delivered: boolean;
  /** Delivered, not replaced by a later call, and without a verdict from its reviewer. */
  open: boolean;
}

function field(value: Prisma.JsonValue, key: string): Prisma.JsonValue | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value[key] : undefined;
}

/** The review requests of an item, newest first. */
export async function reviewRequestsOf(
  target: ReviewTarget, db: ExtendedTransactionClient = prisma,
): Promise<ReviewRequestRecord[]> {
  const activities = await db.activity.findMany({
    where: { ...target, action: "review_requested" },
    orderBy: { id: "desc" },
    select: { uuid: true, value: true, createdAt: true },
  });
  if (!activities.length) return [];
  const answered = new Set((await db.reviewVerdict.findMany({
    where: { companyUuid: target.companyUuid, reviewRequestUuid: { in: activities.map(({ uuid }) => uuid) } },
    select: { reviewRequestUuid: true },
  })).map(({ reviewRequestUuid }) => reviewRequestUuid));
  return activities.map(({ uuid, value, createdAt }) => {
    const text = (key: string) => {
      const found = field(value, key);
      return typeof found === "string" ? found : null;
    };
    const round = field(value, "round");
    const delivered = field(value, "delivered") !== false;
    return {
      uuid,
      round: typeof round === "number" ? round : null,
      reviewedVersion: text("reviewedVersion"),
      branch: text("branch"),
      reviewKind: text("reviewKind"),
      reviewerUuid: text("reviewerUuid"),
      commentUuid: text("commentUuid"),
      sessionId: text("sessionId"),
      turnUuid: text("turnUuid"),
      createdAt,
      delivered,
      open: delivered && field(value, "replaced") !== true && !answered.has(uuid),
    };
  });
}

/** A request counts as delivered once its reviewer has a wake turn. One that a call stored and never sent does not. */
const reachedReviewer = ({ delivered, turnUuid }: ReviewRequestRecord) => delivered && turnUuid !== null;

/**
 * The reviewer of the previous round: the one the last delivered request went to. Without a request,
 * the agent that posted the last recorded verdict, which is how a review by a sub-agent shows up.
 */
export async function previousReviewerUuid(
  target: ReviewTarget, requests?: ReviewRequestRecord[],
): Promise<string | null> {
  const requested = (requests ?? await reviewRequestsOf(target)).find(reachedReviewer)?.reviewerUuid;
  if (requested) return requested;
  const verdict = await prisma.reviewVerdict.findFirst({
    where: { ...target, startedByType: "agent" },
    orderBy: { comment: { id: "desc" } },
    select: { startedByUuid: true },
  });
  return verdict?.startedByUuid ?? null;
}

/** The candidates with the fewest running sessions. More than one is a tie on load. */
export function lowestLoad(candidates: ProjectTeamMember[]): ProjectTeamMember[] {
  const minimum = Math.min(...candidates.map(({ activeCount }) => activeCount));
  return candidates.filter(({ activeCount }) => activeCount === minimum);
}

/**
 * One reviewer out of a non-empty list, never a tie: the reviewer of the previous round, then the lowest
 * load, then the one whose last request is oldest, then the lowest UUID.
 */
export async function pickReviewer(
  target: ReviewTarget, candidates: ProjectTeamMember[], requests?: ReviewRequestRecord[],
): Promise<ProjectTeamMember> {
  const previous = await previousReviewerUuid(target, requests);
  const preferred = candidates.find(({ agentUuid }) => agentUuid === previous);
  if (preferred) return preferred;
  const tied = lowestLoad(candidates);
  if (tied.length === 1) return tied[0];

  const asked = await prisma.$queryRaw<{ reviewerUuid: string; last: number }[]>`
    SELECT value->>'reviewerUuid' AS "reviewerUuid", MAX(id) AS "last"
    FROM "Activity"
    WHERE "companyUuid" = ${target.companyUuid} AND action = 'review_requested'
      AND value->>'reviewerUuid' = ANY(${tied.map(({ agentUuid }) => agentUuid)}::text[])
      AND value->'delivered' IS DISTINCT FROM 'false'::jsonb AND value->>'turnUuid' IS NOT NULL
    GROUP BY 1`;
  // A reviewer that was never asked comes first.
  const last = new Map(asked.map(({ reviewerUuid, last }) => [reviewerUuid, Number(last)]));
  return [...tied].sort((a, b) =>
    (last.get(a.agentUuid) ?? 0) - (last.get(b.agentUuid) ?? 0) || (a.agentUuid < b.agentUuid ? -1 : 1))[0];
}
