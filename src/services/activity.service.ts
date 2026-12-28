// src/services/activity.service.ts
// Activity Service Layer (ARCHITECTURE.md §3.1 Service Layer)
// UUID-Based Architecture: All operations use UUIDs

import type { ActivityAction } from "@/lib/activity-text";
import { insertActivity, type ActivityInsertArgs } from "@/lib/activity-write";
import { prisma } from "@/lib/prisma";
import { eventBus } from "@/lib/event-bus";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import { lockResearchProject } from "@/services/research-eligibility.service";
import { activitiesForViewer } from "@/services/assignee-access.service";
import type { AuthContext } from "@/types/auth";
import { QUESTION_ANSWER_RECORDED } from "@/types/question-round";

export type TargetType = "idea" | "task" | "proposal" | "document" | "project";

export interface ActivityListParams {
  companyUuid: string;
  projectUuid: string;
  skip: number;
  take: number;
  targetType?: TargetType;
  targetUuid?: string;
  viewer: AuthContext;
}

export interface ActivityCreateParams {
  uuid?: string;
  companyUuid: string;
  projectUuid: string;
  targetType: TargetType;
  targetUuid: string;
  actorType: string;
  actorUuid: string;
  action: ActivityAction;
  /** Keys that hold an instance, host or folder must match `RUN_TARGET_KEY` in assignee-access.service. */
  value?: unknown;
  /** Revision observed by a transition that reports its activity after the write. */
  visibleDescriptionRevision?: number;
  sessionUuid?: string;
  sessionName?: string;
  createdAt?: Date;
}

// Activity response format with actor names
export interface ActivityResponse {
  uuid: string;
  targetType: string;
  targetUuid: string;
  action: string;
  actorType: string;
  actorName: string;
  actorUuid: string;
  actorAvatarSeed?: string | null;
  value: unknown;
  sessionUuid?: string | null;
  sessionName?: string | null;
  createdAt: string;
}

// List activities query
export async function listActivities({
  companyUuid,
  projectUuid,
  skip,
  take,
  targetType,
  targetUuid,
  viewer,
}: ActivityListParams) {
  const where = {
    projectUuid,
    companyUuid,
    action: { not: QUESTION_ANSWER_RECORDED },
    ...(targetType && { targetType }),
    ...(targetUuid && { targetUuid }),
  };

  const [activities, total] = await Promise.all([
    prisma.activity.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
      select: {
        uuid: true,
        targetType: true,
        targetUuid: true,
        actorType: true,
        actorUuid: true,
        action: true,
        value: true,
        sessionUuid: true,
        sessionName: true,
        createdAt: true,
      },
    }),
    prisma.activity.count({ where }),
  ]);

  return { activities: await activitiesForViewer(viewer, [projectUuid], activities), total };
}

// List activities query (with actor name resolution)
export async function listActivitiesWithActorNames(
  params: ActivityListParams
): Promise<{ activities: ActivityResponse[]; total: number }> {
  const { activities: rawActivities, total } = await listActivities(params);
  const identities = await batchResolveActorIdentities(params.companyUuid, rawActivities.map(activity => ({ type: activity.actorType, uuid: activity.actorUuid })));

  // Batch resolve actor names
  const activities: ActivityResponse[] = await Promise.all(
    rawActivities.map(async (activity) => {
      const actor = identities.get(`${activity.actorType}:${activity.actorUuid}`);
      return {
        uuid: activity.uuid,
        targetType: activity.targetType,
        targetUuid: activity.targetUuid,
        action: activity.action,
        actorType: activity.actorType,
        actorName: activity.actorType === "system" ? "System" : actor?.name || "Unknown",
        actorUuid: activity.actorUuid,
        ...(activity.actorType === "user" ? { actorAvatarSeed: actor?.avatarSeed ?? null } : {}),
        value: activity.value,
        sessionUuid: activity.sessionUuid,
        sessionName: activity.sessionName,
        createdAt: activity.createdAt.toISOString(),
      };
    })
  );

  return { activities, total };
}

/** Who verified a task. `ownerName` is set when an agent did, for its owner at that time. */
export interface TaskVerifier {
  name: string;
  ownerName: string | null;
}

