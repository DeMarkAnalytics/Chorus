import type { ExtendedTransactionClient } from "@/lib/prisma";
import type { SentMessage } from "./provider";

interface Thread {
  provider: string;
  channel: string;
  thread: string;
}

/** Records which message the later parts belong to, so that all parts are one conversation. A reply can come at any time, so this is never deleted. */
export async function recordLaterParts(
  tx: ExtendedTransactionClient, provider: string, { channel, ts: partOf, laterParts = [] }: SentMessage,
): Promise<void> {
  if (!laterParts.length) return;
  await tx.externalConversation.createMany({
    data: laterParts.map(thread => ({ provider, channel, thread, partOf })), skipDuplicates: true,
  });
  // A reply that was handled before this has already created its conversation.
  await tx.externalConversation.updateMany({
    where: { provider, channel, thread: { in: laterParts }, partOf: null }, data: { partOf },
  });
}

/** The message that a thread belongs to: the one that starts it, or the first part when that is a later part of a message. */
export async function threadMessage(db: ExtendedTransactionClient, { provider, channel, thread }: Thread): Promise<string> {
  const conversation = await db.externalConversation.findUnique({
    where: { provider_channel_thread: { provider, channel, thread } }, select: { partOf: true },
  });
  return conversation?.partOf ?? thread;
}

/** The first part of the message that a thread belongs to, and then its later parts. */
export async function messageParts(db: ExtendedTransactionClient, where: Thread): Promise<[string, ...string[]]> {
  const { provider, channel } = where;
  const partOf = await threadMessage(db, where);
  const laterParts = await db.externalConversation.findMany({ where: { provider, channel, partOf }, select: { thread: true } });
  return [partOf, ...laterParts.map(({ thread }) => thread)];
}

/** The conversations under all parts of the message that a thread belongs to. */
export async function messageConversations(db: ExtendedTransactionClient, where: Thread) {
  const { provider, channel } = where;
  const partOf = await threadMessage(db, where);
  return db.externalConversation.findMany({
    where: { provider, channel, OR: [{ thread: partOf }, { partOf }] }, select: { thread: true, lastActivityAt: true },
  });
}
