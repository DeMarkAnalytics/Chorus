import type { ExternalUserNotice } from "@/generated/prisma/client";
import type { ExtendedTransactionClient } from "@/lib/prisma";
import { InboundQueue } from "./inbound";
import type { SentMessage } from "./provider";

/** The notice whose message started this thread. Replies there never approve, and comments never continue there. */
export async function findNotice(
  db: ExtendedTransactionClient, { provider, channel, thread }: { provider: string; channel: string; thread: string },
) {
  return db.externalUserNotice.findFirst({ where: { provider, channel, ts: thread } });
}

/** Records the sent message, so its thread is known as a notice thread. Returns false if one was recorded before. */
export async function recordNotice(
  tx: ExtendedTransactionClient, notice: ExternalUserNotice, { channel, ts }: SentMessage,
): Promise<boolean> {
  const { uuid, provider, companyUuid, kind, refKey } = notice;
  // The sender and the first reply can both get here.
  const unrecorded = await tx.$queryRaw<unknown[]>`
    SELECT 1 AS locked FROM "ExternalUserNotice" WHERE "uuid" = ${uuid} AND "ts" IS NULL FOR UPDATE`;
  if (!unrecorded.length) return false;
  await tx.externalUserNotice.update({ where: { uuid }, data: { channel, ts, nextAttemptAt: null } });

  const request = kind === "approval_request" && await tx.approvalRequest.findFirst({
    where: { companyUuid, uuid: refKey }, select: { createdByUuid: true, targetType: true, targetUuid: true },
  });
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

  // A reply handled before this could have made the thread an agent's comment thread.
  const thread = { provider, companyUuid, channel, thread: ts };
  await tx.externalAdminThread.updateMany({ where: thread, data: { thread: "", lastSentAt: new Date(0) } });
  await tx.externalAdminRelay.updateMany({
    where: { ...thread, attemptedAt: null, nextAttemptAt: { not: null } }, data: { thread: null, questionTs: null },
  });
  return true;
}
