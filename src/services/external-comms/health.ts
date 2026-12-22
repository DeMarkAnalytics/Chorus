import logger from "@/lib/logger";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import type { AgentAuthContext } from "@/types/auth";
import { canActorAccessProject } from "@/services/project-access.service";
import type { HealthNotice } from "./watchdog";
import { slackCompanyUuid, slackSettings } from "./slack-settings";

const log = logger.child({ module: "external-comms.health" });
export const HEALTH_HEARTBEAT_MS = 10_000;

const messages: Record<HealthNotice, { action: string; message: string }> = {
  unhealthy: { action: "external_inbound_unhealthy", message: "Slack inbound is unhealthy." },
  recovered: { action: "external_inbound_recovered", message: "Slack inbound recovered." },
  rebuild_failed: {
    action: "external_inbound_rebuild_failed",
    message: "Slack Socket Mode failed to rebuild three times. Retries are continuing.",
  },
};

async function resolveHealthEntity(db: ExtendedTransactionClient, configured: string | undefined, companyUuid?: string) {
  if (!configured) return;
  const [entityType, uuid, extra] = configured.split(":");
  if (!uuid || extra !== undefined) return;

  const query = { where: { uuid, companyUuid }, select: { uuid: true, companyUuid: true, projectUuid: true, title: true } } as const;
  switch (entityType) {
    case "task": {
      const entity = await db.task.findUnique(query);
      if (entity) return { ...entity, entityType };
      break;
    }
    case "idea": {
      const entity = await db.idea.findUnique(query);
      if (entity) return { ...entity, entityType };
      break;
    }
  }
}

async function resolveHealthRoutes(db: ExtendedTransactionClient = prisma) {
  const { defaultDmEntity, opsEntity } = slackSettings();
  const configuredCompany = slackCompanyUuid();
  const defaultDm = await resolveHealthEntity(db, defaultDmEntity, configuredCompany);
  const companyUuid = configuredCompany ?? defaultDm?.companyUuid;
  if (!companyUuid) return {};

  const configuredOps = await resolveHealthEntity(db, opsEntity, companyUuid);
  return {
    entity: configuredOps ?? defaultDm,
    fallback: configuredOps && configuredOps.uuid !== defaultDm?.uuid ? defaultDm : undefined,
  };
}

async function storeSlackHealthNotice(tx: ExtendedTransactionClient, notice: HealthNotice) {
  const { entity, fallback } = await resolveHealthRoutes(tx);
  if (!entity) {
    log.warn({ notice }, "Set a valid Slack ops entity or default DM entity to receive health notifications");
    return [];
  }
  const { companyUuid } = entity;
  const routes = fallback ? [entity, fallback] : [entity];
  const projects = await tx.project.findMany({
    where: { uuid: { in: routes.map(route => route.projectUuid) }, companyUuid },
    select: { uuid: true, name: true },
  });
  const { createInAppNotificationInTx } = await import("@/services/notification.service");
  const admins = await tx.user.findMany({
    where: { companyUuid, workspaceAdmin: true, status: "active", deletedAt: null },
    select: { uuid: true },
  });
  return Promise.all(admins.map(async ({ uuid }) => {
    const noticeParams = {
      companyUuid,
      recipientType: "user", recipientUuid: uuid,
      actorType: "system", actorUuid: "external-comms.slack", actorName: "Slack",
      ...messages[notice],
    };
    for (const route of routes) {
      const project = projects.find(item => item.uuid === route.projectUuid);
      if (!project) continue;
      const delivery = await createInAppNotificationInTx(tx, {
        ...noticeParams,
        projectUuid: project.uuid, projectName: project.name,
        entityType: route.entityType, entityUuid: route.uuid, entityTitle: route.title,
      });
      if (delivery) return delivery;
    }

    // The integration is workspace-wide. Keep a generic alert visible even if
    // this admin cannot view either project's notification destination.
    return createInAppNotificationInTx(tx, {
      ...noticeParams,
      projectUuid: "", projectName: "",
      entityType: "system", entityUuid: "", entityTitle: "Slack",
    });
  }));
}

export async function flushSlackHealthNotice(current: () => boolean): Promise<void> {
  const deliveries = await prisma.$transaction(async tx => {
    if (!current()) return [];
    const [pending] = await tx.$queryRaw<{ notice: HealthNotice }[]>`
      SELECT "pendingHealthNotices"[1] AS notice
      FROM "ExternalConnectionLock"
      WHERE "provider" = 'slack' AND cardinality("pendingHealthNotices") > 0
      FOR UPDATE
    `;
    if (!pending || !current()) return [];
    const created = await storeSlackHealthNotice(tx, pending.notice);
    // Advance the queue with the notification rows so a takeover cannot lose or repeat a notice.
    await tx.$executeRaw`
      UPDATE "ExternalConnectionLock"
      SET "pendingHealthNotices" = "pendingHealthNotices"[2:]
      WHERE "provider" = 'slack'
    `;
    return created;
  });
  await Promise.allSettled(deliveries.map(delivery => delivery?.publish()));
}

export async function recordSlackOutbound({ at, ok }: { at: Date; ok: boolean }): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "ExternalConnectionLock" ("provider", "outboundOk", "lastOutboundAt")
    VALUES ('slack', ${ok}, ${at})
    ON CONFLICT ("provider") DO UPDATE SET "outboundOk" = EXCLUDED."outboundOk",
      "lastOutboundAt" = EXCLUDED."lastOutboundAt"
    WHERE "ExternalConnectionLock"."lastOutboundAt" IS NULL
       OR "ExternalConnectionLock"."lastOutboundAt" <= EXCLUDED."lastOutboundAt"
  `;
}

type InboundRow = { inboundUpdatedAt: Date | null; inboundConnected: boolean } | null;

function isInboundStale(health: InboundRow, now = Date.now()): boolean {
  return !!health?.inboundUpdatedAt && now - +health.inboundUpdatedAt >= 3 * HEALTH_HEARTBEAT_MS;
}

function isInboundConnected(health: InboundRow, now?: number): boolean {
  return !isInboundStale(health, now) && (health?.inboundConnected ?? false);
}

export async function isSlackConnected(): Promise<boolean> {
  return isInboundConnected(await prisma.externalConnectionLock.findUnique({ where: { provider: "slack" } }));
}

export async function getSlackHealth(auth: AgentAuthContext) {
  if (!slackSettings().enabled) {
    return { error: "Slack external communications is disabled." };
  }
  const { entity } = await resolveHealthRoutes();
  if (!entity || entity.companyUuid !== auth.companyUuid ||
      !await canActorAccessProject(auth.companyUuid, { type: "agent", uuid: auth.actorUuid }, entity.projectUuid, "viewer")) {
    return { error: "Slack health is unavailable in this workspace or project." };
  }
  const health = await prisma.externalConnectionLock.findUnique({ where: { provider: "slack" } });
  const now = Date.now();
  const stale = isInboundStale(health, now);
  return {
    provider: "slack",
    inbound: {
      state: stale ? "unhealthy" : health?.inboundState ?? "starting",
      connected: isInboundConnected(health, now),
      lastEventAgeMs: health?.lastInboundAt ? Math.max(0, now - +health.lastInboundAt) : null,
      errorCount: health?.socketErrorCount ?? 0,
      lastRebuildAt: health?.lastRebuildAt ?? null,
    },
    outbound: {
      state: health?.outboundOk == null ? "unknown" : health.outboundOk ? "healthy" : "unhealthy",
      lastResultAt: health?.lastOutboundAt ?? null,
    },
  };
}