/** Null when no verification was recorded, or when the verifier no longer exists. */
export async function getTaskVerifier(companyUuid: string, taskUuid: string): Promise<TaskVerifier | null> {
  // A person's verification is recorded only as the change to done. An agent's `verified` activity follows that change.
  const activity = await prisma.activity.findFirst({
    where: {
      companyUuid, targetType: "task", targetUuid: taskUuid,
      OR: [{ action: "verified" }, { action: "execution_started", value: { path: ["to"], equals: "done" } }],
    },
    orderBy: { id: "desc" },
    select: { actorType: true, actorUuid: true, value: true },
  });
  if (!activity) return null;
  const { actorType: type, actorUuid: uuid } = activity;
  const ownerUuid = ((activity.value ?? {}) as { onBehalfOf?: { uuid: string } }).onBehalfOf?.uuid;
  const identities = await batchResolveActorIdentities(companyUuid, [{ type, uuid }, ...(ownerUuid ? [{ type: "user", uuid: ownerUuid }] : [])]);
  const name = identities.get(`${type}:${uuid}`)?.name;
  return name ? { name, ownerName: identities.get(`user:${ownerUuid}`)?.name ?? null } : null;
}

type ActivityDb = Omit<typeof prisma, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;

function buildActivityWrite({
  uuid,
  companyUuid,
  projectUuid,
  targetType,
  targetUuid,
  actorType,
  actorUuid,
  action,
  value,
  visibleDescriptionRevision,
  sessionUuid,
  sessionName,
  createdAt,
}: ActivityCreateParams): ActivityInsertArgs {
  return {
    data: {
      ...(uuid && { uuid }),
      companyUuid,
      projectUuid,
      targetType,
      targetUuid,
      actorType,
      actorUuid,
      action,
      value: value || undefined,
      ...(visibleDescriptionRevision !== undefined && { visibleDescriptionRevision }),
      sessionUuid: sessionUuid || undefined,
      sessionName: sessionName || undefined,
      ...(createdAt && { createdAt }),
    },
  };
}

function publishActivity(params: ActivityCreateParams, uuid: string, durableAssignment = false) {
  eventBus.emit("activity", {
    companyUuid: params.companyUuid,
    projectUuid: params.projectUuid,
    targetType: params.targetType,
    targetUuid: params.targetUuid,
    actorType: params.actorType,
    actorUuid: params.actorUuid,
    action: params.action,
    value: params.value,
    sessionUuid: params.sessionUuid,
    sessionName: params.sessionName,
    uuid,
    ...(durableAssignment ? { durableAssignment } : {}),
  });
}

// Create Activity
export async function createActivity(params: ActivityCreateParams) {
  const write = buildActivityWrite(params);
  // Publish after commit: downstream notification listeners use global Prisma.
  const activity = params.action === "start_development"
    ? await prisma.$transaction(async (tx) => {
        await lockResearchProject(tx, params.companyUuid, params.projectUuid);
        return insertActivity(tx, write);
      })
    : await insertActivity(prisma, write);

  publishActivity(params, activity.uuid);

  return activity;
}

// Create an Activity inside the caller's transaction, so the audited change and
// its audit row commit (or roll back) together. Call publish() AFTER the
// transaction commits — listeners read through the global client.
export async function createActivityInTx(tx: ActivityDb, params: ActivityCreateParams) {
  const activity = await insertActivity(tx, buildActivityWrite(params));
  return { activity, publish: () => publishActivity(params, activity.uuid) };
}

type AssignmentSnapshot = {
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  assigneeType: string | null;
  assigneeUuid: string | null;
};

export async function createTaskAssignmentActivityInTx(
  tx: ActivityDb,
  task: AssignmentSnapshot,
  actor: Pick<ActivityCreateParams, "actorType" | "actorUuid" | "value">,
) {
  const { uuid, companyUuid, projectUuid, assigneeType, assigneeUuid } = task;
  if (!assigneeType || !assigneeUuid) {
    throw new Error("Task assignment is missing its assignee");
  }
  const params: ActivityCreateParams = {
    ...actor, companyUuid, projectUuid, targetType: "task", targetUuid: uuid, action: "assigned",
  };
  const activity = await insertActivity(tx, {
    data: {
      ...buildActivityWrite(params).data,
      assignmentDeliveries: { create: { assigneeType, assigneeUuid } },
    },
  });
  await tx.task.update({ where: { uuid }, data: { assignmentActivityUuid: activity.uuid } });
  return { activity, publish: () => publishActivity(params, activity.uuid, true) };
}
