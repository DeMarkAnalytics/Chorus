// The lock, the activity and the page updates that every change of a branch record shares.
import { ApiError } from "@/lib/api-handler";
import { eventBus } from "@/lib/event-bus";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { createActivityInTx } from "@/services/activity.service";
import { lockIdeasToFix } from "@/services/idea-feature-branch.service";
import { ProjectNotFoundError } from "@/services/project-access.service";
import { lockResearchProject } from "@/services/research-eligibility.service";
import type { AuthContext } from "@/types/auth";

export type Idea = { uuid: string; projectUuid: string };

export const conflict = (message: string, details?: { reason: string }) => new ApiError("CONFLICT", message, 409, details);
// Names neither the idea nor its new project: the caller may have no access to it.
export const changedMeanwhile = () => conflict("The idea or task changed at the same moment. Read it again, then try again.");

/** Lock order on every path: project, idea, task. Deleting a project starts with the same lock, so neither call can block the other halfway. */
export async function lockIdea(tx: ExtendedTransactionClient, companyUuid: string, idea: Idea) {
  await lockResearchProject(tx, companyUuid, idea.projectUuid);
  const locked = await lockIdeasToFix(tx, { companyUuid, projectUuid: idea.projectUuid }, [idea.uuid], idea.uuid);
  if (locked.length) return;
  throw await tx.idea.findFirst({ where: { uuid: idea.uuid, companyUuid }, select: { uuid: true } }) ? changedMeanwhile() : new ProjectNotFoundError("idea");
}

export const withTasks = { tasks: { select: { taskUuid: true, task: { select: { projectUuid: true } } } } } as const;
export type LinkedTasks = { tasks: { taskUuid: string; task: { projectUuid: string } }[] };

/** Updates the open pages of the idea and its tasks. Call the result after the commit. */
export function pageUpdate(companyUuid: string, idea: Idea, tasks: LinkedTasks["tasks"], taskUuid?: string): () => void {
  const scope = { companyUuid, projectUuid: idea.projectUuid };
  const taskUuids = new Set(tasks.filter(({ task }) => task.projectUuid === idea.projectUuid).map((link) => link.taskUuid));
  if (taskUuid) taskUuids.add(taskUuid);
  return () => {
    eventBus.emitChange({ ...scope, entityType: "idea", entityUuid: idea.uuid, action: "updated" });
    for (const entityUuid of taskUuids) eventBus.emitChange({ ...scope, entityType: "task", entityUuid, action: "updated" });
  };
}

/** What updateRecordPages needs of a record. */
export const inRepository = { repository: { select: { repo: true, hostId: true, idea: { select: { uuid: true, projectUuid: true } } } } } as const;

export const linkedTasks = async (branchUuid: string) =>
  (await prisma.ideaBranch.findUnique({ where: { uuid: branchUuid }, select: withTasks }))?.tasks ?? [];

export async function updateRecordPages(row: { uuid: string; companyUuid: string; repository: { idea: Idea } }) {
  pageUpdate(row.companyUuid, row.repository.idea, await linkedTasks(row.uuid))();
}

type RecordAction = "branch_recorded" | "branch_record_changed" | "branch_record_removed" | "repository_removed" | "pull_request_merged" | "pull_request_closed" | "final_review_recorded"
  | "task_set_allowed";

/** Writes the activity with the change. Call the result after the commit: it updates the open pages of the idea and its tasks. */
export async function noteChange(
  tx: ExtendedTransactionClient,
  auth: Pick<AuthContext, "companyUuid" | "actorUuid"> & { type: string },
  idea: Idea,
  action: RecordAction,
  value: Record<string, unknown>,
  tasks: LinkedTasks["tasks"] = [],
  taskUuid?: string,
): Promise<() => void> {
  const { publish } = await createActivityInTx(tx, {
    companyUuid: auth.companyUuid, projectUuid: idea.projectUuid, targetType: "idea", targetUuid: idea.uuid, actorType: auth.type, actorUuid: auth.actorUuid, action, value,
  });
  const publishPages = pageUpdate(auth.companyUuid, idea, tasks, taskUuid);
  return () => {
    publish();
    publishPages();
  };
}
