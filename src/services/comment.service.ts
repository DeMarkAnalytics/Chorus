// src/services/comment.service.ts
// Comment Service Layer (ARCHITECTURE.md §3.1 Service Layer)
// UUID-Based Architecture: All operations use UUIDs

import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { resolveEntityProjectUuid } from "@/services/project-access.service";
import {
  batchResolveActorIdentities,
  validateTargetExists,
  type TargetType,
} from "@/lib/uuid-resolver";
import * as mentionService from "@/services/mention.service";
import * as activityService from "@/services/activity.service";
import { eventBus, type RealtimeEvent } from "@/lib/event-bus";
import logger from "@/lib/logger";
import type { AuthContext } from "@/types/auth";
import { checkAdminRelays, enqueueAdminRelays } from "./external-comms/admin-relay-enqueue";
import type { SlackPostInfo } from "./external-comms/slack-format";
import { slackSettings } from "@/services/external-comms/slack-settings";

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
};

// Map raw Comment rows to the response format, resolving author display names.
async function toCommentResponses(
  rawComments: RawComment[],
  companyUuid: string,
): Promise<CommentResponse[]> {
  const identities = await batchResolveActorIdentities(companyUuid, rawComments.map(comment => ({ type: comment.authorType, uuid: comment.authorUuid })), true);
  return Promise.all(
    rawComments.map(async (c) => {
      const author = identities.get(`${c.authorType}:${c.authorUuid}`);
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
  /** A short version for Slack. Chorus keeps the full content. */
  slackText?: string;
  /** How the caller can shorten a post that is too long for Slack. */
  slackLengthAdvice?: string;
  /** Set only by the structured review-request service; see mention.service. */
  reviewAnchor?: { agentUuid: string; sessionAnchorHint: string };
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
  /** Returned only on creation when the caller supplied a Slack reply hint. */
  replyToCommentUuidUsed?: boolean;
  /** Returned only on creation, when the post goes to Slack or the caller supplied a short version for it. */
  slack?: { queued: false } | { queued: true } & SlackPostInfo;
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

type StoredCommentParams = Omit<CommentCreateParams, "targetType"> & { targetType: TargetType | "schedule" };

async function insertComment(
  db: Pick<typeof prisma, "comment">,
  { companyUuid, targetType, targetUuid, content, authorType, authorUuid }: StoredCommentParams,
) {
  return db.comment.create({
    data: { companyUuid, targetType, targetUuid, content, authorType, authorUuid },
    select: COMMENT_SELECT,
  });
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
) {
  const taskComment = { ...params, targetType: "task" } as const;
  await insertComment(db, taskComment);
  return { publish: () => publishCommentChange(taskComment, projectUuid) };
}

export async function storeExternalCommentInTx(
  tx: ExtendedTransactionClient,
  params: StoredCommentParams,
  projectUuid: string,
) {
  const comment = await insertComment(tx, params);
  return { uuid: comment.uuid, publish: () => publishCommentChange(params, projectUuid) };
}

const slackMentionsOf = ({ authorType, content }: Pick<CommentCreateParams, "authorType" | "content">) =>
  authorType === "agent" && slackSettings().enabled ? mentionService.parseMentions(content) : [];

/** Refuses a post that createComment would refuse as too long for Slack, for callers that change something first. */
export async function checkSlackLength(
  params: Pick<CommentCreateParams, "companyUuid" | "targetType" | "targetUuid" | "content" | "authorType" | "authorUuid" | "slackText">,
): Promise<void> {
  const mentions = slackMentionsOf(params);
  if (mentions.length) await checkAdminRelays(prisma, params, mentions, params);
}

export async function createComment(params: CommentCreateParams): Promise<CommentResponse> {
  const { companyUuid, targetType, targetUuid, content, authorType, authorUuid, reviewAnchor } = params;
  const exists = await validateTargetExists(targetType, targetUuid, companyUuid);
  if (!exists) {
    throw new Error(`Target ${targetType} with UUID ${targetUuid} not found`);
  }

  const slackMentions = slackMentionsOf(params);
  const { comment, relay } = slackMentions.length ? await prisma.$transaction(async tx => {
    const row = await insertComment(tx, params);
    const relay = await enqueueAdminRelays(tx, {
      companyUuid, targetType, targetUuid, authorUuid, commentUuid: row.uuid, replyToCommentUuid: params.replyToCommentUuid,
    }, slackMentions, params, params.slackLengthAdvice);
    return { comment: row, relay };
  }) : { comment: await insertComment(prisma, params), relay: undefined };
  const [response] = await toCommentResponses([comment], companyUuid);
  if (params.replyToCommentUuid !== undefined) response.replyToCommentUuidUsed = relay?.hintUsed === true;
  if (relay) response.slack = { queued: true, ...relay.slack };
  else if (params.slackText !== undefined) response.slack = { queued: false };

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
  reviewAnchor?: { agentUuid: string; sessionAnchorHint: string },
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
