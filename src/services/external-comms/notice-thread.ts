import type { ExternalUserNotice } from "@/generated/prisma/client";
import type { ExtendedTransactionClient } from "@/lib/prisma";
import { retireThread } from "./admin-thread";
import { InboundQueue } from "./inbound";
import { recordLaterParts } from "./message-parts";
import type { SentMessage } from "./provider";

/** Records the sent message, so its thread is known as a notice thread. Returns false if one was recorded before. */
export async function recordNotice(
  tx: ExtendedTransactionClient, notice: ExternalUserNotice, sent: SentMessage,
): Promise<boolean> {
  const { channel, ts } = sent;
  const { uuid, provider, companyUuid, kind, refKey } = notice;
  const recordParts = async (message: string) => {
    const laterParts = [ts, ...sent.laterParts ?? []].filter(part => part !== message);
    await recordLaterParts(tx, provider, { channel, ts: message, laterParts });
    // A reply handled before this could have made the thread an agent's comment thread.
    for (const thread of [message, ...laterParts]) await retireThread(tx, { provider, companyUuid, channel, thread });
  };
  // The sender and the first reply can both get here.
  const unrecorded = await tx.$queryRaw<unknown[]>`
    SELECT 1 AS locked FROM "ExternalUserNotice" WHERE "uuid" = ${uuid} AND "ts" IS NULL FOR UPDATE`;
  if (!unrecorded.length) {
    // The first reply can know fewer parts than the sender.
    const recorded = await tx.externalUserNotice.findUnique({ where: { uuid }, select: { ts: true } });
    if (recorded?.ts) await recordParts(recorded.ts);
    return false;
  }
  await tx.externalUserNotice.update({ where: { uuid }, data: { channel, ts, nextAttemptAt: null } });

  // Locked, so a hand-off of the task that gives the request to another agent is either read here or finds this route.
  const [request] = kind === "approval_request"
    ? await tx.$queryRaw<{ createdByUuid: string; targetType: string; targetUuid: string }[]>`
      SELECT "createdByUuid", "targetType", "targetUuid" FROM "ApprovalRequest"
      WHERE "companyUuid" = ${companyUuid} AND "uuid" = ${refKey} FOR SHARE`
    : [];
  if (request) {
    // Routes replies to the asking agent.
    await tx.externalPost.createMany({
      data: {
        provider, channel, ts, companyUuid,
        agentUuid: request.createdByUuid, entityType: request.targetType, entityUuid: request.targetUuid,
      },
      skipDuplicates: true,
    });
  }
  // Without a route, this only replays replies that were sent while Chorus was offline.
  await new InboundQueue(provider).subscribe({ channel, thread: ts }, tx);
  await recordParts(ts);
  return true;
}

/**
 * Routes replies in the sent notices of these approval requests to the agent that has the requests now.
 * For a hand-off of the task: call it in the same transaction, after the requests are updated.
 */
export async function moveNoticeRoutes(
  tx: ExtendedTransactionClient,
  { companyUuid, requestUuids, fromAgentUuid, toAgentUuid }: {
    companyUuid: string; requestUuids: string[]; fromAgentUuid: string; toAgentUuid: string;
  },
): Promise<void> {
  if (requestUuids.length === 0) return;
  const sent = await tx.externalUserNotice.findMany({
    where: { companyUuid, kind: "approval_request", refKey: { in: requestUuids }, channel: { not: null }, ts: { not: null } },
    select: { provider: true, channel: true, ts: true },
  });
  if (sent.length === 0) return;
  await tx.externalPost.updateMany({
    where: {
      companyUuid, agentUuid: fromAgentUuid,
      OR: sent.map(({ provider, channel, ts }) => ({ provider, channel: channel!, ts: ts! })),
    },
    data: { agentUuid: toAgentUuid },
  });
}
