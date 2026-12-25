import type { ExternalAdminRelay } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { didUpdate } from "@/lib/conditional-update";
import { prisma } from "@/lib/prisma";
import { canActorAccessProject, resolveEntityProjectUuid } from "@/services/project-access.service";
import { activeThread } from "./admin-thread";
import { agentIcon } from "./agent-icon";
import { writeExternalAudit } from "./audit";
import { InboundQueue } from "./inbound";
import { externalEntityTypes, type ExternalAudit } from "./outbound";
import { ExternalThreadUnavailable, ReplayRateLimited, type ExternalChannelProvider, type SentMessage } from "./provider";
import { relayMessage, slackText } from "./relay-message";
import { commonSettings } from "./registry";
import { DEPLOY_REMINDER, configuredCompany } from "./routing";
import { findTarget } from "./targets";

const log = logger.child({ module: "external-admin-relay" });
const LEASE_MS = 120_000;
const SEND_BUDGET_MS = 15_000;
const RETRY_DELAY_MS = 15_000;

type RelayLease = { uuid: string; nextAttemptAt: Date };

async function authorizedComment(job: ExternalAdminRelay) {
  const { companyUuid, commentUuid, userUuid, externalUser, provider, agentUuid, entityType, entityUuid } = job;
  if (job.legacyAlias && externalUser !== commonSettings(provider).adminUser) return;
  const [identity, admin, comment] = await Promise.all([
    prisma.externalUserIdentity.findUnique({
      where: { provider_companyUuid_userUuid: { provider, companyUuid, userUuid }, externalUser },
      select: { userUuid: true },
    }),
    prisma.user.findFirst({
      where: { companyUuid, uuid: userUuid, workspaceAdmin: true, status: "active", deletedAt: null },
      select: { uuid: true },
    }),
    prisma.comment.findFirst({
      where: {
        uuid: commentUuid, companyUuid, authorType: "agent",
        authorUuid: agentUuid, targetType: entityType, targetUuid: entityUuid,
      },
      select: { content: true },
    }),
  ]);
  if (!identity || !admin || !comment) return;

  const [agent, projectUuid] = await Promise.all([
    prisma.agent.findFirst({ where: { uuid: agentUuid, companyUuid, builtInKind: null }, select: { name: true } }),
    resolveEntityProjectUuid(companyUuid, entityType, entityUuid),
  ]);
  if (!agent || !projectUuid) return;
  if (!await canActorAccessProject(companyUuid, { type: "agent", uuid: agentUuid }, projectUuid, "viewer") ||
      !await canActorAccessProject(companyUuid, { type: "user", uuid: userUuid }, projectUuid, "viewer")) return;
  return { agent, agentUuid, entityType, entityUuid, content: comment.content };
}

function threadKey(job: ExternalAdminRelay, channel: string, comment: NonNullable<Awaited<ReturnType<typeof authorizedComment>>>) {
  const { provider, companyUuid } = job;
  const { agentUuid, entityType, entityUuid } = comment;
  return { provider, channel, companyUuid, agentUuid, entityType, entityUuid };
}

async function threadFor(key: ReturnType<typeof threadKey>) {
  const existing = await prisma.externalAdminThread.findUnique({
    where: { provider_channel_companyUuid_agentUuid_entityType_entityUuid: key },
  });
  return {
    thread: (await activeThread(prisma, existing))?.thread,
    questionTs: existing?.questionTs ?? null,
  };
}

