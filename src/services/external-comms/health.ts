import logger from "@/lib/logger";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import type { AgentAuthContext } from "@/types/auth";
import { canActorAccessProject } from "@/services/project-access.service";
import type { HealthNotice } from "./watchdog";
import { commonSettings, providerCompanyUuid, providerModule } from "./registry";

const log = logger.child({ module: "external-comms.health" });
export const HEALTH_HEARTBEAT_MS = 10_000;

function healthMessage(notice: HealthNotice, provider: string): { action: string; message: string } {
  const { displayName, connectionName } = providerModule(provider);
  switch (notice) {
    case "unhealthy": return { action: "external_inbound_unhealthy", message: `${displayName} inbound is unhealthy.` };
    case "recovered": return { action: "external_inbound_recovered", message: `${displayName} inbound recovered.` };
    case "rebuild_failed": return {
      action: "external_inbound_rebuild_failed",
      message: `${connectionName} failed to rebuild three times. Retries are continuing.`,
    };
  }
}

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

async function resolveHealthRoutes(provider: string, db: ExtendedTransactionClient = prisma) {
  const { defaultDmEntity, opsEntity } = commonSettings(provider);
  const configuredCompany = providerCompanyUuid(provider);
  const defaultDm = await resolveHealthEntity(db, defaultDmEntity, configuredCompany);
  const companyUuid = configuredCompany ?? defaultDm?.companyUuid;
  if (!companyUuid) return {};

  const configuredOps = await resolveHealthEntity(db, opsEntity, companyUuid);
  return {
    entity: configuredOps ?? defaultDm,
    fallback: configuredOps && configuredOps.uuid !== defaultDm?.uuid ? defaultDm : undefined,
  };
}

async function storeHealthNotice(provider: string, tx: ExtendedTransactionClient, notice: HealthNotice) {
  const { displayName } = providerModule(provider);
  const { entity, fallback } = await resolveHealthRoutes(provider, tx);
  if (!entity) {
    log.warn({ provider, notice }, "Set a valid ops entity or default DM entity to receive health notifications");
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
      actorType: "system", actorUuid: `external-comms.${provider}`, actorName: displayName,
      ...healthMessage(notice, provider),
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
      entityType: "system", entityUuid: "", entityTitle: displayName,
    });
  }));
}

export async function flushHealthNotice(provider: string, current: () => boolean): Promise<void> {
  const deliveries = await prisma.$transaction(async tx => {
    if (!current()) return [];
    const [pending] = await tx.$queryRaw<{ notice: HealthNotice }[]>`
      SELECT "pendingHealthNotices"[1] AS notice
      FROM "ExternalConnectionLock"
      WHERE "provider" = ${provider} AND cardinality("pendingHealthNotices") > 0
      FOR UPDATE
    `;
    if (!pending || !current()) return [];
    const created = await storeHealthNotice(provider, tx, pending.notice);
    // Advance the queue with the notification rows so a takeover cannot lose or repeat a notice.
    await tx.$executeRaw`
      UPDATE "ExternalConnectionLock"
      SET "pendingHealthNotices" = "pendingHealthNotices"[2:]
      WHERE "provider" = ${provider}
    `;
    return created;
  });
  await Promise.allSettled(deliveries.map(delivery => delivery?.publish()));
}

export async function recordOutbound(provider: string, { at, ok }: { at: Date; ok: boolean }): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "ExternalConnectionLock" ("provider", "outboundOk", "lastOutboundAt")
    VALUES (${provider}, ${ok}, ${at})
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

export async function isProviderConnected(provider: string): Promise<boolean> {
  return isInboundConnected(await prisma.externalConnectionLock.findUnique({ where: { provider } }));
}

export async function getProviderHealth(provider: string, auth: AgentAuthContext) {
  const { displayName } = providerModule(provider);
  if (!commonSettings(provider).enabled) {
    return { error: `${displayName} external communications is disabled.` };
  }
  const { entity } = await resolveHealthRoutes(provider);
  if (!entity || entity.companyUuid !== auth.companyUuid ||
      !await canActorAccessProject(auth.companyUuid, { type: "agent", uuid: auth.actorUuid }, entity.projectUuid, "viewer")) {
    return { error: `${displayName} health is unavailable in this workspace or project.` };
  }
  const health = await prisma.externalConnectionLock.findUnique({ where: { provider } });
  const now = Date.now();
  const stale = isInboundStale(health, now);
  return {
    provider,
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
