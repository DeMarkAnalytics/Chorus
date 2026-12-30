import { createHash } from "node:crypto";
import { ApiError } from "@/lib/api-handler";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { resolveAssigneeAgentUuid } from "@/lib/uuid-resolver";
import type { Verdict } from "@/lib/review-verdict";
import type { Prisma } from "@/generated/prisma/client";
import { ideaSourceProposalUuids } from "./lineage.service";
import { getManagingIdeaTeam } from "./idea-team.service";
import { getProjectAgentTeam } from "./project-agent-team.service";
import { retiredInstanceOwner } from "./task-owner-change";
import { storedTaskSets } from "./task-set-drafts";

export const REVIEW_TARGET_TYPES = ["task", "proposal", "idea"] as const;
export type ReviewTargetType = (typeof REVIEW_TARGET_TYPES)[number];
export type ReviewTarget = { companyUuid: string; targetType: ReviewTargetType; targetUuid: string };
export type WorkAuthor = { type: "agent" | "user"; uuid: string };
export type ReviewRelation = "self" | "independent" | "unknown";

export function isReviewTargetType(type: string): type is ReviewTargetType {
  return REVIEW_TARGET_TYPES.some((candidate) => candidate === type);
}

function objectValue(value: Prisma.JsonValue): Prisma.JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

async function workAuthor(db: ExtendedTransactionClient, companyUuid: string, type: string | null, uuid: string | null, taskUuid?: string): Promise<WorkAuthor | null> {
  if (type === "user" && uuid) return { type, uuid };
  const agentUuid = await resolveAssigneeAgentUuid(companyUuid, type, uuid, db)
    ?? (type === "agent_instance" && uuid && taskUuid ? await retiredInstanceOwner(db, { companyUuid, uuid: taskUuid }, uuid) : null);
  return agentUuid ? { type: "agent", uuid: agentUuid } : null;
}

export async function resolveWorkAuthors(db: ExtendedTransactionClient, target: ReviewTarget): Promise<WorkAuthor[]> {
  const { companyUuid, targetType, targetUuid } = target;
  const where = { companyUuid, uuid: targetUuid };
  if (targetType === "proposal") {
    const proposal = await db.proposal.findFirst({ where, select: { createdByType: true, createdByUuid: true } });
    const author = proposal && await workAuthor(db, companyUuid, proposal.createdByType, proposal.createdByUuid);
    return author ? [author] : [];
  }

  const select = { uuid: true, assigneeType: true, assigneeUuid: true } as const;
  const proposalUuids = targetType === "idea" ? await ideaSourceProposalUuids(companyUuid, targetUuid, db) : [];
  const tasks = await db.task.findMany({
    where: targetType === "task" ? where : {
      companyUuid, isDesign: false, status: { not: "closed" },
      OR: [{ ideaUuid: targetUuid }, { proposalUuid: { in: proposalUuids } }],
    },
    select,
  });
  const previousOwners = await db.activity.findMany({
    where: {
      companyUuid, targetType: "task", targetUuid: { in: tasks.map(({ uuid }) => uuid) },
      action: { in: ["handed_off", "released"] },
    },
    select: { targetUuid: true, value: true },
  });
  const current = tasks.map(({ uuid, assigneeType, assigneeUuid }) => ({ taskUuid: uuid, type: assigneeType, uuid: assigneeUuid }));
  const previous = previousOwners.map(({ targetUuid, value }) => {
    const { previousAssigneeType, previousAssigneeUuid } = objectValue(value);
    return {
      taskUuid: targetUuid,
      type: typeof previousAssigneeType === "string" ? previousAssigneeType : null,
      uuid: typeof previousAssigneeUuid === "string" ? previousAssigneeUuid : null,
    };
  });
  const authors = await Promise.all([...current, ...previous].map(({ type, uuid, taskUuid }) => workAuthor(db, companyUuid, type, uuid, taskUuid)));
  return [...new Map(authors.flatMap((author) => author ? [[`${author.type}:${author.uuid}`, author] as const] : [])).values()];
}