async function finishRelay(
  lease: RelayLease,
  key: ReturnType<typeof threadKey>,
  thread: string | undefined,
  sent: SentMessage,
  questionTs: string | null,
  externalUser: string,
) {
  await prisma.$transaction(async tx => {
    const completed = await didUpdate(tx.externalAdminRelay.update({
      where: lease, data: { nextAttemptAt: null }, select: { uuid: true },
    }));
    if (!completed) return;

    await tx.externalPost.createMany({ data: { ...key, ...sent, thread }, skipDuplicates: true });
    const root = thread ?? sent.ts;
    const where = { provider_channel_companyUuid_agentUuid_entityType_entityUuid: key };
    const lastSentAt = new Date(Number(sent.ts) * 1_000);
    if (!thread) {
      // The question observed before the first send may have changed during send or recovery.
      await tx.externalAdminThread.upsert({
        where, create: { ...key, thread: root, lastSentAt, externalUser, questionTs }, update: {},
      });
      await didUpdate(tx.externalAdminThread.update({
        where: { ...where, questionTs, lastSentAt: { lt: lastSentAt } },
        data: { thread: root, lastSentAt, externalUser },
        select: { thread: true },
      }));
    } else {
      await didUpdate(tx.externalAdminThread.update({
        where: { ...where, thread, lastSentAt: { lt: lastSentAt } }, data: { lastSentAt }, select: { thread: true },
      }));
    }
    const { companyUuid, agentUuid, entityType, entityUuid } = key;
    await new InboundQueue(key.provider).subscribe({
      channel: key.channel, thread: root, route: { companyUuid, agentUuid, entityType, entityUuid },
    }, tx);
  });
}

async function deliverAdminRelay(
  provider: ExternalChannelProvider, companyUuid: string, job: ExternalAdminRelay, lease: RelayLease, current: () => boolean,
) {
  const comment = job.companyUuid === companyUuid ? await authorizedComment(job) : undefined;
  if (!comment) {
    await prisma.externalAdminRelay.updateMany({ where: lease, data: { nextAttemptAt: null } });
    return;
  }
  const { agent, agentUuid, entityType, entityUuid, content } = comment;
  const auditedType = externalEntityTypes.find(type => type === entityType);
  const audit: ExternalAudit = {
    entity: auditedType ? { type: auditedType, uuid: entityUuid } : null,
    channel: null, ts: null, permalink: null,
  };

  let ok = false;
  try {
    const channel = job.channel ?? await provider.openDirectMessage(job.externalUser);
    audit.channel = channel;
    const key = threadKey(job, channel, comment);
    const { thread, questionTs } = job.attemptedAt || job.thread
      ? { thread: job.thread ?? undefined, questionTs: job.questionTs }
      : await threadFor(key);
    let sent: SentMessage | undefined;
    if (job.attemptedAt) {
      // A transport failure can follow a successful send. Look up our own receipt before retrying.
      if (!provider.findRelayedMessage) throw new Error("Slack relay recovery is unavailable");
      const after = String(Math.floor(+job.attemptedAt / 1_000) - 60);
      sent = await provider.findRelayedMessage({ channel, thread, after, relayUuid: job.uuid });
    }

    if (!sent) {
      const target = await findTarget(prisma, entityType, entityUuid, job.companyUuid);
      const converted = slackText(content);
      const body = target?.isDeploy ? converted + "\n\n" + DEPLOY_REMINDER : converted;
      const text = target && !thread ? relayMessage(agent.name, target, body) : body;
      if (!current() || Date.now() + SEND_BUDGET_MS >= +lease.nextAttemptAt) return;
      if (!job.attemptedAt) {
        const prepared = await didUpdate(prisma.externalAdminRelay.update({
          where: lease, data: { channel, thread: thread ?? null, questionTs, attemptedAt: new Date(Date.now()) },
          select: { uuid: true },
        }));
        if (!prepared || !current()) return;
      }
      sent = await provider.send({
        destination: { channel, thread },
        displayName: agent.name,
        ...agentIcon(agent.name),
        text,
        metadata: { type: "chorus_post", payload: { agentUuid, entityType, entityUuid, relayUuid: job.uuid } },
      }).catch(async error => {
        // Only a rejected send rules out a receipt. A failed lookup must keep
        // waiting for recovery, and a deleted root uses the separate reset below.
        if (thread && !(error instanceof ExternalThreadUnavailable) && provider.isDefinitiveSendRejection?.(error)) {
          await didUpdate(prisma.externalAdminRelay.update({ where: lease, data: { attemptedAt: null }, select: { uuid: true } }));
        }
        throw error;
      });
    }
    if (sent.channel !== channel) throw new Error("Slack returned a receipt for a different DM channel");
    Object.assign(audit, sent);
    await finishRelay(lease, key, thread, sent, questionTs, job.externalUser);
    ok = true;
  } finally {
    writeExternalAudit("relay_admin_mention", agentUuid, audit, ok);
  }
}

