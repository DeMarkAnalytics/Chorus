// src/services/comment.service.ts
// Comment Service Layer (ARCHITECTURE.md §3.1 Service Layer)
// UUID-Based Architecture: All operations use UUIDs

import { randomUUID } from "node:crypto";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { computeProjectAccess, levelAtLeast, resolveEntityProjectUuid } from "@/services/project-access.service";
import { visibleDescriptionRevision } from "./description-mention-revision";
import {
  batchResolveActorIdentities,
  validateTargetExists,
  type ActorIdentity,
  type TargetType,
} from "@/lib/uuid-resolver";
import { SYSTEM_ACTOR } from "@/lib/system-actor";
import * as mentionService from "@/services/mention.service";
import * as activityService from "@/services/activity.service";
import { eventBus, type RealtimeEvent } from "@/lib/event-bus";
import logger from "@/lib/logger";
import { ApiError } from "@/lib/api-handler";
import { parseVerdict, type Verdict } from "@/lib/review-verdict";
import { isReviewTargetType, lockReviewTarget, recordVerdictInTx, type ReviewRelation } from "./review-verdict.service";
import type { AuthContext } from "@/types/auth";
import { enqueueAdminRelays } from "./external-comms/admin-relay-enqueue";
import { enabledProviders } from "@/services/external-comms/registry";

export interface CommentListParams {
  companyUuid: string;
  targetType: TargetType | "schedule";
  targetUuid: string;
  // Offset mode (used by the MCP `chorus_get_comments` tool and the offset REST
  // path): both present, newest-first.
  skip?: number;
  take?: number;
  // Cursor mode (additive): selected by the presence of `limit`. `cursor` is a
  // comment uuid; the page returned is strictly older than it (newest-first).
  cursor?: string | null;
  limit?: number;
}

// Cursor-mode result extends the offset shape with continuation metadata. Offset
// mode keeps returning exactly `{ comments, total }` (byte-for-byte unchanged).
export interface CommentListResult {
  comments: CommentResponse[];
  total: number;
  nextCursor?: string | null;
  hasMore?: boolean;
}

// Shared column projection so cursor and offset modes return identical row shapes.
const COMMENT_SELECT = {
  uuid: true,
  targetType: true,
  targetUuid: true,
  content: true,
  authorType: true,
  authorUuid: true,
  createdAt: true,
  updatedAt: true,
  reviewVerdict: { select: { verdict: true, relation: true, requested: true } },
} as const;

type RawComment = {
  uuid: string;
  targetType: string;
  targetUuid: string;
  content: string;
  authorType: string;
  authorUuid: string;
  createdAt: Date;
  updatedAt: Date;
  reviewVerdict?: { verdict: string; relation: string; requested: boolean } | null;
};

// Map raw Comment rows to the response format, resolving author display names.
async function toCommentResponses(
  rawComments: RawComment[],
  companyUuid: string,
): Promise<CommentResponse[]> {
  const identities = await batchResolveActorIdentities(companyUuid, rawComments.map(comment => ({ type: comment.authorType, uuid: comment.authorUuid })), true);
  return Promise.all(
    rawComments.map(async (c) => {
      const author: ActorIdentity | undefined = c.authorType === SYSTEM_ACTOR.type ? SYSTEM_ACTOR : identities.get(`${c.authorType}:${c.authorUuid}`);
      return {
        uuid: c.uuid,
        targetType: c.targetType,
        targetUuid: c.targetUuid,
        content: c.content,
        author: {
          type: c.authorType,
          uuid: c.authorUuid,
          name: author?.name ?? "Unknown",
          ...(author?.builtInKind ? { builtInKind: author.builtInKind } : {}),
          ...(c.authorType === "user" ? { avatarSeed: author?.avatarSeed ?? null } : {}),
        },
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
        ...(c.reviewVerdict && { review: {
          verdict: c.reviewVerdict.verdict as Verdict,
          relation: c.reviewVerdict.relation as ReviewRelation,
          shownAsReviewer: c.authorType === "agent" && !c.reviewVerdict.requested,
        } }),
      };
    })
  );
}

