import type { ExternalInboundEvent, Prisma } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { didUpdate } from "@/lib/conditional-update";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { writeExternalAudit } from "./audit";
import { ExternalThreadUnavailable, ReplayRateLimited, type Conversation, type ExternalMessage, type ReadPage, type ReadRequest, type SendRequest, type SentMessage, type Subscription } from "./provider";

const log = logger.child({ module: "external-inbound" });
const RETRY_DELAY_MS = 15_000;

const conversationKey = ({ channel, thread = "" }: Conversation) => ({ channel, thread });

export interface InboundDelivery {
  provider: string;
  message: ExternalMessage;
  receivedAt: Date;
  late: boolean;
}

interface InboundDeliveryResult {
  commentUuids?: string[];
  replay?: Subscription;
  publish?: () => Promise<void>;
  countAsActivity?: boolean;
  feedback?: { text: string; thread?: string };
}

// Persist delivery effects through tx so a retry cannot repeat a committed event.
export type InboundHandler = (event: InboundDelivery, tx: ExtendedTransactionClient) => Promise<void | InboundDeliveryResult>;

export interface BackfillProgress {
  start?: { after?: string; replayAfterTs?: string };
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

  async subscribe(conversation: Subscription, transaction?: ExtendedTransactionClient, subscribedAt = new Date()): Promise<void> {
    const { route } = conversation;
    const key = { provider: this.provider, channel: conversation.channel, thread: conversation.thread };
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
    // All parts of a message are followed for as long as any of them is in use.
    return prisma.$queryRaw<{ channel: string; thread: string }[]>`
      SELECT "channel", "thread"
      FROM (
        SELECT "channel", "thread", "replayAfterTs",
          MAX("subscribedAt") OVER message AS "subscribedAt", MAX("lastActivityAt") OVER message AS "lastActivityAt"
        FROM "ExternalConversation"
        WHERE "provider" = ${this.provider}
        WINDOW message AS (PARTITION BY "channel", COALESCE("partOf", "thread"))
      ) AS conversation
      WHERE "subscribedAt" IS NOT NULL
        AND ("subscribedAt" >= ${since} OR "lastActivityAt" >= ${since} OR "replayAfterTs" IS NOT NULL)`;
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
        select: { backfilledThroughTs: true, replayAfterTs: true },
      });
      const saved = checkpoint?.backfilledThroughTs;
      const replayAfterTs = checkpoint?.replayAfterTs ?? undefined;
      // A link recovered out of order can require history before the current checkpoint.
      const after = replayAfterTs && (!saved || replayAfterTs < saved)
        ? replayAfterTs
        : saved ?? conversation.after ?? conversation.thread;
      progress.start = { after, replayAfterTs };
    }
    const { after } = progress.start;
    do {
      if (!current()) return;
      const page = await read({ ...conversation, after, cursor: progress.cursor }).catch(error => {
        // There is no remaining history when the platform definitively reports the root missing.
        if (error instanceof ExternalThreadUnavailable && error.channel === key.channel && error.thread === key.thread) {
          return { messages: [], cursor: undefined };
        }
        throw error;
      });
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
    const { replayAfterTs } = progress.start;
    // A live event can land beyond a reconnect gap. Only a complete history scan certifies a checkpoint.
    if (!current() || (!newest && !replayAfterTs)) return;
    await prisma.$transaction(async tx => {
      if (newest) {
        const backfilledThroughTs = newest.ts;
        await tx.externalConversation.upsert({
          where: { provider_channel_thread: key },
          create: { ...key, backfilledThroughTs },
          update: {},
        });
        await tx.externalConversation.updateMany({
          where: { ...key, OR: [{ backfilledThroughTs: null }, { backfilledThroughTs: { lt: backfilledThroughTs } }] },
          data: { backfilledThroughTs },
        });
      }
      if (replayAfterTs && current()) {
        // An earlier repair arriving during this scan must survive for the next one.
        await didUpdate(tx.externalConversation.update({
          where: { provider_channel_thread: key, replayAfterTs }, data: { replayAfterTs: null }, select: { thread: true },
        }));
      }
    });
  }

  async drain(
    handler: InboundHandler,
    blocked: Conversation[],
    current: () => boolean,
    options: {
      blockedDmSender?: string;
      receiptCompanyUuid?: string;
      onReplay?: (request: Subscription) => void;
    } = {},
  ): Promise<void> {
    const excluded = blocked.map(conversationKey);
    for (let count = 0; count < 50 && current(); count++) {
      const attempt: { event?: ExternalInboundEvent } = {};
      try {
        const deliveryResult = await prisma.$transaction(async (tx) => {
          // An earlier undelivered reply blocks only its own conversation, even during backoff.
          const [event] = await tx.$queryRaw<ExternalInboundEvent[]>`
            SELECT candidate.*
            FROM "ExternalInboundEvent" AS candidate
            WHERE candidate."provider" = ${this.provider}
              AND candidate."status" IN ('pending', 'failed')
              AND (candidate."retryAt" IS NULL OR candidate."retryAt" <= ${new Date(Date.now())})
              AND (
                candidate."message"->>'user' = ${options.blockedDmSender ?? null}::text
                AND candidate."message"->>'directMessage' = 'true'
              ) IS NOT TRUE
              AND NOT EXISTS (
                SELECT 1
                FROM "ExternalOutboundReceipt" AS receipt
                WHERE receipt."provider" = candidate."provider" AND receipt."companyUuid" = ${options.receiptCompanyUuid ?? null}
                  AND receipt."channel" = candidate."channel" AND receipt."thread" = candidate."thread"
              )
              AND NOT EXISTS (
                SELECT 1
                FROM "ExternalConversation" AS conversation
                WHERE conversation."provider" = candidate."provider" AND conversation."channel" = candidate."channel"
                  AND conversation."thread" = candidate."thread" AND conversation."replayAfterTs" IS NOT NULL
              )
              AND NOT EXISTS (
                SELECT 1
                FROM jsonb_to_recordset(${JSON.stringify(excluded)}::jsonb) AS blocked(channel text, thread text)
                WHERE blocked.channel = candidate."channel" AND blocked.thread = candidate."thread"
              )
              -- A threaded send may already be visible on the platform while its receipt is
              -- being recovered. Wait for the post and subscription to commit together.
              AND NOT EXISTS (
                SELECT 1 FROM "ExternalAdminRelay" AS relay
                WHERE relay."provider" = candidate."provider" AND relay."channel" = candidate."channel"
                  AND relay."thread" = candidate."thread" AND relay."attemptedAt" IS NOT NULL
                  AND relay."nextAttemptAt" IS NOT NULL
              )
              -- A top-level DM is queued under the empty thread. Its replies must also
              -- wait for the root's routing transaction, including during retry backoff.
              AND NOT EXISTS (
                SELECT 1 FROM "ExternalInboundEvent" AS parent
                WHERE candidate."thread" <> ''
                  AND candidate."message"->>'directMessage' = 'true'
                  AND parent."provider" = candidate."provider" AND parent."channel" = candidate."channel"
                  AND parent."ts" = candidate."thread" AND parent."thread" = ''
                  AND parent."status" IN ('pending', 'failed')
              )
              AND NOT EXISTS (
                SELECT 1 FROM "ExternalInboundEvent" AS earlier
                WHERE earlier."provider" = candidate."provider"
                  AND earlier."channel" = candidate."channel"
                  AND earlier."thread" = candidate."thread"
                  AND earlier."status" IN ('pending', 'failed')
                  AND (earlier."originalAt", earlier."ts") < (candidate."originalAt", candidate."ts")
              )
            ORDER BY candidate."originalAt", candidate."ts"
            LIMIT 1 FOR UPDATE OF candidate SKIP LOCKED
          `;
          if (!event || !current()) return;
          attempt.event = event;
          const { provider, channel, ts } = event;
          const delivery = await handler({
            provider,
            message: { ...(event.message as unknown as Omit<ExternalMessage, "originalAt">), originalAt: event.originalAt },
            receivedAt: event.receivedAt,
            late: event.late,
          }, tx);
          const feedback = delivery?.feedback;
          await tx.externalInboundEvent.update({
            where: { provider_channel_ts: { provider, channel, ts } },
            data: {
              status: "delivered", commentUuids: delivery?.commentUuids, attempts: { increment: 1 }, retryAt: null,
              ...(feedback ? {
                feedbackText: feedback.text,
                feedbackThread: feedback.thread,
                feedbackRetryAt: new Date(),
              } : {}),
            },
          });
          await this.markProcessed(tx, event, delivery?.countAsActivity !== false);
          return { publish: delivery?.publish, replay: delivery?.replay, key: { provider, channel, ts } };
        }, { timeout: 20_000 });
        if (!deliveryResult) return;
        const { publish, replay, key } = deliveryResult;
        if (replay && options.onReplay && current()) {
          // Older offline replies must arrive before any live replies in this drain.
          excluded.push(conversationKey(replay));
          options.onReplay(replay);
        }
        if (publish) {
          await publish().catch(() => log.warn(key, "Could not publish external delivery effects"));
        }
      } catch (error) {
        const event = attempt.event;
        if (!event) throw error;
        const { provider, channel, ts } = event;
        excluded.push(conversationKey(event));
        const retryAt = error instanceof ReplayRateLimited ? error.retryAt : Date.now() + RETRY_DELAY_MS;
        // Another worker may have delivered the event since this one lost it.
        await didUpdate(prisma.externalInboundEvent.update({
          where: { provider_channel_ts: { provider, channel, ts }, status: { not: "delivered" } },
          data: { status: "failed", attempts: { increment: 1 }, retryAt: new Date(retryAt) },
          select: { ts: true },
        }));
        log.warn({ provider, channel, ts }, "External inbound delivery failed and will retry");
      }
    }
  }

  /** Pass `rejected` when nothing can tell whether a failed send arrived. Only a send that it calls rejected is then repeated. */
  async flushFeedback(
    send: (request: SendRequest) => Promise<SentMessage>, current: () => boolean, rejected?: (error: unknown) => boolean,
  ): Promise<void> {
    const pending = await prisma.externalInboundEvent.findMany({
      where: { provider: this.provider, feedbackRetryAt: { lte: new Date() }, feedbackText: { not: null } },
      orderBy: { feedbackRetryAt: "asc" },
      take: 20,
    });
    for (const row of pending) {
      if (!current()) return;
      const where = { provider_channel_ts: { provider: row.provider, channel: row.channel, ts: row.ts } };
      const audit = { provider: row.provider, channel: row.channel, ts: null, permalink: null, entity: null };
      let sent: SentMessage;
      // Taken off the queue first, so a crash during the send cannot repeat it either.
      if (rejected) await prisma.externalInboundEvent.update({ where, data: { feedbackRetryAt: null } });
      try {
        sent = await send({ destination: { channel: row.channel, thread: row.feedbackThread ?? undefined }, text: row.feedbackText! });
      } catch (error) {
        writeExternalAudit("relay_feedback", null, audit, false);
        if (rejected && !rejected(error)) {
          log.warn({ provider: this.provider, channel: row.channel, ts: row.ts }, "External relay feedback may not have arrived and is not sent again");
          continue;
        }
        const retryAt = error instanceof ReplayRateLimited ? error.retryAt : Date.now() + RETRY_DELAY_MS;
        await prisma.externalInboundEvent.update({ where, data: { feedbackRetryAt: new Date(retryAt) } });
        log.warn({ provider: this.provider, channel: row.channel, ts: row.ts }, "External relay feedback failed and will retry");
        continue;
      }
      writeExternalAudit("relay_feedback", null, { ...audit, channel: sent.channel, ts: sent.ts }, true);
      await prisma.externalInboundEvent.update({
        where, data: { feedbackText: null, feedbackThread: null, feedbackRetryAt: null },
      });
    }
  }

  private async markProcessed(
    tx: ExtendedTransactionClient,
    event: { provider: string; channel: string; thread: string; ts: string; originalAt: Date },
    countAsActivity: boolean,
  ): Promise<void> {
    const key = { provider: event.provider, ...conversationKey(event) };
    const fields = { lastProcessedTs: event.ts, lastProcessedAt: event.originalAt };
    const activity = countAsActivity ? { lastActivityAt: event.originalAt } : {};
    await tx.externalConversation.upsert({
      where: { provider_channel_thread: key },
      create: { ...key, ...fields, ...activity },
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
      data: { ...fields, ...activity },
    });
  }
}