export async function drainAdminRelays(provider: ExternalChannelProvider, current: () => boolean) {
  const companyUuid = await configuredCompany(provider.id);
  if (!companyUuid) return;
  const now = new Date(Date.now());
  // An earlier send can still establish the thread, even while leased or backing off.
  const due = await prisma.$queryRaw<ExternalAdminRelay[]>`
    SELECT job.* FROM "ExternalAdminRelay" job
    WHERE job."provider" = ${provider.id} AND job."nextAttemptAt" <= ${now}
      AND NOT EXISTS (
        SELECT 1 FROM "ExternalAdminRelay" earlier
        WHERE (earlier."provider", earlier."companyUuid", earlier."userUuid", earlier."agentUuid",
               earlier."entityType", earlier."entityUuid") =
              (job."provider", job."companyUuid", job."userUuid", job."agentUuid",
               job."entityType", job."entityUuid")
          AND earlier."position" < job."position"
          AND earlier."nextAttemptAt" IS NOT NULL
      )
    ORDER BY job."nextAttemptAt", job."position"
    LIMIT 10
  `;
  for (const job of due) {
    if (!current()) return;
    const lease = { uuid: job.uuid, nextAttemptAt: new Date(Date.now() + LEASE_MS) };
    const claimed = await didUpdate(prisma.externalAdminRelay.update({
      where: { uuid: job.uuid, nextAttemptAt: job.nextAttemptAt }, data: { nextAttemptAt: lease.nextAttemptAt },
      select: { uuid: true },
    }));
    if (!claimed) continue;
    try {
      await deliverAdminRelay(provider, companyUuid, job, lease, current);
    } catch (error) {
      if (error instanceof ExternalThreadUnavailable) {
        const { channel, thread } = error;
        const { provider, companyUuid, agentUuid, entityType, entityUuid } = job;
        const reset = await prisma.$transaction(async tx => {
          const pending = await didUpdate(tx.externalAdminRelay.update({
            where: { ...lease, channel, thread },
            data: { attemptedAt: null, thread: null, nextAttemptAt: new Date() },
            select: { uuid: true },
          }));
          if (pending) {
            const key = { provider, companyUuid, channel, agentUuid, entityType, entityUuid };
            // Slack confirmed the entire root is gone. Keep the latest question timestamp
            // so a delayed older DM cannot take over while we establish the replacement.
            await didUpdate(tx.externalAdminThread.update({
              where: { provider_channel_companyUuid_agentUuid_entityType_entityUuid: key, thread },
              data: { thread: "", lastSentAt: new Date(0) },
              select: { thread: true },
            }));
            // Other answers queued before the definitive error also point at the missing root.
            await tx.externalAdminRelay.updateMany({
              where: { ...key, thread, attemptedAt: null, nextAttemptAt: { not: null } },
              data: { thread: null, questionTs: null },
            });
          }
          return pending;
        });
        if (reset) continue;
      }
      const retryAt = error instanceof ReplayRateLimited ? error.retryAt : Date.now() + RETRY_DELAY_MS;
      await didUpdate(prisma.externalAdminRelay.update({
        where: lease, data: { nextAttemptAt: new Date(retryAt) }, select: { uuid: true },
      }));
      log.warn({ relayUuid: job.uuid }, "Could not relay Chorus mention to Slack and will retry");
    }
  }
}
