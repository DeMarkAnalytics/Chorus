// src/services/task-lock.ts
// The locks for a change that depends on who owns a task, or on its status.

import { lockResearchProject, type ResearchDb } from "@/services/research-eligibility.service";

/**
 * Takes the project lock, then the task row, in the order `updateTask` uses. Returns the project that is locked,
 * or null when the task does not exist. Read the task again afterwards: what the caller read before may be out of
 * date, and a task that has moved to another project is under a project lock this transaction does not hold.
 */
export async function lockProjectThenTask(tx: ResearchDb, companyUuid: string, taskUuid: string): Promise<string | null> {
  const anchor = await tx.task.findFirst({ where: { uuid: taskUuid, companyUuid }, select: { projectUuid: true } });
  if (!anchor) return null;
  await lockResearchProject(tx, companyUuid, anchor.projectUuid);
  await tx.$queryRaw`SELECT "uuid" FROM "Task" WHERE "uuid" = ${taskUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
  return anchor.projectUuid;
}
