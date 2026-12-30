// Sends a message from "Chorus" about an idea exactly once. What is due, and what says that it was sent, belongs to the caller.
import logger from "@/lib/logger";
import { neutralizeMentions } from "@/lib/mention-format";
import { oneLine } from "@/lib/one-line";
import { prisma } from "@/lib/prisma";
import { SYSTEM_ACTOR } from "@/lib/system-actor";
import { createSystemCommentInTx } from "./comment.service";
import { createNotificationInCommit, type CommitNotification } from "./notification.service";
import type { ResearchDb } from "./research-eligibility.service";
import { resolveLiveAssignee } from "./task.service";

const log = logger.child({ module: "idea-notice" });

/** Text of people and agents inside a message: it stays on its line, and a mention in it wakes nobody. */
export const plain = (text: string): string => neutralizeMentions(oneLine(text)).trim();

export type Recipient = { type: "user" | "agent"; uuid: string };

/** The idea's assignee, or its creator when it has none. null when neither exists any more. */
export async function ideaOwner(
  db: ResearchDb, companyUuid: string, idea: { assigneeType: string | null; assigneeUuid: string | null; createdByUuid: string },
): Promise<Recipient | null> {
  const assignee = idea.assigneeType && idea.assigneeUuid
    ? await resolveLiveAssignee(companyUuid, { type: idea.assigneeType, uuid: idea.assigneeUuid }, db)
    : null;
  // The creator has no type of its own: a person or an agent created the idea.
  const owner = assignee
    ?? await resolveLiveAssignee(companyUuid, { type: "user", uuid: idea.createdByUuid }, db)
    ?? await resolveLiveAssignee(companyUuid, { type: "agent", uuid: idea.createdByUuid }, db);
  return owner && { type: owner.type, uuid: owner.uuid };
}

/** `stopped`: not due any more, or the recipient can't see the project. `changed`: due with another text or recipient, so plan again. */
export type NoticeOutcome = "sent" | "stopped" | "changed";

export interface IdeaNotice {
  companyUuid: string;
  idea: { uuid: string; title: string; projectUuid: string };
  projectName: string;
  recipient: Recipient;
  /** What a person's notification is called. An agent gets `mentioned`, which every installed daemon wakes on and shows the text of. */
  action: string;
  text: string;
  /** Also saves the text as a comment on the idea: a busy agent gets its waiting events together and is shown only the newest mention. */
  asComment: boolean;
}

/**
 * The notification, the agent's wake, the field that says it was sent and the comment are saved in one transaction, so a second
 * run and a restart find either all of them or none. `claim` takes the caller's lock and says whether the message is still due.
 * Both callbacks must use only the `tx` they get: PGlite has one connection and would hang.
 */
export async function sendOnce(
  { companyUuid, idea, projectName, recipient, action, text, asComment }: IdeaNotice,
  claim: (tx: ResearchDb) => Promise<"due" | Exclude<NoticeOutcome, "sent">>,
  mark: (tx: ResearchDb, sentAt: Date) => Promise<unknown>,
): Promise<NoticeOutcome> {
  // In an object: the callback below changes it, which the compiler doesn't follow for a plain variable.
  const result: { outcome: NoticeOutcome; publish?: () => void } = { outcome: "stopped" };
  const save: CommitNotification = (write) => prisma.$transaction(async (tx) => {
    const claimed = await claim(tx);
    if (claimed !== "due") {
      result.outcome = claimed;
      return null;
    }
    // null: the recipient can't see the project. Nothing is saved, and the next pass tries again.
    const stored = await write(tx);
    if (!stored) return null;
    await mark(tx, new Date());
    if (asComment) {
      const comment = await createSystemCommentInTx(tx, { companyUuid, targetType: "idea", targetUuid: idea.uuid, content: text }, idea.projectUuid);
      result.publish = comment.publish;
    }
    return stored;
  });
  // Sent only once the transaction is committed: a commit can still fail after the last write.
  const commit: CommitNotification = async (write) => {
    const stored = await save(write);
    if (stored) result.outcome = "sent";
    return stored;
  };

  try {
    await createNotificationInCommit({
      companyUuid, projectUuid: idea.projectUuid, projectName,
      recipientType: recipient.type, recipientUuid: recipient.uuid,
      entityType: "idea", entityUuid: idea.uuid, entityTitle: plain(idea.title),
      // The sender is Chorus, also when the recipient caused the change: a message from an agent to itself is dropped.
      actorType: SYSTEM_ACTOR.type, actorUuid: SYSTEM_ACTOR.uuid, actorName: SYSTEM_ACTOR.name,
      message: text,
      ...(recipient.type === "agent" ? { action: "mentioned", resumeOwnSession: true } : { action }),
    }, commit);
  } catch (err) {
    // Delivery can also fail after the commit; the message is saved by then.
    if (result.outcome !== "sent") throw err;
    log.error({ err, ideaUuid: idea.uuid, action }, "Message about an idea saved, but its live delivery failed");
  }
  if (result.outcome === "sent") result.publish?.();
  return result.outcome;
}
