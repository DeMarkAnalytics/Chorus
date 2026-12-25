// Queues messages to one person with no comment behind them: one per approval request, and a daily summary.

import type { ApprovalRequest } from "@/generated/prisma/client";
import { digestTime, localDate } from "@/lib/digest-time";
import logger from "@/lib/logger";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { buildPendingItems, type BuildPendingOptions } from "@/services/pending-actions.service";
import { linkedAdmins } from "./admin-relay-enqueue";
import { commonSettings } from "./registry";
import { configuredCompany } from "./routing";

const log = logger.child({ module: "external-user-notices" });
const PROVIDER = "slack";

/** The workspace that gets notices, if any. Embedded PGlite never runs the sender. */
async function noticeCompany(db: ExtendedTransactionClient = prisma) {
  if (!commonSettings(PROVIDER).enabled || process.env.CHORUS_USE_PGLITE === "1") return;
  return configuredCompany(PROVIDER, db);
}

/** Queues one message per addressee in the transaction that raises the request. The sender checks project access. */
export async function enqueueApprovalNotices(
  tx: ExtendedTransactionClient, request: Pick<ApprovalRequest, "uuid" | "companyUuid">, addressees: string[],
) {
  const { companyUuid, uuid: refKey } = request;
  if (await noticeCompany(tx) !== companyUuid) return;
  const data = (await linkedAdmins(tx, companyUuid, { userUuid: { in: addressees } })).map(({ userUuid }) => (
    { provider: PROVIDER, companyUuid, userUuid, kind: "approval_request", refKey, nextAttemptAt: new Date() }
  ));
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
  const companyUuid = await noticeCompany();
  if (!companyUuid) return;
  const key = { provider: PROVIDER, companyUuid, kind: "pending_summary", refKey: localDate(now) };
  const queued = await prisma.externalUserNotice.findMany({ where: key, select: { userUuid: true } });
  for (const { userUuid } of await linkedAdmins(prisma, companyUuid)) {
    if (queued.some(notice => notice.userUuid === userUuid)) continue;
    try {
      if (!await wantsDigest(companyUuid, userUuid)) continue;
      const { requests } = await waitingRequests(companyUuid, userUuid, now, { types: ["approval_requested"] });
      if (!requests.length) continue;
      await prisma.externalUserNotice.createMany({ data: { ...key, userUuid, nextAttemptAt: new Date() }, skipDuplicates: true });
    } catch (err) {
      log.error({ err, userUuid }, "Could not queue a pending summary");
    }
  }
}