export interface CommentCreateParams {
  companyUuid: string;
  /** The author. Without it, a folder in a mention is ignored. */
  auth?: AuthContext;
  targetType: TargetType;
  targetUuid: string;
  content: string;
  authorType: "user" | "agent";
  authorUuid: string;
  replyToCommentUuid?: string;
  /** Only direct comments from the MCP tool, REST route, or dashboard action opt in. */
  mayBeVerdict?: boolean;
  reviewRequestUuid?: string;
  /** Set only by the structured review-request service; see mention.service. */
  reviewAnchor?: mentionService.ReviewAnchor & {
    expectedProjectUuid?: string;
    /** Stores the request with its comment, under the lock of the target. The result runs after the commit. */
    recordRequestInTx?: (db: ExtendedTransactionClient, commentUuid: string) => Promise<() => void>;
  };
}

export interface CommentDeleteParams {
  companyUuid: string;
  commentUuid: string;
  actingUserUuid: string;
}

// Comment response format (using UUIDs)
export interface CommentResponse {
  uuid: string;
  targetType: string;
  targetUuid: string;
  content: string;
  author: {
    type: string;
    uuid: string;
    name: string;
    avatarSeed?: string | null;
    builtInKind?: string;
  };
  createdAt: string;
  updatedAt: string;
  review?: { verdict: Verdict; relation: ReviewRelation; shownAsReviewer: boolean };
  /** Returned only on creation when the caller supplied `replyToCommentUuid`. */
  replyToCommentUuidUsed?: boolean;
  /**
   * Present only for structured review requests: the named reviewer's notification
   * and queued wake turn, or null when the reviewer was not notified.
   */
  reviewDispatch?: { turnUuid: string | null; sessionId: string | null } | null;
}

// List comments.
//
// Two retrieval modes, selected by the presence of `limit`:
//   - Offset mode (skip/take): newest-first (`createdAt desc, id desc`), returns
//     `{ comments, total }`. Used by the MCP `chorus_get_comments` tool and the
//     offset REST path.
//   - Cursor mode (limit, optional cursor): newest-first (`createdAt desc, id desc`),
//     returns `{ comments, total, nextCursor, hasMore }`. The page is strictly older
//     than the `cursor` comment (a comment uuid); an unresolvable cursor degrades to
//     the newest page. Used for the comment component's infinite scroll.
export async function listComments(
  params: CommentListParams
): Promise<CommentListResult> {
  const { companyUuid, targetType, targetUuid, limit } = params;

  // Validate target exists
  const exists = targetType === "schedule"
    ? await resolveEntityProjectUuid(companyUuid, targetType, targetUuid)
    : await validateTargetExists(targetType, targetUuid, companyUuid);
  if (!exists) {
    return limit !== undefined
      ? { comments: [], total: 0, nextCursor: null, hasMore: false }
      : { comments: [], total: 0 };
  }

  if (limit !== undefined) {
    return listCommentsCursor(params, limit);
  }

  const { skip, take } = params;
  const where = { companyUuid, targetType, targetUuid };

  const [rawComments, total] = await Promise.all([
    prisma.comment.findMany({
      where,
      skip,
      take,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: COMMENT_SELECT,
    }),
    prisma.comment.count({ where }),
  ]);

  const comments = await toCommentResponses(rawComments, companyUuid);
  return { comments, total };
}

// Cursor-mode page: newest-first, strictly older than `cursor`. Fetches `limit + 1`
// rows to detect whether more remain; the cursor row itself is excluded via Prisma's
// `skip: 1`. An unresolvable cursor (not a comment of this target) is ignored so a
// stale client cursor degrades to the newest page instead of throwing.
async function listCommentsCursor(
  params: CommentListParams,
  limit: number
): Promise<CommentListResult> {
  const { companyUuid, targetType, targetUuid, cursor } = params;
  const where = { companyUuid, targetType, targetUuid };

  // A cursor is usable only if it resolves to a comment of THIS target. Otherwise
  // ignore it (newest page). `findFirst` scoped to `where` enforces both checks.
  let useCursor = false;
  if (cursor) {
    const cursorRow = await prisma.comment.findFirst({
      where: { ...where, uuid: cursor },
      select: { uuid: true },
    });
    useCursor = cursorRow !== null;
  }

  const [rawComments, total] = await Promise.all([
    prisma.comment.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(useCursor ? { cursor: { uuid: cursor as string }, skip: 1 } : {}),
      select: COMMENT_SELECT,
    }),
    prisma.comment.count({ where }),
  ]);

  const hasMore = rawComments.length > limit;
  const pageRows = hasMore ? rawComments.slice(0, limit) : rawComments;
  const nextCursor = hasMore ? pageRows[pageRows.length - 1].uuid : null;

  const comments = await toCommentResponses(pageRows, companyUuid);
  return { comments, total, nextCursor, hasMore };
}

