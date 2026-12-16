import type { Prisma } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import type { Conversation, ExternalMessage, ReadPage, ReadRequest, Subscription } from "./provider";

const log = logger.child({ module: "external-inbound" });

const conversationKey = ({ channel, thread = "" }: Conversation) => ({ channel, thread });

export interface InboundDelivery {
  provider: string;
  message: ExternalMessage;
  receivedAt: Date;
  late: boolean;
}

// Persist delivery effects through tx so a retry cannot repeat a committed event.
export type InboundHandler = (event: InboundDelivery, tx: ExtendedTransactionClient) => Promise<void>;

export interface BackfillProgress {
  start?: { after?: string };
  cursor?: string;
  newest?: ExternalMessage;
  seen: Set<string>;
}

export class InboundQueue {
  constructor(private readonly provider: string) {}

  async persist(event: ExternalMessage, late = false): Promise<void> {
    const key = { provider: this.provider, channel: event.channel, ts: event.ts };
    const { originalAt, ...message } = event;
    await prisma.$transaction(async (tx) => {
      await tx.externalInboundEvent.createMany({
        data: { ...key, thread: event.thread ?? "", message: message as Prisma.InputJsonObject, originalAt, late },
        skipDuplicates: true,
      });
      if (late) {
        await tx.externalInboundEvent.updateMany({
          where: { ...key, status: { not: "delivered" }, late: false },
          data: { late: true },
        });
      }
    });
  }

  async subscribe(conversation: Subscription, transaction?: ExtendedTransactionClient): Promise<void> {
    const { route } = conversation;
    const key = { provider: this.provider, channel: conversation.channel, thread: conversation.thread };
    const subscribedAt = new Date();
    const persist = async (tx: ExtendedTransactionClient) => {
      await tx.externalConversation.upsert({
        where: { provider_channel_thread: key },
        create: { ...key, subscribedAt },
        update: { subscribedAt },
      });
      if (route) {
        const { companyUuid, ...target } = route;
        const routingKey = { ...key, ...target };
        await tx.externalThreadSubscription.upsert({
          where: { provider_channel_thread_agentUuid_entityType_entityUuid: routingKey },
          create: { ...routingKey, companyUuid, subscribedAt },
          update: { subscribedAt },
        });
      }
    };
    if (transaction) await persist(transaction);
    else await prisma.$transaction(persist);
  }

  async subscriptions(since: Date): Promise<Subscription[]> {
    return prisma.externalConversation.findMany({
      where: {
        provider: this.provider,
        subscribedAt: { not: null },
        OR: [{ subscribedAt: { gte: since } }, { lastActivityAt: { gte: since } }],
      },
      select: { channel: true, thread: true },
    });
  }

  async backfill(
    conversation: ReadRequest,
    read: (request: ReadRequest) => Promise<ReadPage>,
    current: () => boolean,
    progress: BackfillProgress = { seen: new Set() },
  ): Promise<void> {
    const key = { provider: this.provider, ...conversationKey(conversation) };
    if (!progress.start) {
      const checkpoint = await prisma.externalConversation.findUnique({
        where: { provider_channel_thread: key },
        select: { backfilledThroughTs: true },
      });
      progress.start = { after: checkpoint?.backfilledThroughTs ?? conversation.after ?? conversation.thread };
    }
    const { after } = progress.start;
    do {
      if (!current()) return;
      const page = await read({ ...conversation, after, cursor: progress.cursor });
      for (const message of page.messages) {
        if (!current()) return;
        if (message.channel !== key.channel || (message.thread ?? "") !== key.thread) continue;
        await this.persist(message, true);
        const newest = progress.newest;
        if (!newest || message.originalAt > newest.originalAt ||
          (+message.originalAt === +newest.originalAt && message.ts > newest.ts)) {
          progress.newest = message;
        }
      }
      progress.cursor = page.cursor;
      if (page.cursor && progress.seen.has(page.cursor)) throw new Error("External backfill returned a repeated cursor");
      if (page.cursor) progress.seen.add(page.cursor);
    } while (progress.cursor);

    const { newest } = progress;
    // A live event can land beyond a reconnect gap. Only a complete history scan certifies a checkpoint.
    if (newest && current()) {
      const backfilledThroughTs = newest.ts;
      await prisma.externalConversation.upsert({
        where: { provider_channel_thread: key },
        create: { ...key, backfilledThroughTs },
        update: { backfilledThroughTs },
      });
    }
  }

  async drain(handler: InboundHandler, blocked: Conversation[], current: () => boolean): Promise<void> {
    const excluded = blocked.map(conversationKey);
    for (let count = 0; count < 50 && current(); count++) {
      const event = await prisma.externalInboundEvent.findFirst({
        where: { provider: this.provider, status: { in: ["pending", "failed"] }, NOT: excluded },
        orderBy: [{ originalAt: "asc" }, { ts: "asc" }],
      });
      if (!event || !current()) return;

      const key = { provider: event.provider, channel: event.channel, ts: event.ts };
      try {
        await prisma.$transaction(async (tx) => {
          const [row] = await tx.$queryRaw<Array<{ status: string; late: boolean }>>`
            SELECT "status", "late" FROM "ExternalInboundEvent"
            WHERE "provider" = ${key.provider} AND "channel" = ${key.channel} AND "ts" = ${key.ts}
            FOR UPDATE SKIP LOCKED
          `;
          if (!row || row.status === "delivered" || !current()) return;
          await handler({
            provider: event.provider,
            message: { ...(event.message as unknown as Omit<ExternalMessage, "originalAt">), originalAt: event.originalAt },
            receivedAt: event.receivedAt,
            late: row.late,
          }, tx);
          await tx.externalInboundEvent.update({
            where: { provider_channel_ts: key },
            data: { status: "delivered", attempts: { increment: 1 } },
          });
          await this.markProcessed(tx, event);
        });
      } catch {
        excluded.push(conversationKey(event));
        await prisma.externalInboundEvent.updateMany({
          where: { ...key, status: { not: "delivered" } },
          data: { status: "failed", attempts: { increment: 1 } },
        });
        log.warn({ provider: key.provider, channel: key.channel, ts: key.ts }, "External inbound delivery failed");
      }
    }
  }

  private async markProcessed(
    tx: ExtendedTransactionClient,
    event: { provider: string; channel: string; thread: string; ts: string; originalAt: Date },
  ): Promise<void> {
    const key = { provider: event.provider, ...conversationKey(event) };
    const fields = { lastProcessedTs: event.ts, lastProcessedAt: event.originalAt, lastActivityAt: event.originalAt };
    await tx.externalConversation.upsert({
      where: { provider_channel_thread: key },
      create: { ...key, ...fields },
      update: {},
    });
    await tx.externalConversation.updateMany({
      where: {
        ...key,
        OR: [
          { lastProcessedAt: null },
          { lastProcessedAt: { lt: event.originalAt } },
          { lastProcessedAt: event.originalAt, lastProcessedTs: { lt: event.ts } },
        ],
      },
      data: fields,
    });
  }
}
