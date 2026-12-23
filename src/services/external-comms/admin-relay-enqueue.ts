import type { ExtendedTransactionClient } from "@/lib/prisma";
import { canActorAccessProject, resolveEntityProjectUuid } from "@/services/project-access.service";
import { replyDestination } from "./admin-thread";
import { isLegacySlackMention } from "./legacy-mention";
import { hasSlackWorkspace } from "./routing";
import { linkLargeTables, requireSlackLength, type SlackPostInfo } from "./slack-format";
import { slackSettings } from "./slack-settings";

interface SlackMention {
  type: string;
  uuid: string;
}

interface RelayComment {
  companyUuid: string;
  commentUuid: string;
  targetType: string;
  targetUuid: string;
  authorUuid: string;
  replyToCommentUuid?: string;
}

/** What an agent wrote for Slack: the post itself, or its short version. */
export interface RelayPost {
  content: string;
  slackText?: string;
}

const TOO_LONG_ADVICE = "Nothing was saved or changed. Add `slackText`, a short version for Slack, or shorten the post. " +
  "Chorus keeps the full post.";

/** Measures the Slack version of a post, and refuses one that is over the limit. */
function checkPost({ content, slackText }: RelayPost, advice = TOO_LONG_ADVICE): SlackPostInfo {
  const markdown = slackText ?? content;
  const limit = slackSettings().maxMessageLength;
  return { length: requireSlackLength(markdown, limit, advice), limit, changes: linkLargeTables(markdown).changes };
}

type RelayAuthor = Omit<RelayComment, "commentUuid" | "replyToCommentUuid">;

async function relayRecipients(
  tx: ExtendedTransactionClient, { companyUuid, targetType, targetUuid, authorUuid }: RelayAuthor, mentions: SlackMention[],
) {
  const candidateUsers = mentions.filter(mention => mention.type === "user").map(mention => mention.uuid);
  const actor = await tx.agent.findUnique({
    where: { companyUuid_builtInKind: { companyUuid, builtInKind: "external_comms" } },
    select: { uuid: true },
  });
  if (actor?.uuid === authorUuid) return [];
  const alias = mentions.some(mention => isLegacySlackMention(mention) ||
    (mention.type === "agent" && mention.uuid === actor?.uuid));
  const defaultAdmin = alias && slackSettings().adminUserId;
  if (!candidateUsers.length && !defaultAdmin) return [];

  const identities = await tx.externalUserIdentity.findMany({
    where: {
      provider: "slack", companyUuid,
      OR: [
        { userUuid: { in: candidateUsers } },
        ...(defaultAdmin ? [{ externalUser: defaultAdmin }] : []),
      ],
    },
    select: { userUuid: true, externalUser: true },
  });
  if (!identities.length || !await hasSlackWorkspace(companyUuid, tx)) return [];

  const admins = await tx.user.findMany({
    where: {
      companyUuid, uuid: { in: identities.map(identity => identity.userUuid) },
      workspaceAdmin: true, status: "active", deletedAt: null,
    },
    select: { uuid: true },
  });
  if (!admins.length) return [];
  const projectUuid = await resolveEntityProjectUuid(companyUuid, targetType, targetUuid, tx);
  if (!projectUuid || !await canActorAccessProject(companyUuid, { type: "agent", uuid: authorUuid }, projectUuid, "viewer", tx)) return [];

  const mappedAdmins = new Set(admins.map(admin => admin.uuid));
  const recipients = [];
  for (const { userUuid, externalUser } of identities) {
    if (!mappedAdmins.has(userUuid) ||
        !await canActorAccessProject(companyUuid, { type: "user", uuid: userUuid }, projectUuid, "viewer", tx)) continue;
    recipients.push({ userUuid, externalUser, legacyAlias: !candidateUsers.includes(userUuid) });
  }
  return recipients;
}

/** Refuses a post that is too long for Slack before the caller changes anything. */
export async function checkAdminRelays(
  tx: ExtendedTransactionClient, author: RelayAuthor, mentions: SlackMention[], post: RelayPost,
): Promise<void> {
  if ((await relayRecipients(tx, author, mentions)).length) checkPost(post);
}

export async function enqueueAdminRelays(
  tx: ExtendedTransactionClient, comment: RelayComment, mentions: SlackMention[], post: RelayPost, advice?: string,
): Promise<{ hintUsed: boolean; slack: SlackPostInfo } | undefined> {
  const { companyUuid, commentUuid, targetType, targetUuid, authorUuid } = comment;
  const recipients = await relayRecipients(tx, comment, mentions);
  if (!recipients.length) return;
  const slack = checkPost(post, advice);
  const route = { companyUuid, agentUuid: authorUuid, entityType: targetType, entityUuid: targetUuid };
  const rows = [];
  let hintUsed = false;
  for (const recipient of recipients) {
    const reply = await replyDestination(tx, route, recipient.externalUser, comment.replyToCommentUuid);
    hintUsed ||= reply.hintUsed;
    rows.push({
      provider: "slack", ...route, commentUuid, ...recipient, ...reply.destination, shortText: post.slackText,
    });
  }
  // Allocate queue positions in commit order for concurrent comments in this conversation.
  const conversation = JSON.stringify(["slack-admin-relay", companyUuid, authorUuid, targetType, targetUuid]);
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${conversation}, 0))`;
  await tx.externalAdminRelay.createMany({ data: rows, skipDuplicates: true });
  return { hintUsed, slack };
}