type StoredCommentParams = Omit<CommentCreateParams, "targetType" | "authorType"> & {
  targetType: TargetType | "schedule";
  /** `system`: a comment that Chorus writes itself. No route or tool can ask for it. */
  authorType: CommentCreateParams["authorType"] | typeof SYSTEM_ACTOR.type;
};

async function insertComment(
  db: Pick<typeof prisma, "comment">,
  { companyUuid, targetType, targetUuid, content, authorType, authorUuid }: StoredCommentParams,
  { createdAt, revision }: { createdAt?: Date; revision?: number } = {},
) {
  return db.comment.create({
    data: {
      companyUuid, targetType, targetUuid, content, authorType, authorUuid,
      ...(createdAt && { createdAt }),
      ...(revision !== undefined && { visibleDescriptionRevision: revision }),
    },
    select: COMMENT_SELECT,
  });
}

async function insertOrdinaryComment(params: StoredCommentParams): Promise<RawComment> {
  const { companyUuid, targetType, targetUuid, content, authorType, authorUuid } = params;
  if (authorType !== "user" || (targetType !== "task" && targetType !== "idea")) {
    return insertComment(prisma, params);
  }

  // Read the committed revision in the insert's snapshot. A separate read could
  // become stale while a description edit commits before this comment is saved.
  const createdAt = new Date().toISOString();
  const [row] = await prisma.$queryRaw<RawComment[]>`
    INSERT INTO "Comment" (
      "uuid", "companyUuid", "targetType", "targetUuid", "content", "authorType", "authorUuid",
      "createdAt", "updatedAt", "visibleDescriptionRevision"
    )
    SELECT ${randomUUID()}, ${companyUuid}, ${targetType}, ${targetUuid}, ${content}, ${authorType}, ${authorUuid},
      ${createdAt}::timestamptz AT TIME ZONE 'UTC', ${createdAt}::timestamptz AT TIME ZONE 'UTC', "descriptionMentionRevision"
    FROM (
      SELECT "descriptionMentionRevision" FROM "Task"
        WHERE ${targetType} = 'task' AND "uuid" = ${targetUuid} AND "companyUuid" = ${companyUuid}
      UNION ALL
      SELECT "descriptionMentionRevision" FROM "Idea"
        WHERE ${targetType} = 'idea' AND "uuid" = ${targetUuid} AND "companyUuid" = ${companyUuid}
    ) AS source
    RETURNING "uuid", "targetType", "targetUuid", "content", "authorType", "authorUuid", "createdAt", "updatedAt"
  `;
  if (!row) throw new ApiError("NOT_FOUND", `Target ${targetType} with UUID ${targetUuid} not found`, 404);
  return row;
}

function publishCommentChange(
  { companyUuid, targetType, targetUuid, authorUuid }: StoredCommentParams,
  projectUuid: string,
) {
  eventBus.emitChange({
    companyUuid,
    projectUuid,
    entityType: targetType as RealtimeEvent["entityType"],
    entityUuid: targetUuid,
    action: "updated",
    actorUuid: authorUuid,
  });
}

// Generated text is literal. The caller validates the target in the same
// transaction and publishes its change only after commit.
export async function createGeneratedTaskCommentInTx(
  db: Pick<typeof prisma, "comment">,
  params: Omit<CommentCreateParams, "targetType" | "reviewAnchor">,
  projectUuid: string,
  revision?: number,
) {
  const taskComment = { ...params, targetType: "task" } as const;
  const { uuid } = await insertComment(db, taskComment, { revision: params.authorType === "user" ? revision : undefined });
  return { uuid, publish: () => publishCommentChange(taskComment, projectUuid) };
}

/**
 * Notifies the people and agents that a stored comment mentions, as `createComment` does for its own comment.
 * For a comment written inside a transaction: call it after the commit, with the stored text.
 */
export async function dispatchCommentMentions(
  comment: Pick<CommentCreateParams, "companyUuid" | "targetType" | "targetUuid" | "content" | "authorType" | "authorUuid" | "auth"> & { uuid: string },
): Promise<mentionService.MentionDelivery[]> {
  const { companyUuid, targetType, targetUuid, uuid, content, authorType, authorUuid, auth } = comment;
  return processCommentMentions(companyUuid, targetType, targetUuid, uuid, content, authorType, authorUuid, auth);
}

