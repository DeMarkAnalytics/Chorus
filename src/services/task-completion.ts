export const FINISHED_TASK_STATUSES = ["done", "closed"];

export function completionPatch(previous: string, next: string): { completedAt?: Date | null } {
  const wasFinished = FINISHED_TASK_STATUSES.includes(previous);
  const isFinished = FINISHED_TASK_STATUSES.includes(next);
  if (wasFinished === isFinished) return {};
  return { completedAt: isFinished ? new Date() : null };
}
