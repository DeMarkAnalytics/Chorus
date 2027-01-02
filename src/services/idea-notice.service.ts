// Sends a message from "Chorus" about an idea or a task exactly once. What is due, and what says that it was sent, belongs to the caller.
import logger from "@/lib/logger";
import { neutralizeMentions } from "@/lib/mention-format";
import { oneLine } from "@/lib/one-line";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { SYSTEM_ACTOR } from "@/lib/system-actor";
import { createSystemCommentInTx } from "./comment.service";
import type { NotificationDetails } from "@/types/notification-details";
import { createNotificationInCommit, type CommitNotification, type StoredNotification } from "./notification.service";
import type { PullRequestRef } from "./pull-request-wait.service";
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

type AssignedIdea = { uuid: string; assigneeType: string | null; assigneeUuid: string | null; createdByUuid: string };

/** The person of each idea: its assignee, the owner of the assigned agent, or whoever created it. An idea without one is left out. */
export async function personsOf(db: ResearchDb, companyUuid: string, ideas: AssignedIdea[]): Promise<Map<string, string>> {
  const named = (type: string) => ideas.flatMap(({ assigneeType, assigneeUuid }) => (assigneeType === type && assigneeUuid) || []);
  const creators = ideas.map(({ createdByUuid }) => createdByUuid);
  const instances = named("agent_instance").length
    ? await db.agentInstance.findMany({ where: { companyUuid, uuid: { in: named("agent_instance") } }, select: { uuid: true, agentUuid: true } }) : [];
  const [users, agents] = await Promise.all([
    db.user.findMany({ where: { companyUuid, uuid: { in: [...named("user"), ...creators] } }, select: { uuid: true } }),
    db.agent.findMany({
      where: { companyUuid, uuid: { in: [...named("agent"), ...instances.map(({ agentUuid }) => agentUuid), ...creators] } }, select: { uuid: true, ownerUuid: true },
    }),
  ]);
  const isUser = new Set(users.map(({ uuid }) => uuid));
  const agentOf = new Map(instances.map(({ uuid, agentUuid }) => [uuid, agentUuid]));
  const ownerOf = new Map(agents.map(({ uuid, ownerUuid }) => [uuid, ownerUuid]));
  const personFor = (type: string | null, uuid: string | null) => {
    if (!uuid) return null;
    if (type === "user") return isUser.has(uuid) ? uuid : null;
    return ownerOf.get(type === "agent_instance" ? agentOf.get(uuid) ?? "" : uuid) ?? null;
  };
  return new Map(ideas.flatMap(({ uuid, assigneeType, assigneeUuid, createdByUuid }) => {
    // The creator has no type of its own: a person or an agent created the idea.
    const person = personFor(assigneeType, assigneeUuid) ?? personFor("user", createdByUuid) ?? personFor("agent", createdByUuid);
    return person ? [[uuid, person] as const] : [];
  }));
}

export async function personOf(db: ResearchDb, companyUuid: string, idea: AssignedIdea): Promise<Recipient | null> {
  const uuid = (await personsOf(db, companyUuid, [idea])).get(idea.uuid);
  return uuid ? { type: "user", uuid } : null;
}

/** Whether a person has the messages about pull requests turned on. */
export const wantsPullRequests = async (db: ResearchDb, { type, uuid }: Recipient) =>
  (await db.notificationPreference.findUnique({ where: { ownerType_ownerUuid: { ownerType: type, ownerUuid: uuid } }, select: { pullRequests: true } }))?.pullRequests ?? true;

/** `stopped`: not due any more, or no recipient can see the project. `changed`: due with another text or recipient, so plan again. */
export type NoticeOutcome = "sent" | "stopped" | "changed";

/** What the message is about for one recipient: the notification opens it, and the comment is saved there. */
export interface NoticeTarget { type: "idea" | "task"; uuid: string; title: string }

export interface SystemNotice {
  companyUuid: string;
  projectUuid: string;
  projectName: string;
  /** A recipient who can't see the project is skipped. */
  to: { recipient: Recipient; target: NoticeTarget }[];
  /** What a person's notification is called. An agent gets `mentioned`, which every installed daemon wakes on and shows the text of. */
  action: string;
  text: string;
  /** Also saves the text as a comment on each target: a busy agent gets its waiting events together and is shown only the newest mention. */
  asComment: boolean;
  details?: NotificationDetails;
  /**
   * The pull requests that the message is about, for its agents. An agent that is offline is woken for the message
   * later, unless all of those that are open now were merged or closed by then. Leave it out when the message isn't about any.
   */
  pullRequests?: PullRequestRef[];
}

