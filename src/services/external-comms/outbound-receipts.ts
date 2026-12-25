import type { ExternalPost } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { InboundQueue } from "./inbound";
import { ExternalThreadUnavailable, ReplayRateLimited, type ExternalChannelProvider, type ReadRequest } from "./provider";
import { configuredCompany } from "./routing";

const log = logger.child({ module: "external-outbound-receipts" });
const SEND_WINDOW_MS = 30_000;
const CLOCK_SKEW_MS = 60_000;
const SHORT_RETRY_MS = 2_000;
const MAX_RETRY_MS = 6 * 60 * 60_000;

export async function storeOutboundPost(
  tx: ExtendedTransactionClient,
  post: Omit<ExternalPost, "createdAt">,
  receiptUuid?: string,
): Promise<void> {
  const { provider, channel, ts, thread, companyUuid, agentUuid, entityType, entityUuid } = post;
  const stored = await tx.externalPost.upsert({
    where: { provider_channel_ts: { provider, channel, ts } },
    create: post,
    update: {},
  });
  if (stored.companyUuid !== companyUuid || stored.agentUuid !== agentUuid || stored.thread !== thread ||
      stored.entityType !== entityType || stored.entityUuid !== entityUuid) {
    throw new Error("External receipt does not match the stored post");
  }
  if (entityType && entityUuid) {
    await new InboundQueue(provider).subscribe({
      channel, thread: thread ?? ts, route: { companyUuid, agentUuid, entityType, entityUuid },
    }, tx);
  }
  if (receiptUuid) await tx.externalOutboundReceipt.deleteMany({ where: { uuid: receiptUuid, provider, companyUuid } });
}

export async function reconcileOutboundReceipts(
  provider: ExternalChannelProvider,
  quietWindowMs: number,
  current: () => boolean,
): Promise<ReadRequest | undefined> {
  if (!provider.capabilities.sendReceipts || !provider.findRelayedMessage || !current()) return;
  const companyUuid = await configuredCompany(provider.id);
  if (!companyUuid || !current()) return;

  const now = Date.now();
  const cutoff = new Date(now - quietWindowMs);
  await prisma.externalOutboundReceipt.deleteMany({
    where: { provider: provider.id, createdAt: { lt: cutoff } },
  });
  // One lookup per tick keeps receipt work bounded while the same worker drains inbound replies.
  const intent = await prisma.externalOutboundReceipt.findFirst({
    where: { provider: provider.id, companyUuid, nextAttemptAt: { lte: new Date(now) } },
    orderBy: [{ nextAttemptAt: "asc" }, { createdAt: "asc" }, { uuid: "asc" }],
  });
  if (!intent || !current()) return;
  const { channel, thread, uuid: sendId, createdAt, agentUuid, entityType, entityUuid } = intent;
  const where = { uuid: sendId, provider: provider.id, companyUuid };
  const age = now - +createdAt;
  let retryAt = now + (age < SEND_WINDOW_MS ? SHORT_RETRY_MS : Math.min(MAX_RETRY_MS, age));
  try {
    const after = provider.positionAt(new Date(+createdAt - CLOCK_SKEW_MS));
    const sent = await provider.findRelayedMessage({ channel, thread, after, sendId });
    if (!current()) return;
    if (sent) {
      if (sent.channel !== channel) throw new Error("External provider returned a receipt for a different channel");
      await prisma.$transaction(async tx => {
        await storeOutboundPost(tx, {
          provider: provider.id, channel, ts: sent.ts, thread, companyUuid, agentUuid, entityType, entityUuid,
        }, sendId);
        // Preserve the earliest repair bound even if this owner dies before starting replay.
        await tx.externalConversation.updateMany({
          where: {
            provider: provider.id, channel, thread,
            OR: [{ replayAfterTs: null }, { replayAfterTs: { gt: sent.ts } }],
          },
          data: { replayAfterTs: sent.ts },
        });
      });
      return { channel, thread, after: sent.ts };
    }
    // A complete read can discard an unaccepted send after the send timeout has passed.
    if (age >= SEND_WINDOW_MS) {
      await prisma.externalOutboundReceipt.deleteMany({ where });
      return;
    }
  } catch (error) {
    if (!current()) return;
    if (error instanceof ExternalThreadUnavailable && error.channel === channel && error.thread === thread) {
      await prisma.externalOutboundReceipt.deleteMany({ where });
      return;
    }
    if (error instanceof ReplayRateLimited) retryAt = Math.max(retryAt, error.retryAt);
    else log.warn({ provider: provider.id, receiptUuid: sendId }, "External post receipt lookup failed and will retry");
  }
  await prisma.externalOutboundReceipt.updateMany({ where, data: { nextAttemptAt: new Date(retryAt) } });
}
