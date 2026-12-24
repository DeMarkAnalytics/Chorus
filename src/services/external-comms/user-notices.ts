// Messages to one person with no comment behind them: one per approval request, and a daily summary.

import type { ApprovalRequest, ExternalUserNotice } from "@/generated/prisma/client";
import { digestTime, localDate } from "@/lib/digest-time";
import logger from "@/lib/logger";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { approvalTargetKey, loadApprovalTargets } from "@/services/approval-request-target";
import { buildPendingItems, type BuildPendingOptions } from "@/services/pending-actions.service";
import { canActorAccessProject } from "@/services/project-access.service";
import { agentIcon } from "./agent-icon";
import { writeExternalAudit } from "./audit";
import { recordNotice } from "./notice-thread";
import { externalEntityTypes, type ExternalAudit } from "./outbound";
import { ReplayRateLimited, type ExternalChannelProvider, type SendRequest, type SentMessage } from "./provider";
import { approvalRequestMessage, pendingSummaryMessage } from "./relay-message";
import { ageLabel, configuredSlackCompany } from "./routing";
import { slackSettings } from "./slack-settings";

const log = logger.child({ module: "external-user-notices" });
const PROVIDER = "slack";
const LEASE_MS = 120_000;
const SEND_BUDGET_MS = 15_000;
const RETRY_DELAY_MS = 15_000;
const BATCH = 10;

/** The workspace that gets notices, if any. Embedded PGlite never runs the sender. */
async function noticeCompany(db: ExtendedTransactionClient = prisma) {
  if (!slackSettings().enabled || process.env.CHORUS_USE_PGLITE === "1") return;
  return configuredSlackCompany(db);
}

