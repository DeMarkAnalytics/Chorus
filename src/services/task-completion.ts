import { CLEAR_TASK_BLOCK } from "./task-block-fields";

// Client components import this file, so keep it free of server-only modules.
export function taskReopenMessage(openItemsPreserved?: boolean): string {
  const message = "Task moved to To Do and needs a new owner.";
  return openItemsPreserved ? `${message} Open questions or approval requests were preserved and may need manual review.` : message;
}


export const FINISHED_TASK_STATUSES = ["done", "closed"];

// Task status transition rules (ARCHITECTURE.md §7.2)
export const TASK_STATUS_TRANSITIONS: Record<string, string[]> = {
  open: ["assigned", "closed"],
  assigned: ["open", "in_progress", "closed"],
  in_progress: ["to_verify", "closed"],
  to_verify: ["done", "in_progress", "closed"],
  done: ["closed"],
  closed: [],
};

/** A finished task can be reopened unless its status is terminal. */
export function canReopenTask(status: string): boolean {
  return FINISHED_TASK_STATUSES.includes(status) && (TASK_STATUS_TRANSITIONS[status]?.length ?? 0) > 0;
}

export function completionPatch(previous: string, next: string) {
  const wasFinished = FINISHED_TASK_STATUSES.includes(previous);
  const isFinished = FINISHED_TASK_STATUSES.includes(next);
  if (isFinished) return { ...CLEAR_TASK_BLOCK, ...(!wasFinished && { completedAt: new Date() }) };
  return wasFinished ? { completedAt: null } : {};
}
