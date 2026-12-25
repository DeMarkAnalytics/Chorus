import type { Prisma } from "@/generated/prisma/client";
import type { ExtendedTransactionClient } from "@/lib/prisma";
import { canActorAccessProject, resolveEntityProjectUuid } from "@/services/project-access.service";
import { replyDestination } from "./admin-thread";
import { isLegacySlackMention } from "./legacy-mention";
import { commonSettings } from "./registry";
import { servesWorkspace } from "./routing";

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

/** Active workspace admins with a linked Slack account. */
export async function linkedAdmins(
  db: ExtendedTransactionClient, companyUuid: string, where?: Prisma.ExternalUserIdentityWhereInput,
) {
  const identities = await db.externalUserIdentity.findMany({
    where: { ...where, provider: "slack", companyUuid }, select: { userUuid: true, externalUser: true },
  });
  if (!identities.length) return [];
  const admins = await db.user.findMany({
    where: {
      companyUuid, uuid: { in: identities.map(identity => identity.userUuid) },
      workspaceAdmin: true, status: "active", deletedAt: null,
    },
    select: { uuid: true },
  });
  return identities.filter(({ userUuid }) => admins.some(admin => admin.uuid === userUuid));
}

export async function enqueueAdminRelays(tx: ExtendedTransactionClient, comment: RelayComment, mentions: SlackMention[]) {
  const { companyUuid, commentUuid, targetType, targetUuid, authorUuid } = comment;
  const candidateUsers = mentions.filter(mention => mention.type === "user").map(mention => mention.uuid);
  const actor = await tx.agent.findUnique({
    where: { companyUuid_builtInKind: { companyUuid, builtInKind: "external_comms" } },
    select: { uuid: true },
  });
  if (actor?.uuid === authorUuid) return;
  const alias = mentions.some(mention => isLegacySlackMention(mention) ||
    (mention.type === "agent" && mention.uuid === actor?.uuid));
  const defaultAdmin = alias && commonSettings("slack").adminUser;
  if (!candidateUsers.length && !defaultAdmin) return;

  const admins = await linkedAdmins(tx, companyUuid, {
    OR: [
      { userUuid: { in: candidateUsers } },
      ...(defaultAdmin ? [{ externalUser: defaultAdmin }] : []),
    ],
  });
  if (!admins.length || !await servesWorkspace("slack", companyUuid, tx)) return;
  const projectUuid = await resolveEntityProjectUuid(companyUuid, targetType, targetUuid, tx);
  if (!projectUuid || !await canActorAccessProject(companyUuid, { type: "agent", uuid: authorUuid }, projectUuid, "viewer", tx)) return;

  const route = { companyUuid, agentUuid: authorUuid, entityType: targetType, entityUuid: targetUuid };
  const rows = [];
  let hintUsed = false;
  for (const { userUuid, externalUser } of admins) {
    if (!await canActorAccessProject(companyUuid, { type: "user", uuid: userUuid }, projectUuid, "viewer", tx)) continue;
    const reply = await replyDestination(tx, route, externalUser, comment.replyToCommentUuid);
    hintUsed ||= reply.hintUsed;
    rows.push({
      provider: "slack", ...route, commentUuid, userUuid, externalUser,
      ...reply.destination,
      legacyAlias: !candidateUsers.includes(userUuid),
    });
  }
  if (!rows.length) return;
  // Allocate queue positions in commit order for concurrent comments in this conversation.
  const conversation = JSON.stringify(["slack-admin-relay", companyUuid, authorUuid, targetType, targetUuid]);
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${conversation}, 0))`;
  await tx.externalAdminRelay.createMany({ data: rows, skipDuplicates: true });
  return hintUsed;
}
