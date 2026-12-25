import type { ExternalAdminThread } from "@/generated/prisma/client";
import type { ExtendedTransactionClient } from "@/lib/prisma";
import type { InboundDelivery } from "./inbound";
import { linkedUser, type Delivery } from "./delivery";
import type { ExternalMessage, SubscriptionRoute } from "./provider";

const THREAD_WINDOW_MS = 24 * 60 * 60_000;

/** The notice whose message started this thread. Replies there never approve, and comments never
 * continue there. Not limited to one company, so this also holds after the provider moves to another workspace. */
export async function findNotice(
  db: ExtendedTransactionClient, { provider, channel, thread }: { provider: string; channel: string; thread: string },
) {
  return db.externalUserNotice.findFirst({ where: { provider, channel, ts: thread } });
}

/** Ends an agent's comment thread. Later comments, and relays already queued for it, start a new one. */
export async function retireThread(
  tx: ExtendedTransactionClient,
  { provider, companyUuid, channel, thread }: { provider: string; companyUuid: string; channel: string; thread: string },
) {
  // Single statements, unlike `updateMany`, so a relay that starts sending at the same time keeps its thread.
  await tx.$executeRaw`
    UPDATE "ExternalAdminThread" SET "thread" = '', "lastSentAt" = ${new Date(0)}
    WHERE "provider" = ${provider} AND "companyUuid" = ${companyUuid} AND "channel" = ${channel} AND "thread" = ${thread}`;
  await tx.$executeRaw`
    UPDATE "ExternalAdminRelay" SET "thread" = NULL, "questionTs" = NULL
    WHERE "provider" = ${provider} AND "companyUuid" = ${companyUuid} AND "channel" = ${channel} AND "thread" = ${thread}
      AND "attemptedAt" IS NULL AND "nextAttemptAt" IS NOT NULL`;
}

// Compare message IDs to each other, never to the local delivery clock. Use the receipt
// time for the 24-hour activity window, even on replay.
export async function recordQuestion(db: ExtendedTransactionClient, event: InboundDelivery, route: SubscriptionRoute) {
  const { provider, message, receivedAt } = event;
  const { channel, thread, ts, user } = message;
  const { companyUuid, agentUuid, entityType, entityUuid } = route;
  if (!user) return;
  await db.$executeRaw`
    INSERT INTO "ExternalAdminThread"
      ("provider", "channel", "companyUuid", "agentUuid", "entityType", "entityUuid", "thread", "questionTs", "externalUser", "lastSentAt")
    VALUES (${provider}, ${channel}, ${companyUuid}, ${agentUuid}, ${entityType}, ${entityUuid}, ${thread ?? ts}, ${ts}, ${user}, ${receivedAt})
    ON CONFLICT ("provider", "channel", "companyUuid", "agentUuid", "entityType", "entityUuid")
    DO UPDATE SET "thread" = EXCLUDED."thread", "questionTs" = EXCLUDED."questionTs",
      "externalUser" = EXCLUDED."externalUser", "lastSentAt" = EXCLUDED."lastSentAt"
    WHERE "ExternalAdminThread"."questionTs" IS NULL
       OR "ExternalAdminThread"."questionTs" < EXCLUDED."questionTs"
  `;
}

export async function activeThread(db: ExtendedTransactionClient, existing: ExternalAdminThread | null) {
  if (!existing?.thread) return;
  const { provider, channel, thread, questionTs, lastSentAt } = existing;
  const cutoff = Date.now() - THREAD_WINDOW_MS;
  if (+lastSentAt < cutoff) {
    const conversation = await db.externalConversation.findUnique({
      where: { provider_channel_thread: { provider, channel, thread } },
      select: { lastActivityAt: true },
    });
    if (!conversation?.lastActivityAt || +conversation.lastActivityAt < cutoff) return;
  }
  if (await findNotice(db, existing)) return;
  return { channel, thread, questionTs };
}

interface Question extends Delivery {
  /** Missing when an answer cannot continue there: in a channel, or under a notice. */
  destination?: { channel: string; thread: string; questionTs: string };
}

/** Where this person asked the question that became the comment. */
export async function questionConversation(
  db: ExtendedTransactionClient, route: SubscriptionRoute, providers: string[], userUuid: string, commentUuid: string,
): Promise<Question | undefined> {
  const { companyUuid, entityType: targetType, entityUuid: targetUuid } = route;
  // Only the delivery transaction links comments to events. Never infer a DM from comment text.
  const comment = await db.comment.findFirst({
    where: { uuid: commentUuid, companyUuid, targetType, targetUuid }, select: { uuid: true },
  });
  const event = comment && await db.externalInboundEvent.findFirst({
    where: { provider: { in: providers }, status: "delivered", commentUuids: { has: comment.uuid } },
    select: { provider: true, channel: true, thread: true, ts: true, message: true },
  });
  if (!event) return;
  const { provider, channel, ts } = event;
  const { user, directMessage } = event.message as unknown as ExternalMessage;
  if (!user || await linkedUser(db, provider, companyUuid, userUuid) !== user) return;
  const thread = event.thread || ts;
  const delivery = { provider, externalUser: user };
  if (!directMessage || await findNotice(db, { provider, channel, thread })) return delivery;
  return { ...delivery, destination: { channel, thread, questionTs: ts } };
}

/** The thread in which the agent and this person last talked about the item, if it is still active. */
export async function currentThread(
  db: ExtendedTransactionClient, provider: string, route: SubscriptionRoute, externalUser: string,
) {
  return activeThread(db, await db.externalAdminThread.findFirst({
    where: { provider, ...route, externalUser }, orderBy: { lastSentAt: "desc" },
  }));
}
