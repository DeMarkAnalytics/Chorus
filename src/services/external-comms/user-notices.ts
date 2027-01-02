// Sends the messages that user-notices-enqueue.ts queued.

import { Prisma, type ApprovalRequest, type ExternalUserNotice } from "@/generated/prisma/client";
import { localDate } from "@/lib/digest-time";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { approvalTargetKey, loadApprovalTargets } from "@/services/approval-request-target";
import { wantsPullRequests } from "@/services/idea-notice.service";
import { countPendingItems } from "@/services/pending-actions.service";
import { canActorAccessProject } from "@/services/project-access.service";
import { notHiddenBy } from "@/services/pull-request-watch-marks.service";
import { agentIconUrl } from "./agent-icon";
import { writeExternalAudit } from "./audit";
import { activeAdmins, linkedUser } from "./delivery";
import { recordNotice } from "./notice-thread";
import { externalEntityTypes, type ExternalAudit } from "./outbound";
import { ReplayRateLimited, findSent, wasRejected, type ExternalChannelProvider, type SendRequest, type SentMessage } from "./provider";
import { approvalRequestMessage, pendingSummaryMessage, pullRequestReadyMessage } from "./relay-message";
import { ageLabel, configuredCompany } from "./routing";
import { pullRequestNoticeKey, waitingRequests, wantsDigest } from "./user-notices-enqueue";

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

type NoticeMessage = { externalUser: string } & Pick<SendRequest, "text" | "displayName" | "iconUrl">;

/** The message as of now, or nothing if it is no longer due. */
async function composeNotice(
  provider: ExternalChannelProvider, notice: ExternalUserNotice, request: ApprovalRequest | null,
): Promise<NoticeMessage | undefined> {
  const { companyUuid, userUuid } = notice;
  const externalUser = await linkedUser(prisma, provider.id, companyUuid, userUuid);
  if (!externalUser || !(await activeAdmins(prisma, companyUuid, [userUuid])).length) return;

  if (notice.kind === "pending_summary") {
    const now = new Date();
    if (notice.refKey !== localDate(now) || !await wantsDigest(companyUuid, userUuid)) return;
    const { items, requests } = await waitingRequests(companyUuid, userUuid, now);
    if (!requests.length) return;
    return {
      externalUser,
      text: pendingSummaryMessage(provider, requests.map(item => ({
        question: item.request?.question ?? item.entity.title,
        agentName: item.actor?.name,
        age: ageLabel(+now - Date.parse(item.waitingSince)),
      })), countPendingItems(items).total - requests.length),
    };
  }

  if (notice.kind === "pull_request_ready") {
    const { branchUuid, sha } = pullRequestNoticeKey.read(notice.refKey);
    const row = await prisma.ideaBranch.findFirst({
      where: { uuid: branchUuid, companyUuid, prNumber: { not: null }, watches: { some: { readySha: sha, ...notHiddenBy(userUuid, sha) } } },
      select: { prNumber: true, prUrl: true, repository: { select: { repo: true, idea: { select: { uuid: true, title: true, projectUuid: true } } } } },
    });
    if (!row) return;
    const { repo, idea } = row.repository;
    const person = { type: "user" as const, uuid: userUuid };
    if (!await wantsPullRequests(prisma, person) || !await canActorAccessProject(companyUuid, person, idea.projectUuid, "viewer")) return;
    return { externalUser, text: pullRequestReadyMessage(provider, { repo, number: row.prNumber!, url: row.prUrl }, { type: "idea", ...idea }) };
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
    externalUser, displayName: name, iconUrl: agentIconUrl(name),
    text: approvalRequestMessage(provider, name, { type, uuid, projectUuid: target.projectUuid, title: target.title }, question),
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
    if (!provider.capabilities.sendReceipts) {
      await finish(lease);
      log.warn({ provider: provider.id, noticeUuid: uuid }, "A user notice may not have arrived and is not sent again");
      return;
    }
    sent = await findSent(provider, { channel: notice.channel, since: attemptedAt, sendId: uuid });
  }
  const message = sent ? undefined : await composeNotice(provider, notice, request);
  if (!sent && !message) {
    await finish(lease);
    return;
  }

  const entityType = externalEntityTypes.find(type => type === request?.targetType);
  const audit: ExternalAudit = {
    provider: provider.id,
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
      if (!prepared) return;
      if (!current()) {
        // Nothing was sent, so this does not count as an attempt.
        await updateLeased(lease, Prisma.sql`"channel" = ${notice.channel}, "attemptedAt" = ${attemptedAt}`);
        return;
      }
      sent = await provider.send({
        destination: { channel }, ...content, sendId: uuid,
      }).catch(async error => {
        if (wasRejected(provider, error)) {
          await updateLeased(lease, Prisma.sql`"attemptedAt" = NULL`);
        }
        throw error;
      });
    }
    const receipt = sent!;
    Object.assign(audit, { channel: receipt.channel, ts: receipt.ts });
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
      log.warn({ provider: provider.id, noticeUuid: notice.uuid }, "Could not send a user notice and will try again");
    }
  }
}
