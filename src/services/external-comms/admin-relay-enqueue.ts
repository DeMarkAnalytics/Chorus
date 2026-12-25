import type { ExtendedTransactionClient } from "@/lib/prisma";
import { canActorAccessProject, resolveEntityProjectUuid } from "@/services/project-access.service";
import { currentThread, questionConversation } from "./admin-thread";
import { activeAdmins, defaultAdmin, deliveryProvider, workspaceProviders } from "./delivery";

interface Mention {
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

/** Queues an agent's comment for each admin it mentions. Returns whether an answer goes to the conversation of `replyToCommentUuid`. */
export async function enqueueAdminRelays(
  tx: ExtendedTransactionClient, comment: RelayComment, mentions: Mention[],
): Promise<boolean | undefined> {
  const { companyUuid, commentUuid, targetType, targetUuid, authorUuid, replyToCommentUuid } = comment;
  const mentionedUsers = mentions.filter(mention => mention.type === "user").map(mention => mention.uuid);
  const actor = await tx.agent.findUnique({
    where: { companyUuid_builtInKind: { companyUuid, builtInKind: "external_comms" } },
    select: { uuid: true },
  });
  if (actor?.uuid === authorUuid) return;
  const alias = mentions.some(mention => mention.type === "agent" && mention.uuid === actor?.uuid);
  if (!mentionedUsers.length && !alias) return;

  const providers = await workspaceProviders(tx, companyUuid);
  if (!providers.length) return;
  const aliasUser = alias ? await defaultAdmin(tx, companyUuid, providers) : undefined;
  const admins = await activeAdmins(tx, companyUuid, aliasUser ? [...mentionedUsers, aliasUser] : mentionedUsers);
  if (!admins.length) return;
  const projectUuid = await resolveEntityProjectUuid(companyUuid, targetType, targetUuid, tx);
  if (!projectUuid || !await canActorAccessProject(companyUuid, { type: "agent", uuid: authorUuid }, projectUuid, "viewer", tx)) return;

  const route = { companyUuid, agentUuid: authorUuid, entityType: targetType, entityUuid: targetUuid };
  const rows = [];
  let hintUsed = false;
  for (const userUuid of admins) {
    if (!await canActorAccessProject(companyUuid, { type: "user", uuid: userUuid }, projectUuid, "viewer", tx)) continue;
    const question = replyToCommentUuid && await questionConversation(tx, route, providers, userUuid, replyToCommentUuid);
    const delivery = question || await deliveryProvider(tx, companyUuid, userUuid, providers);
    if (!delivery) continue;
    hintUsed ||= Boolean(question && question.destination);
    const { provider, externalUser } = delivery;
    const destination = (question && question.destination) || await currentThread(tx, provider, route, externalUser);
    rows.push({
      provider, ...route, commentUuid, userUuid, externalUser, ...destination,
      legacyAlias: !mentionedUsers.includes(userUuid),
    });
  }
  if (!rows.length) return;
  // Allocate queue positions in commit order for concurrent comments in this conversation.
  const conversation = JSON.stringify(["external-admin-relay", companyUuid, authorUuid, targetType, targetUuid]);
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${conversation}, 0))`;
  await tx.externalAdminRelay.createMany({ data: rows, skipDuplicates: true });
  return hintUsed;
}
