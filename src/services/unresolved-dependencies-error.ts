import { ApiError } from "@/lib/api-handler";
import type { TaskBlock } from "@/lib/task-block";
import type { TaskBlocker } from "@/services/task.service";

/** A manual block, unfinished dependencies, or both prevented a start. */
export class TaskStartBlockedError extends ApiError {
  constructor(public readonly blockers: TaskBlocker[], public readonly block: TaskBlock | null = null) {
    super(block ? "TASK_START_BLOCKED" : "DEPENDENCIES_NOT_RESOLVED",
      block ? "This task is blocked" : "Dependencies not resolved", 409, { blockers, ...(block && { block }) });
    this.name = "TaskStartBlockedError";
    // Keep task details out of logs that print an error's enumerable fields.
    for (const key of ["details", "blockers", "block"]) Object.defineProperty(this, key, { enumerable: false });
  }
}

export { TaskStartBlockedError as UnresolvedDependenciesError };
