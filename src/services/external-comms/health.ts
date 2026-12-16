import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { AgentAuthContext } from "@/types/auth";
import { canActorAccessProject } from "@/services/project-access.service";
import type { HealthNotice } from "./watchdog";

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

async function resolveHealthEntity(configured: string | undefined) {
  if (!configured) return;
  const [entityType, uuid, extra] = configured.split(":");
  if (!uuid || extra !== undefined) return;

  const query = { where: { uuid }, select: { uuid: true, companyUuid: true, projectUuid: true, title: true } } as const;
  switch (entityType) {
    case "task": {
      const entity = await prisma.task.findUnique(query);
      if (entity) return { ...entity, entityType };
      break;
    }
    case "idea": {
      const entity = await prisma.idea.findUnique(query);
      if (entity) return { ...entity, entityType };
      break;
    }
  }
}

async function resolveHealthRoutes() {
  const [configuredOps, defaultDm] = await Promise.all([
    resolveHealthEntity(process.env.EXTERNAL_COMMS_SLACK_OPS_ENTITY),
    resolveHealthEntity(process.env.EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY),
  ]);
  return {
    entity: configuredOps ?? defaultDm,
    fallback: configuredOps?.companyUuid === defaultDm?.companyUuid && configuredOps?.uuid !== defaultDm?.uuid
      ? defaultDm : undefined,
  };
}

export async function notifySlackHealth(notice: HealthNotice): Promise<void> {
  const { entity, fallback } = await resolveHealthRoutes();
  if (!entity) {
    log.warn({ notice }, "Set a valid Slack ops entity or default DM entity to receive health notifications");
    return;
  }
  const { companyUuid } = entity;
  const routes = fallback ? [entity, fallback] : [entity];
  const projects = await prisma.project.findMany({
    where: { uuid: { in: routes.map(route => route.projectUuid) }, companyUuid },
    select: { uuid: true, name: true },
  });

  const { createInAppNotificationInTx } = await import("@/services/notification.service");
  const deliveries = await prisma.$transaction(async tx => {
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

export async function getSlackHealth(auth: AgentAuthContext) {
  if (process.env.EXTERNAL_COMMS_SLACK_ENABLED !== "true") {
    return { error: "Slack external communications is disabled." };
  }
  const { entity } = await resolveHealthRoutes();
  if (!entity || entity.companyUuid !== auth.companyUuid ||
      !await canActorAccessProject(auth.companyUuid, { type: "agent", uuid: auth.actorUuid }, entity.projectUuid, "viewer")) {
    return { error: "Slack health is unavailable in this workspace or project." };
  }
  const health = await prisma.externalConnectionLock.findUnique({ where: { provider: "slack" } });
  const now = Date.now();
  const stale = health?.inboundUpdatedAt && now - +health.inboundUpdatedAt >= 3 * HEALTH_HEARTBEAT_MS;
  return {
    provider: "slack",
    inbound: {
      state: stale ? "unhealthy" : health?.inboundState ?? "starting",
      connected: !stale && (health?.inboundConnected ?? false),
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
