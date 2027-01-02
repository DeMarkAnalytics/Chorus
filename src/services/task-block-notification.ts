import type { Task } from "@/generated/prisma/client";
import { oneLine } from "@/lib/one-line";
import logger from "@/lib/logger";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { formatSessionAnchor } from "@/lib/session-anchor";
import { SYSTEM_ACTOR } from "@/lib/system-actor";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import { createNotificationInCommit, type CommitNotification, type NotificationCreateParams } from "./notification.service";

type Actor = { type: string; uuid: string };

export async function taskBlockNotification(
  task: Pick<Task, "uuid" | "title" | "companyUuid" | "projectUuid">,
  recipient: Actor,
  actor: Actor,
  { action, message, details, ownerWake }: {
    action?: NotificationCreateParams["action"];
    message: (actorName: string) => string;
    details?: NotificationCreateParams["details"];
    ownerWake?: boolean;
  },
): Promise<NotificationCreateParams> {
  const { companyUuid, projectUuid } = task;
  const [project, names] = await Promise.all([
    prisma.project.findFirst({ where: { uuid: projectUuid, companyUuid }, select: { name: true } }),
    actor.type === SYSTEM_ACTOR.type ? null : batchResolveActorIdentities(companyUuid, [actor]),
  ]);
  const actorName = names ? oneLine(names.get(`${actor.type}:${actor.uuid}`)?.name ?? "Someone") : SYSTEM_ACTOR.name;
  return {
    companyUuid, projectUuid, projectName: project?.name ?? "",
    entityType: "task", entityUuid: task.uuid, entityTitle: oneLine(task.title),
    recipientType: recipient.type, recipientUuid: recipient.uuid,
    actorType: actor.type, actorUuid: actor.uuid, actorName,
    action: action ?? "mentioned", message: message(actorName), details,
    resumeOwnSession: recipient.type === "agent",
    ...(ownerWake && {
      useAssignmentPinOrder: true,
      sessionAnchorHint: formatSessionAnchor("task", "task", task.uuid),
    }),
  };
}

/** Resolve the wake target before taking task locks, and persist the wake with the task change. */
export async function commitTaskBlockNotification<T>(
  taskUuid: string,
  notification: NotificationCreateParams | null,
  change: (tx: ExtendedTransactionClient, markForDelivery: () => void) => Promise<T>,
): Promise<T> {
  if (!notification) return prisma.$transaction(tx => change(tx, () => {}));

  let committed: { value: T } | undefined;
  const commit: CommitNotification = async (write) => {
    const { value, stored } = await prisma.$transaction(async (tx) => {
      let deliver = false;
      const value = await change(tx, () => { deliver = true; });
      return { value, stored: deliver ? await write(tx) : null };
    });
    committed = { value };
    return stored;
  };
  try {
    await createNotificationInCommit(notification, commit);
  } catch (error) {
    if (!committed) throw error;
    logger.error({ err: error, taskUuid }, "Task change saved, but live notification delivery failed");
  }
  if (!committed) throw new Error("The task change was not committed");
  return committed.value;
}