/**
 * A comment from "Chorus" itself. The text is stored as it is: a mention in it notifies nobody.
 * The caller validates the target in the same transaction and calls `publish` after the commit.
 */
export async function createSystemCommentInTx(
  db: Pick<typeof prisma, "comment">,
  params: Pick<CommentCreateParams, "companyUuid" | "targetType" | "targetUuid" | "content">,
  projectUuid: string,
) {
  const comment = { ...params, authorType: SYSTEM_ACTOR.type, authorUuid: SYSTEM_ACTOR.uuid };
  const { uuid } = await insertComment(db, comment);
  return { uuid, publish: () => publishCommentChange(comment, projectUuid) };
}

export async function storeExternalCommentInTx(
  tx: ExtendedTransactionClient,
  params: StoredCommentParams,
  projectUuid: string,
) {
  const comment = await insertComment(tx, params);
  return { uuid: comment.uuid, publish: () => publishCommentChange(params, projectUuid) };
}

export async function createComment(params: CommentCreateParams): Promise<CommentResponse> {
  const { companyUuid, targetType, targetUuid, content, authorType, authorUuid, reviewAnchor } = params;
  const exists = await validateTargetExists(targetType, targetUuid, companyUuid);
  if (!exists) {
    throw new Error(`Target ${targetType} with UUID ${targetUuid} not found`);
  }

  const relayedMentions = authorType === "agent" && enabledProviders().length
    ? mentionService.parseMentions(content) : [];
  const target = (params.mayBeVerdict || reviewAnchor) && isReviewTargetType(targetType) ? { companyUuid, targetType, targetUuid } : null;
  const verdict = target && params.mayBeVerdict ? parseVerdict(content) : null;
  if (params.reviewRequestUuid !== undefined && (!target || !verdict)) {
    throw new ApiError("BAD_REQUEST", "A review request ID requires a verdict on a review target", 400);
  }

  const { comment, hintUsed, publishRequest } = verdict || reviewAnchor || relayedMentions.length ? await prisma.$transaction(async tx => {
    if (target && (verdict || reviewAnchor)) {
      const projectUuid = await lockReviewTarget(tx, target);
      if (reviewAnchor?.expectedProjectUuid && projectUuid !== reviewAnchor.expectedProjectUuid) {
        throw new ApiError("CONFLICT", "Review target moved before the request was posted", 409);
      }
      if (params.auth) {
        const { level } = await computeProjectAccess(params.auth, projectUuid, tx);
        if (level === "none") throw new ApiError("NOT_FOUND", "Review target not found", 404);
        if (!levelAtLeast(level, "editor")) throw new ApiError("FORBIDDEN", "Editor access required to post a review verdict", 403);
      }
    }
    // User review comments reach this path with the task or idea locked by lockReviewTarget.
    // The separate revision read and insert therefore see the same description.
    const revision = authorType === "user" ? await visibleDescriptionRevision(tx, companyUuid, targetType, targetUuid) : undefined;
    const row = await insertComment(tx, params, { createdAt: verdict ? new Date() : undefined, revision });
    const reviewVerdict = target && verdict
      ? await recordVerdictInTx(tx, target, row, { type: authorType, uuid: authorUuid }, verdict, params.reviewRequestUuid)
      : null;
    const publishRequest = target ? await reviewAnchor?.recordRequestInTx?.(tx, row.uuid) : undefined;
    const hintUsed = relayedMentions.length ? await enqueueAdminRelays(tx, {
      companyUuid, targetType, targetUuid, authorUuid, commentUuid: row.uuid, replyToCommentUuid: params.replyToCommentUuid,
    }, relayedMentions) : false;
    return { comment: { ...row, reviewVerdict }, hintUsed, publishRequest };
  }) : {
    comment: await insertOrdinaryComment(params),
    hintUsed: false,
    publishRequest: undefined,
  };
  publishRequest?.();
  const [response] = await toCommentResponses([comment], companyUuid);
  if (params.replyToCommentUuid !== undefined) response.replyToCommentUuidUsed = hintUsed === true;

  resolveProjectUuid(targetType, targetUuid, companyUuid).then((projectUuid) => {
    if (projectUuid) publishCommentChange(params, projectUuid);
  }).catch(() => {});

  // Ordinary mentions are fire-and-forget; a structured review waits for dispatch.
  const mentionWork = processCommentMentions(
    companyUuid,
    targetType,
    targetUuid,
    comment.uuid,
    content,
    authorType,
    authorUuid,
    params.auth,
    reviewAnchor,
  );
  if (reviewAnchor) {
    const delivery = (await mentionWork).find((entry) => entry.recipientUuid === reviewAnchor.agentUuid);
    return { ...response, reviewDispatch: delivery ? { turnUuid: delivery.turnUuid, sessionId: delivery.sessionId } : null };
  }
  mentionWork.catch((err) => logger.error({ err }, "Failed to process comment mentions"));

  return response;
}

