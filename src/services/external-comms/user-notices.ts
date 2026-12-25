// Sends the messages that user-notices-enqueue.ts queued.

import { Prisma, type ApprovalRequest, type ExternalUserNotice } from "@/generated/prisma/client";
import { localDate } from "@/lib/digest-time";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { approvalTargetKey, loadApprovalTargets } from "@/services/approval-request-target";
import { canActorAccessProject } from "@/services/project-access.service";
import { linkedAdmins } from "./admin-relay-enqueue";
import { agentIcon } from "./agent-icon";
import { writeExternalAudit } from "./audit";
import { recordNotice } from "./notice-thread";
import { externalEntityTypes, type ExternalAudit } from "./outbound";
import { ReplayRateLimited, type ExternalChannelProvider, type SendRequest, type SentMessage } from "./provider";
import { approvalRequestMessage, pendingSummaryMessage } from "./relay-message";
import { ageLabel, configuredCompany } from "./routing";
import { waitingRequests, wantsDigest } from "./user-notices-enqueue";

const log = logger.child({ module: "external-user-notices" });
const LEASE_MS = 120_000;
const SEND_BUDGET_MS = 15_000;
const RETRY_DELAY_MS = 15_000;
const MAX_RETRY_DELAY_MS = 5 * 60_000;
const BATCH = 10;

type Lease = { uuid: string; nextAttemptAt: Date };

/** A single statement, unlike `updateMany`, so it cannot requeue a notice that a reply records at the same time. */
function updateLeased({ uuid, nextAttemptAt }: Lease, set: Prisma.Sql) {
  return prisma.$executeRaw`UPDATE "ExternalUserNotice" SET ${set} WHERE "uuid" = ${uuid} AND "nextAttemptAt" = ${nextAttemptAt}`;
}
const finish = (lease: Lease) => updateLeased(lease, Prisma.sql`"nextAttemptAt" = NULL`);

type NoticeMessage = { externalUser: string } & Pick<SendRequest, "text" | "displayName" | "iconUrl" | "iconEmoji">;

/** The message as of now, or nothing if it is no longer due. */
async function composeNotice(notice: ExternalUserNotice, request: ApprovalRequest | null): Promise<NoticeMessage | undefined> {
  const { companyUuid, userUuid } = notice;
  const [admin] = await linkedAdmins(prisma, companyUuid, { userUuid });
  if (!admin) return;
  const { externalUser } = admin;

  if (notice.kind === "pending_summary") {
    const now = new Date();
    if (notice.refKey !== localDate(now) || !await wantsDigest(companyUuid, userUuid)) return;
    const { items, requests } = await waitingRequests(companyUuid, userUuid, now);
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
  provider: ExternalChannelProvider, notice: ExternalUserNotice, lease: Lease, current: () => boolean,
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
    await finish(lease);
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
      const prepared = await updateLeased(lease, Prisma.sql`"channel" = ${channel}, "attemptedAt" = ${new Date()}`);
      if (!prepared || !current()) return;
      sent = await provider.send({
        destination: { channel }, ...content, noticeUuid: uuid,
      }).catch(async error => {
        if (provider.isDefinitiveSendRejection?.(error)) {
          await updateLeased(lease, Prisma.sql`"attemptedAt" = NULL`);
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
  const companyUuid = await configuredCompany(provider.id);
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
      await finish(lease);
      continue;
    }
    try {
      await deliverNotice(provider, notice, lease, current);
    } catch (error) {
      const now = Date.now();
      const delay = Math.max(RETRY_DELAY_MS, Math.min(MAX_RETRY_DELAY_MS, now - +notice.createdAt));
      const retryAt = new Date(error instanceof ReplayRateLimited ? error.retryAt : now + delay);
      await updateLeased(lease, Prisma.sql`"nextAttemptAt" = ${retryAt}`);
      log.warn({ noticeUuid: notice.uuid }, "Could not send a user notice and will retry");
    }
  }
}
