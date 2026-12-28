import type { ExternalAdminRelay } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { didUpdate } from "@/lib/conditional-update";
import { prisma } from "@/lib/prisma";
import { canActorAccessProject, resolveEntityProjectUuid } from "@/services/project-access.service";
import { FINISHED_TASK_STATUSES } from "@/services/task-completion";
import { activeThread } from "./admin-thread";
import { agentIconUrl } from "./agent-icon";
import { writeExternalAudit } from "./audit";
import { activeAdmins, defaultAdmin, linkedUser, workspaceProviders } from "./delivery";
import { InboundQueue } from "./inbound";
import { messageConversations, recordLaterParts, threadMessage } from "./message-parts";
import { externalEntityTypes, type ExternalAudit } from "./outbound";
import { ExternalThreadUnavailable, ReplayRateLimited, findSent, wasRejected, type ExternalChannelProvider, type SentMessage } from "./provider";
import { providerModule } from "./registry";
import { relayMessage } from "./relay-message";
import { configuredCompany } from "./routing";
import { findTarget, type Target } from "./targets";

const log = logger.child({ module: "external-admin-relay" });
const LEASE_MS = 120_000;
const SEND_BUDGET_MS = 15_000;
const RETRY_DELAY_MS = 15_000;

type RelayLease = { uuid: string; nextAttemptAt: Date };

async function authorizedComment(job: ExternalAdminRelay) {
  const { companyUuid, commentUuid, userUuid, externalUser, provider, agentUuid, entityType, entityUuid } = job;
  if (job.legacyAlias) {
    const providers = await workspaceProviders(prisma, companyUuid);
    // A provider switched off during this run says nothing about who the admin is.
    if (providers.includes(provider) && await defaultAdmin(prisma, companyUuid, providers) !== userUuid) return;
  }
  const [linked, [admin], comment] = await Promise.all([
    linkedUser(prisma, provider, companyUuid, userUuid),
    activeAdmins(prisma, companyUuid, [userUuid]),
    prisma.comment.findFirst({
      where: {
        uuid: commentUuid, companyUuid, authorType: "agent",
        authorUuid: agentUuid, targetType: entityType, targetUuid: entityUuid,
      },
      select: { content: true },
    }),
  ]);
  if (linked !== externalUser || !admin || !comment) return;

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

/** The reminder for a person, in the first message from any agent about an unfinished deploy in this conversation. */
async function deployNote({ provider, channel, companyUuid, entityType, entityUuid }: ReturnType<typeof threadKey>,
  thread: string | undefined, target: Target | null) {
  if (!target?.isDeploy || FINISHED_TASK_STATUSES.includes(target.status ?? "")) return;
  if (thread) {
    // The admin may have started the thread, so its existence does not mean that an agent wrote in it.
    const where = { provider, channel, thread };
    const [root, parts] = await Promise.all([threadMessage(prisma, where), messageConversations(prisma, where)]);
    const earlier = await prisma.externalPost.findFirst({
      where: {
        provider, channel, companyUuid, entityType, entityUuid,
        OR: [{ ts: root }, { thread: { in: [root, ...parts.map(part => part.thread)] } }],
      },
      select: { ts: true },
    });
    if (earlier) return;
  }
  return "Note: to approve a deploy, answer in Chorus. A " + providerModule(provider).displayName + " reply doesn't count.";
}

async function finishRelay(
  lease: RelayLease,
  key: ReturnType<typeof threadKey>,
  thread: string | undefined,
  { sent, sentAt: lastSentAt }: { sent: SentMessage; sentAt: Date },
  questionTs: string | null,
  externalUser: string,
) {
  await prisma.$transaction(async tx => {
    const completed = await didUpdate(tx.externalAdminRelay.update({
      where: lease, data: { nextAttemptAt: null }, select: { uuid: true },
    }));
    if (!completed) return;

    await tx.externalPost.createMany({ data: { ...key, ts: sent.ts, thread }, skipDuplicates: true });
    const root = thread ?? sent.ts;
    const where = { provider_channel_companyUuid_agentUuid_entityType_entityUuid: key };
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
    await recordLaterParts(tx, key.provider, sent);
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
  const { directMessageThreads, sendReceipts } = provider.capabilities;
  if (job.attemptedAt && !sendReceipts) {
    // The earlier send may have arrived, and nothing can tell.
    await prisma.externalAdminRelay.updateMany({ where: lease, data: { nextAttemptAt: null } });
    log.warn({ provider: provider.id, relayUuid: job.uuid }, "A Chorus mention may not have arrived and is not sent again");
    return;
  }
  const { agent, agentUuid, entityType, entityUuid, content } = comment;
  const auditedType = externalEntityTypes.find(type => type === entityType);
  const audit: ExternalAudit = {
    provider: provider.id,
    entity: auditedType ? { type: auditedType, uuid: entityUuid } : null,
    channel: null, ts: null, permalink: null,
  };

  let ok = false;
  try {
    const channel = job.channel ?? await provider.openDirectMessage(job.externalUser);
    audit.channel = channel;
    const key = threadKey(job, channel, comment);
    const { thread, questionTs } = !directMessageThreads ? { thread: undefined, questionTs: null }
      : job.attemptedAt || job.thread ? { thread: job.thread ?? undefined, questionTs: job.questionTs }
      : await threadFor(key);
    let sent: SentMessage | undefined;
    if (job.attemptedAt) {
      // A transport failure can follow a successful send. Look up our own receipt before retrying.
      sent = await findSent(provider, { channel, thread, since: job.attemptedAt, sendId: job.uuid });
    }

    if (!sent) {
      const target = await findTarget(prisma, entityType, entityUuid, job.companyUuid);
      const text = relayMessage(provider, {
        agentName: agent.name, target, content, inThread: thread !== undefined, note: await deployNote(key, thread, target),
      });
      if (!current() || Date.now() + SEND_BUDGET_MS >= +lease.nextAttemptAt) return;
      if (!job.attemptedAt) {
        const prepared = await didUpdate(prisma.externalAdminRelay.update({
          where: lease, data: { channel, thread: thread ?? null, questionTs, attemptedAt: new Date(Date.now()) },
          select: { uuid: true },
        }));
        if (!prepared) return;
        if (!current()) {
          // Nothing was sent, so the next owner starts from the job as it was.
          await didUpdate(prisma.externalAdminRelay.update({
            where: lease, data: { channel: job.channel, thread: job.thread, questionTs: job.questionTs, attemptedAt: null },
            select: { uuid: true },
          }));
          return;
        }
      }
      sent = await provider.send({
        destination: { channel, thread },
        displayName: agent.name,
        iconUrl: agentIconUrl(agent.name),
        text,
        sendId: job.uuid,
        route: { agentUuid, entityType, entityUuid },
      }).catch(async error => {
        // Only a rejected send rules out a receipt. A failed lookup must keep
        // waiting for recovery, and a deleted root uses the separate reset below.
        if (!(error instanceof ExternalThreadUnavailable) && wasRejected(provider, error)) {
          await didUpdate(prisma.externalAdminRelay.update({ where: lease, data: { attemptedAt: null }, select: { uuid: true } }));
        }
        throw error;
      });
    }
    if (sent.channel !== channel) throw new Error("External provider returned a receipt for a different direct message channel");
    audit.ts = sent.ts;
    await finishRelay(lease, key, thread, { sent, sentAt: provider.messageTime(sent.ts) }, questionTs, job.externalUser);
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
            // The platform confirmed the entire root is gone. Keep the latest question ID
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
      log.warn({ provider: job.provider, relayUuid: job.uuid }, "Could not relay a Chorus mention and will try again");
    }
  }
}