/**
 * Delete a comment when the acting dashboard user owns its author identity.
 *
 * The comment lookup and owned-Agent check are company-scoped. Mention rows are
 * derived from the comment, so both resources are removed in one transaction.
 * All authorization/missing-target failures use the same error to avoid leaking
 * whether a comment exists in another company.
 */
export async function deleteComment({
  companyUuid,
  commentUuid,
  actingUserUuid,
}: CommentDeleteParams): Promise<void> {
  const comment = await prisma.comment.findFirst({
    where: { uuid: commentUuid, companyUuid },
    select: {
      uuid: true,
      targetType: true,
      targetUuid: true,
      authorType: true,
      authorUuid: true,
    },
  });

  if (!comment) {
    throw new Error("Comment cannot be deleted");
  }

  let canDelete =
    comment.authorType === "user" && comment.authorUuid === actingUserUuid;

  if (!canDelete && comment.authorType === "agent") {
    const ownedAgent = await prisma.agent.findFirst({
      where: {
        uuid: comment.authorUuid,
        companyUuid,
        ownerUuid: actingUserUuid,
      },
      select: { uuid: true },
    });
    canDelete = ownedAgent !== null;
  }

  if (!canDelete) {
    throw new Error("Comment cannot be deleted");
  }

  const projectUuid = await resolveProjectUuid(
    comment.targetType,
    comment.targetUuid,
    companyUuid,
  );
  if (!projectUuid) {
    throw new Error("Comment cannot be deleted");
  }

  await prisma.$transaction(async (tx) => {
    await tx.mention.deleteMany({
      where: {
        companyUuid,
        sourceType: "comment",
        sourceUuid: comment.uuid,
      },
    });

    const deleted = await tx.comment.deleteMany({
      where: { uuid: comment.uuid, companyUuid },
    });
    if (deleted.count !== 1) {
      throw new Error("Comment cannot be deleted");
    }
  });

  eventBus.emitChange({
    companyUuid,
    projectUuid,
    entityType: comment.targetType as RealtimeEvent["entityType"],
    entityUuid: comment.targetUuid,
    action: "updated",
    actorUuid: actingUserUuid,
  });
}

export interface CommentAuthor {
  type: string;
  uuid: string;
  name: string;
  avatarSeed?: string | null;
  owner?: { uuid: string; name: string };
}

export interface CommentWithOwner extends Omit<CommentResponse, "author"> {
  author: CommentAuthor;
}

/**
 * Batch resolve agent owners for a list of comments.
 * 2 queries max: Agent table + User table.
 */
export async function resolveAgentOwners(
  comments: CommentResponse[]
): Promise<CommentWithOwner[]> {
  const agentUuids = [
    ...new Set(
      comments
        .filter((c) => c.author.type === "agent")
        .map((c) => c.author.uuid)
    ),
  ];

  if (agentUuids.length === 0) {
    return comments.map((c) => ({ ...c, author: { ...c.author } }));
  }

  // Query 1: Get agent -> ownerUuid mapping
  const agents = await prisma.agent.findMany({
    where: { uuid: { in: agentUuids } },
    select: { uuid: true, ownerUuid: true },
  });

  const agentToOwnerUuid = new Map<string, string>();
  const ownerUuids: string[] = [];
  for (const agent of agents) {
    if (agent.ownerUuid) {
      agentToOwnerUuid.set(agent.uuid, agent.ownerUuid);
      ownerUuids.push(agent.ownerUuid);
    }
  }

  // Query 2: Get owner names
  const ownerNameMap = new Map<string, string>();
  if (ownerUuids.length > 0) {
    const owners = await prisma.user.findMany({
      where: { uuid: { in: [...new Set(ownerUuids)] } },
      select: { uuid: true, name: true, email: true },
    });
    for (const owner of owners) {
      ownerNameMap.set(owner.uuid, owner.name || owner.email || "Unknown");
    }
  }

  return comments.map((c) => {
    const author: CommentAuthor = { ...c.author };
    if (c.author.type === "agent") {
      const ownerUuid = agentToOwnerUuid.get(c.author.uuid);
      if (ownerUuid) {
        const ownerName = ownerNameMap.get(ownerUuid);
        if (ownerName) {
          author.owner = { uuid: ownerUuid, name: ownerName };
        }
      }
    }
    return { ...c, author };
  });
}

