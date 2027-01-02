// Queues messages to one person with no comment behind them: one per approval request, one per pull request that can be merged, and a daily summary.

import type { ApprovalRequest, ExternalUserNotice } from "@/generated/prisma/client";
import { digestTime, localDate } from "@/lib/digest-time";
import logger from "@/lib/logger";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { buildPendingItems, type BuildPendingOptions } from "@/services/pending-actions.service";
import type { ResearchDb } from "@/services/research-eligibility.service";
import { activeAdmins, deliveryProvider, workspaceProviders } from "./delivery";
import { enabledProviders } from "./registry";
import { configuredCompany } from "./routing";

const log = logger.child({ module: "external-user-notices" });
/** Embedded PGlite never runs the sender. */
const senderRuns = () => process.env.CHORUS_USE_PGLITE !== "1";

/** Queues one message per addressee in the transaction that raises the request. The sender checks project access. */
export async function enqueueApprovalNotices(
  tx: ExtendedTransactionClient, request: Pick<ApprovalRequest, "uuid" | "companyUuid">, addressees: string[],
) {
  await enqueue(tx, { companyUuid: request.companyUuid, kind: "approval_request", refKey: request.uuid }, addressees);
}

/** What a notice about a pull request is stored under: once for each commit that became ready. */
export const pullRequestNoticeKey = {
  write: ({ branchUuid, sha }: { branchUuid: string; sha: string }) => `${branchUuid}:${sha}`,
  read: (refKey: string) => {
    const [branchUuid, sha] = refKey.split(":");
    return { branchUuid, sha };
  },
};

/** Queues one message to the person in the transaction that tells them about the pull request. The sender checks that it still holds. */
export async function enqueuePullRequestNotice(
  tx: ResearchDb, { companyUuid, ...pullRequest }: { companyUuid: string; branchUuid: string; sha: string }, userUuid: string,
) {
  await enqueue(tx, { companyUuid, kind: "pull_request_ready", refKey: pullRequestNoticeKey.write(pullRequest) }, [userUuid]);
}

async function enqueue(tx: ResearchDb, notice: Pick<ExternalUserNotice, "companyUuid" | "kind" | "refKey">, addressees: string[]) {
  const { companyUuid } = notice;
  if (!senderRuns()) return;
  const providers = await workspaceProviders(tx, companyUuid);
  if (!providers.length) return;
  const data = [];
  for (const userUuid of await activeAdmins(tx, companyUuid, addressees)) {
    const delivery = await deliveryProvider(tx, companyUuid, userUuid, providers);
    if (delivery) data.push({ ...notice, provider: delivery.provider, userUuid, nextAttemptAt: new Date() });
  }
  if (data.length) await tx.externalUserNotice.createMany({ data, skipDuplicates: true });
}

export const wantsDigest = async (companyUuid: string, userUuid: string) => !await prisma.notificationPreference.findFirst({
  where: { companyUuid, ownerType: "user", ownerUuid: userUuid, pendingDigest: false }, select: { uuid: true },
});

/** The person's requests raised before today's digest hour, oldest first, and all the items they were read from. */
export async function waitingRequests(companyUuid: string, userUuid: string, now: Date, options?: BuildPendingOptions) {
  const due = +digestTime(now);
  const items = await buildPendingItems({ type: "user", companyUuid, actorUuid: userUuid }, options);
  return { items, requests: items.filter(item => item.type === "approval_requested" && Date.parse(item.waitingSince) < due) };
}

/** Queues today's summary for everyone with a request raised before the digest hour. Safe to repeat. */
export async function enqueuePendingSummaries(now: Date) {
  if (!senderRuns()) return;
  const companies = new Set<string>();
  for (const { id } of enabledProviders()) {
    const companyUuid = await configuredCompany(id);
    if (companyUuid) companies.add(companyUuid);
  }
  for (const companyUuid of companies) await enqueueCompanySummaries(companyUuid, now);
}

async function enqueueCompanySummaries(companyUuid: string, now: Date) {
  const key = { companyUuid, kind: "pending_summary", refKey: localDate(now) };
  // On any provider, so nobody gets a second summary when the provider that reaches them changes during the day.
  const queued = await prisma.externalUserNotice.findMany({ where: key, select: { userUuid: true } });
  const providers = await workspaceProviders(prisma, companyUuid);
  for (const userUuid of await activeAdmins(prisma, companyUuid)) {
    if (queued.some(notice => notice.userUuid === userUuid)) continue;
    try {
      const delivery = await deliveryProvider(prisma, companyUuid, userUuid, providers);
      if (!delivery || !await wantsDigest(companyUuid, userUuid)) continue;
      const { requests } = await waitingRequests(companyUuid, userUuid, now, { types: ["approval_requested"] });
      if (!requests.length) continue;
      const { provider } = delivery;
      await prisma.externalUserNotice.createMany({ data: { ...key, provider, userUuid, nextAttemptAt: new Date() }, skipDuplicates: true });
    } catch (err) {
      log.error({ err, userUuid }, "Could not queue a pending summary");
    }
  }
}