async function taskReviewVersion(db: ExtendedTransactionClient, target: ReviewTarget, asOf?: Date): Promise<string | null> {
  const { companyUuid, targetUuid } = target;
  const activity = await db.activity.findFirst({
    where: {
      companyUuid, targetType: "task", targetUuid, action: "execution_started",
      AND: [
        { value: { path: ["to"], equals: "to_verify" } },
        { NOT: { value: { path: ["from"], equals: "to_verify" } } },
      ],
      ...(asOf && { createdAt: { lte: asOf } }),
    },
    orderBy: asOf ? [{ createdAt: "desc" }, { id: "desc" }] : { id: "desc" },
    select: { uuid: true },
  });
  return activity?.uuid ?? null;
}

export async function getReviewVersion(db: ExtendedTransactionClient, target: ReviewTarget): Promise<string | null> {
  const { companyUuid, targetType, targetUuid } = target;
  if (targetType === "idea") return null;
  if (targetType === "task") return taskReviewVersion(db, target);
  const proposal = await db.proposal.findFirst({
    where: { companyUuid, uuid: targetUuid },
    select: { description: true, documentDrafts: true, taskDrafts: true, taskSetDrafts: true },
  });
  if (!proposal) return null;
  const { taskSetDrafts, ...content } = proposal;
  // Left out without sets, so that the versions stored before sets existed stay current.
  const reviewed = storedTaskSets(taskSetDrafts).length ? { ...content, taskSetDrafts } : content;
  const canonical = JSON.stringify(reviewed, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
  return createHash("sha256").update(canonical).digest("hex");
}

/** Internal only. Callers expose review decisions, never another owner's private Team. */
export async function reviewTeamFor(target: ReviewTarget, db: ExtendedTransactionClient = prisma, taskIdeaUuid?: string | null) {
  const { companyUuid, targetType, targetUuid } = target;
  // A Quick Task can be relinked in the same request that verifies it.
  const team = targetType === "task" && taskIdeaUuid !== undefined
    ? taskIdeaUuid && await getManagingIdeaTeam(companyUuid, "idea", taskIdeaUuid, db)
    : await getManagingIdeaTeam(companyUuid, targetType, targetUuid, db);
  if (team) return team;

  const where = { companyUuid, uuid: targetUuid };
  const assignment = { projectUuid: true, assigneeType: true, assigneeUuid: true } as const;
  const proposal = targetType === "proposal"
    ? await db.proposal.findFirst({ where, select: { projectUuid: true, createdByType: true, createdByUuid: true } })
    : null;
  const item = proposal
    ? { projectUuid: proposal.projectUuid, assigneeType: proposal.createdByType, assigneeUuid: proposal.createdByUuid }
    : targetType === "task" ? await db.task.findFirst({ where, select: assignment })
      : targetType === "idea" ? await db.idea.findFirst({ where, select: assignment }) : null;
  if (!item) return null;
  const author = await workAuthor(db, companyUuid, item.assigneeType, item.assigneeUuid);
  if (!author) return null;
  const ownerUuid = author.type === "user" ? author.uuid
    : (await db.agent.findFirst({ where: { companyUuid, uuid: author.uuid }, select: { ownerUuid: true } }))?.ownerUuid;
  if (!ownerUuid) return null;
  // The owner may have lost access since configuring this Team.
  return getProjectAgentTeam({ type: "user", actorUuid: ownerUuid, companyUuid }, item.projectUuid, db, { missingAccess: "ignore" });
}

/** Serialize verdict writers on this target, and read its authors and version after any concurrent edits. */
export async function lockReviewTarget(db: ExtendedTransactionClient, { companyUuid, targetType, targetUuid }: ReviewTarget) {
  const rows = await (targetType === "task"
    ? db.$queryRaw<{ projectUuid: string }[]>`SELECT "projectUuid" FROM "Task" WHERE "companyUuid" = ${companyUuid} AND "uuid" = ${targetUuid} FOR UPDATE`
    : targetType === "proposal"
      ? db.$queryRaw<{ projectUuid: string }[]>`SELECT "projectUuid" FROM "Proposal" WHERE "companyUuid" = ${companyUuid} AND "uuid" = ${targetUuid} FOR UPDATE`
      : db.$queryRaw<{ projectUuid: string }[]>`SELECT "projectUuid" FROM "Idea" WHERE "companyUuid" = ${companyUuid} AND "uuid" = ${targetUuid} FOR UPDATE`);
  if (rows.length === 0) throw new ApiError("NOT_FOUND", "Review target not found", 404);
  return rows[0].projectUuid;
}

async function matchingRequest(db: ExtendedTransactionClient, target: ReviewTarget, author: WorkAuthor, requestUuid?: string) {
  const { companyUuid, targetType, targetUuid } = target;
  const [request] = author.type === "agent" ? await db.$queryRaw<Array<{
    uuid: string; value: Prisma.JsonValue; deliveredAt: Date;
  }>>`SELECT a.uuid, a.value, COALESCE(turn."createdAt", a."createdAt") AS "deliveredAt"
    FROM "Activity" a
    LEFT JOIN "DaemonSessionTurn" turn ON turn.uuid = a.value->>'turnUuid'
    WHERE a."companyUuid" = ${companyUuid} AND a."targetType" = ${targetType} AND a."targetUuid" = ${targetUuid}
      AND a.action = 'review_requested' AND a.value->>'reviewerUuid' = ${author.uuid}
      AND a.value->'delivered' IS DISTINCT FROM 'false'::jsonb
      AND (${requestUuid ?? null}::text IS NULL OR a.uuid = ${requestUuid ?? null})
      AND NOT EXISTS (SELECT 1 FROM "ReviewVerdict" v WHERE v."reviewRequestUuid" = a.uuid)
    ORDER BY "deliveredAt", a.id
    LIMIT 1` : [];
  if (requestUuid && !request) {
    throw new ApiError("BAD_REQUEST", "Review request is unavailable for this target and reviewer", 400);
  }
  return request;
}

export async function recordVerdictInTx(
  db: ExtendedTransactionClient,
  target: ReviewTarget,
  comment: { uuid: string; createdAt: Date },
  author: WorkAuthor,
  verdict: Verdict,
  requestUuid?: string,
) {
  const request = await matchingRequest(db, target, author, requestUuid);
  const authors = await resolveWorkAuthors(db, target);
  const relation: ReviewRelation = authors.length === 0 ? "unknown"
    : authors.some(({ type, uuid }) => author.type === type && author.uuid === uuid) ? "self" : "independent";
  const currentVersion = await getReviewVersion(db, target);
  const requestedVersion = request ? objectValue(request.value).reviewedVersion : undefined;
  let reviewedVersion = currentVersion;
  if (request) {
    if (target.targetType === "proposal" && typeof requestedVersion !== "string") {
      // Proposal versions are hashes. A request UUID cannot match one, and
      // keeps this fresh reply out of the historical null-version fallback.
      reviewedVersion = request.uuid;
    } else if (typeof requestedVersion === "string" || requestedVersion === null) {
      reviewedVersion = requestedVersion;
    } else if (target.targetType === "task") {
      reviewedVersion = await taskReviewVersion(db, target, request.deliveredAt);
    }
  }
  return db.reviewVerdict.create({
    data: {
      ...target,
      commentUuid: comment.uuid,
      verdict,
      startedByType: author.type,
      startedByUuid: author.uuid,
      requested: Boolean(request),
      reviewRequestUuid: request?.uuid,
      authors,
      relation,
      reviewedVersion,
      currentVersionOnFail: !requestUuid && verdict === "fail" && reviewedVersion !== currentVersion ? currentVersion : null,
      createdAt: comment.createdAt,
    },
  });
}