// Resolve projectUuid from a comment target entity (company-scoped).
// Delegates to the shared project-access resolver.
export async function resolveProjectUuid(
  targetType: string,
  targetUuid: string,
  companyUuid: string
): Promise<string | null> {
  if (!["task", "idea", "proposal", "document"].includes(targetType)) return null;
  return resolveEntityProjectUuid(companyUuid, targetType, targetUuid);
}

// Resolve entity title from a target type and UUID
async function resolveEntityTitle(
  targetType: string,
  targetUuid: string
): Promise<string> {
  switch (targetType) {
    case "task": {
      const task = await prisma.task.findUnique({ where: { uuid: targetUuid }, select: { title: true } });
      return task?.title ?? "Unknown Task";
    }
    case "idea": {
      const idea = await prisma.idea.findUnique({ where: { uuid: targetUuid }, select: { title: true } });
      return idea?.title ?? "Unknown Idea";
    }
    case "proposal": {
      const proposal = await prisma.proposal.findUnique({ where: { uuid: targetUuid }, select: { title: true } });
      return proposal?.title ?? "Unknown Proposal";
    }
    case "document": {
      const doc = await prisma.document.findUnique({ where: { uuid: targetUuid }, select: { title: true } });
      return doc?.title ?? "Unknown Document";
    }
    default:
      return "Unknown";
  }
}

// Process @mentions from a comment (called after createComment)
async function processCommentMentions(
  companyUuid: string,
  targetType: string,
  targetUuid: string,
  commentUuid: string,
  content: string,
  authorType: string,
  authorUuid: string,
  auth?: AuthContext,
  reviewAnchor?: mentionService.ReviewAnchor,
): Promise<mentionService.MentionDelivery[]> {
  const mentions = mentionService.parseMentions(content);
  if (mentions.length === 0) return [];

  const projectUuid = await resolveProjectUuid(targetType, targetUuid, companyUuid);
  if (!projectUuid) return [];

  const entityTitle = await resolveEntityTitle(targetType, targetUuid);

  const notified = await mentionService.createMentions({
    companyUuid,
    sourceType: "comment",
    sourceUuid: commentUuid,
    content,
    actorType: authorType,
    actorUuid: authorUuid,
    projectUuid,
    entityTitle,
    auth,
    ...(reviewAnchor ? { reviewAnchor } : {}),
  });

  // Log mention activity for each mentioned user/agent
  for (const mention of mentions) {
    if (mention.type === authorType && mention.uuid === authorUuid) continue; // skip self
    await activityService.createActivity({
      companyUuid,
      projectUuid,
      targetType: targetType as activityService.TargetType,
      targetUuid,
      actorType: authorType,
      actorUuid: authorUuid,
      action: "mentioned",
      value: {
        mentionedType: mention.type,
        mentionedUuid: mention.uuid,
        mentionedName: mention.displayName,
        sourceType: "comment",
        sourceUuid: commentUuid,
      },
    });
  }
  return notified;
}

// Batch get comment counts
export async function batchCommentCounts(
  companyUuid: string,
  targetType: TargetType,
  targetUuids: string[]
): Promise<Record<string, number>> {
  if (targetUuids.length === 0) return {};

  const counts = await prisma.comment.groupBy({
    by: ["targetUuid"],
    where: {
      companyUuid,
      targetType,
      targetUuid: { in: targetUuids },
    },
    _count: { targetUuid: true },
  });

  const result: Record<string, number> = {};
  for (const uuid of targetUuids) {
    result[uuid] = 0;
  }
  for (const item of counts) {
    result[item.targetUuid] = item._count.targetUuid;
  }
  return result;
}