/** The pull requests of these branch records, as `SystemNotice.pullRequests` names them. */
export async function pullRequestsOfBranches(db: ResearchDb, branchUuids: string[]): Promise<PullRequestRef[]> {
  if (!branchUuids.length) return [];
  const rows = await db.ideaBranch.findMany({
    where: { uuid: { in: branchUuids }, prNumber: { not: null } },
    select: { prNumber: true, repository: { select: { hostId: true, repoKey: true } } },
  });
  return rows.map(({ prNumber, repository: { hostId, repoKey } }) => ({ hostId, repoKey, number: prNumber! }));
}

/**
 * The notifications, the agents' wakes, the field that says they were sent and the comments are saved in one transaction, so a second
 * run and a restart find either all of them or none. `claim` takes the caller's lock and says whether the message is still due.
 * Both callbacks must use only the `tx` they get: PGlite has one connection and would hang.
 */
export async function sendOnce(
  { companyUuid, projectUuid, projectName, to, action, text, asComment, details, pullRequests }: SystemNotice,
  claim: (tx: ResearchDb) => Promise<"due" | Exclude<NoticeOutcome, "sent">>,
  mark: (tx: ResearchDb, sentAt: Date) => Promise<unknown>,
): Promise<NoticeOutcome> {
  // In an object: the callbacks below change it, which the compiler doesn't follow for a plain variable.
  const result: { outcome: NoticeOutcome; publish: (() => void)[] } = { outcome: "stopped", publish: [] };
  type Store = (tx: ExtendedTransactionClient) => Promise<boolean>;

  const save = async (stores: Store[]) => {
    const outcome = await prisma.$transaction(async (tx): Promise<NoticeOutcome> => {
      const claimed = await claim(tx);
      if (claimed !== "due") return claimed;
      const reached: NoticeTarget[] = [];
      for (const [index, store] of stores.entries()) if (await store(tx)) reached.push(to[index].target);
      // Nobody can see the project. Nothing is saved, and the next pass tries again.
      if (!reached.length) return "stopped";
      await mark(tx, new Date());
      if (asComment) {
        for (const { type, uuid } of new Map(reached.map((target) => [target.uuid, target])).values()) {
          result.publish.push((await createSystemCommentInTx(tx, { companyUuid, targetType: type, targetUuid: uuid, content: text }, projectUuid)).publish);
        }
      }
      return "sent";
    });
    // Sent only once the transaction is committed: a commit can still fail after the last write.
    result.outcome = outcome;
  };

  /** What wakes an agent is worked out before its `commit` runs. So each recipient's commit starts the next one, and the last opens the transaction. */
  const deliver = async (index: number, stores: Store[]): Promise<void> => {
    if (index === to.length) return save(stores);
    const { recipient, target } = to[index];
    const commit: CommitNotification = async <T extends StoredNotification>(write: (tx: ExtendedTransactionClient) => Promise<T | null>) => {
      let stored: T | null = null;
      await deliver(index + 1, [...stores, async (tx) => (stored = await write(tx)) !== null]);
      return result.outcome === "sent" ? stored : null;
    };
    try {
      await createNotificationInCommit({
        companyUuid, projectUuid, projectName,
        recipientType: recipient.type, recipientUuid: recipient.uuid,
        entityType: target.type, entityUuid: target.uuid, entityTitle: plain(target.title),
        // The sender is Chorus, also when the recipient caused the change: a message from an agent to itself is dropped.
        actorType: SYSTEM_ACTOR.type, actorUuid: SYSTEM_ACTOR.uuid, actorName: SYSTEM_ACTOR.name,
        message: text, details,
        ...(recipient.type === "agent" ? { action: "mentioned", resumeOwnSession: true, pullRequests } : { action }),
      }, commit);
    } catch (err) {
      // Delivery can also fail after the commit; the message is saved by then, and the other recipients still get theirs.
      if (result.outcome !== "sent") throw err;
      log.error({ err, entityUuid: target.uuid, action }, "Message saved, but its live delivery failed");
    }
  };

  if (to.length) await deliver(0, []);
  if (result.outcome === "sent") for (const publish of result.publish) publish();
  return result.outcome;
}