/** Active workspace admins with a linked account, as for comment relays. */
async function linkedAdmins(db: ExtendedTransactionClient, provider: string, companyUuid: string, userUuids?: string[]) {
  const identities = await db.externalUserIdentity.findMany({
    where: { provider, companyUuid, userUuid: userUuids && { in: userUuids } }, select: { userUuid: true, externalUser: true },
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

/** Queues one message per addressee in the transaction that raises the request. */
export async function enqueueApprovalNotices(
  tx: ExtendedTransactionClient, request: Pick<ApprovalRequest, "uuid" | "companyUuid">, addressees: string[], projectUuid: string,
) {
  const { companyUuid, uuid: refKey } = request;
  if (await noticeCompany(tx) !== companyUuid) return;
  const data = [];
  for (const { userUuid } of await linkedAdmins(tx, PROVIDER, companyUuid, addressees)) {
    if (!await canActorAccessProject(companyUuid, { type: "user", uuid: userUuid }, projectUuid, "viewer", tx)) continue;
    data.push({ provider: PROVIDER, companyUuid, userUuid, kind: "approval_request", refKey, nextAttemptAt: new Date() });
  }
  if (data.length) await tx.externalUserNotice.createMany({ data, skipDuplicates: true });
}

const wantsDigest = async (companyUuid: string, userUuid: string) => !await prisma.notificationPreference.findFirst({
  where: { companyUuid, ownerType: "user", ownerUuid: userUuid, pendingDigest: false }, select: { uuid: true },
});

/** The person's requests raised before `due`, oldest first, and all the items they were read from. */
async function waitingRequests(companyUuid: string, userUuid: string, due: Date, options?: BuildPendingOptions) {
  const items = await buildPendingItems({ type: "user", companyUuid, actorUuid: userUuid }, options);
  return { items, requests: items.filter(item => item.type === "approval_requested" && Date.parse(item.waitingSince) < +due) };
}

/** Queues today's summary for everyone with a request raised before `due`. Safe to repeat. */
export async function enqueuePendingSummaries(now: Date, due: Date) {
  const companyUuid = await noticeCompany();
  if (!companyUuid) return;
  const key = { provider: PROVIDER, companyUuid, kind: "pending_summary", refKey: localDate(now) };
  const queued = await prisma.externalUserNotice.findMany({ where: key, select: { userUuid: true } });
  for (const { userUuid } of await linkedAdmins(prisma, PROVIDER, companyUuid)) {
    if (queued.some(notice => notice.userUuid === userUuid)) continue;
    try {
      if (!await wantsDigest(companyUuid, userUuid)) continue;
      const { requests } = await waitingRequests(companyUuid, userUuid, due, { types: ["approval_requested"] });
      if (!requests.length) continue;
      await prisma.externalUserNotice.createMany({ data: { ...key, userUuid, nextAttemptAt: new Date() }, skipDuplicates: true });
    } catch (err) {
      log.error({ err, userUuid }, "Could not queue a pending summary");
    }
  }
}

type NoticeMessage = { externalUser: string } & Pick<SendRequest, "text" | "displayName" | "iconUrl" | "iconEmoji">;

/** The message as of now, or nothing if it is no longer due. */
async function composeNotice(notice: ExternalUserNotice, request: ApprovalRequest | null): Promise<NoticeMessage | undefined> {
  const { provider, companyUuid, userUuid } = notice;
  const [admin] = await linkedAdmins(prisma, provider, companyUuid, [userUuid]);
  if (!admin) return;
  const { externalUser } = admin;

  if (notice.kind === "pending_summary") {
    const now = new Date();
    if (notice.refKey !== localDate(now) || !await wantsDigest(companyUuid, userUuid)) return;
    const { items, requests } = await waitingRequests(companyUuid, userUuid, digestTime(now));
    if (!requests.length) return;
    return {
      externalUser,
      text: pendingSummaryMessage(requests.map(item => ({
        question: item.request?.question ?? item.entity.title,
        agentName: item.actor?.name,
        age: ageLabel(+now - Date.parse(item.waitingSince)),
      })), items.length - requests.length),
    };
  }

  if (request?.status !== "open") return;
  const { targetType: type, targetUuid: uuid, createdByUuid, question } = request;
  const [targets, agent] = await Promise.all([
    loadApprovalTargets(companyUuid, [request]),
    prisma.agent.findFirst({ where: { companyUuid, uuid: createdByUuid }, select: { name: true } }),
  ]);
  const target = targets.get(approvalTargetKey(request));
  if (!target || target.unavailable) return;
  if (!await canActorAccessProject(companyUuid, { type: "user", uuid: userUuid }, target.projectUuid, "viewer")) return;
  const name = agent?.name ?? "An agent";
  return {
    externalUser, displayName: name, ...agentIcon(name),
    text: approvalRequestMessage(name, { type, uuid, projectUuid: target.projectUuid, title: target.title }, question),
  };
}

async function deliverNotice(
  provider: ExternalChannelProvider, notice: ExternalUserNotice, lease: { uuid: string; nextAttemptAt: Date }, current: () => boolean,
) {
  const { uuid, companyUuid, attemptedAt } = notice;
  const request = notice.kind === "approval_request"
    ? await prisma.approvalRequest.findFirst({ where: { companyUuid, uuid: notice.refKey } }) : null;

  let sent: SentMessage | undefined;
  if (attemptedAt && notice.channel) {
    // An earlier send may have reached the person. Look for it first, even if the message is no longer due.
    if (!provider.findRelayedMessage) throw new Error("Message recovery is unavailable");
    const after = String(Math.floor(+attemptedAt / 1_000) - 60);
    sent = await provider.findRelayedMessage({ channel: notice.channel, after, relayUuid: uuid });
  }
  const message = sent ? undefined : await composeNotice(notice, request);
  if (!sent && !message) {
    await prisma.externalUserNotice.updateMany({ where: lease, data: { nextAttemptAt: null } });
    return;
  }

  const entityType = externalEntityTypes.find(type => type === request?.targetType);
  const audit: ExternalAudit = {
    entity: request && entityType ? { type: entityType, uuid: request.targetUuid } : null,
    channel: notice.channel, ts: null, permalink: null,
  };
  let ok = false;
  try {
    if (message) {
      const { externalUser, ...content } = message;
      const channel = await provider.openDirectMessage(externalUser);
      audit.channel = channel;
      if (!current() || Date.now() + SEND_BUDGET_MS >= +lease.nextAttemptAt) return;
      const prepared = await prisma.externalUserNotice.updateMany({ where: lease, data: { channel, attemptedAt: new Date() } });
      if (!prepared.count || !current()) return;
      sent = await provider.send({
        destination: { channel }, ...content, metadata: { type: "chorus_notice", payload: { relayUuid: uuid } },
      }).catch(async error => {
        if (provider.isDefinitiveSendRejection?.(error)) {
          await prisma.externalUserNotice.updateMany({ where: lease, data: { attemptedAt: null } });
        }
        throw error;
      });
    }
    const receipt = sent!;
    Object.assign(audit, receipt);
    await prisma.$transaction(tx => recordNotice(tx, notice, receipt));
    ok = true;
  } finally {
    writeExternalAudit("relay_user_notice", request?.createdByUuid ?? null, audit, ok);
  }
}

export async function drainUserNotices(provider: ExternalChannelProvider, current: () => boolean) {
  const companyUuid = await configuredSlackCompany();
  if (!companyUuid) return;
  for (let count = 0; count < BATCH && current(); count++) {
    const nextAttemptAt = new Date(Date.now() + LEASE_MS);
    const [notice] = await prisma.$queryRaw<ExternalUserNotice[]>`
      UPDATE "ExternalUserNotice" SET "nextAttemptAt" = ${nextAttemptAt}
      WHERE "uuid" = (
        SELECT "uuid" FROM "ExternalUserNotice"
        WHERE "provider" = ${provider.id} AND "nextAttemptAt" <= ${new Date()}
        ORDER BY "nextAttemptAt", "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      RETURNING *
    `;
    if (!notice) return;
    const lease = { uuid: notice.uuid, nextAttemptAt };
    if (notice.companyUuid !== companyUuid) {
      await prisma.externalUserNotice.updateMany({ where: lease, data: { nextAttemptAt: null } });
      continue;
    }
    try {
      await deliverNotice(provider, notice, lease, current);
    } catch (error) {
      const retryAt = error instanceof ReplayRateLimited ? error.retryAt : Date.now() + RETRY_DELAY_MS;
      await prisma.externalUserNotice.updateMany({ where: lease, data: { nextAttemptAt: new Date(retryAt) } });
      log.warn({ noticeUuid: notice.uuid }, "Could not send a user notice and will retry");
    }
  }
}
