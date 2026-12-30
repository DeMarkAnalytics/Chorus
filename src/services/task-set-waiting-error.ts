import { ApiError } from "@/lib/api-handler";
import type { TaskBlock } from "@/lib/task-block";
import type { HiddenTaskLink } from "@/lib/task-links";
import type { AwaitedPullRequest, SetRef } from "@/services/task-set.service";
import type { TaskBlocker } from "@/services/task.service";

export interface TaskSetRefusal {
  set: SetRef;
  /** The unfinished tasks of the earlier sets. */
  tasks: TaskBlocker[];
  /** The pull requests and branches of the earlier sets that aren't merged. */
  pullRequests: (Omit<AwaitedPullRequest, "projectUuid" | "setPosition"> | HiddenTaskLink)[];
  /** Other unfinished dependencies of the task. */
  blockers: TaskBlocker[];
  /** A manual block of the task. */
  block?: TaskBlock;
}

/** The task's set waits for the sets before it. `force` doesn't skip this: a person lets the set start instead. */
export class TaskSetWaitingError extends ApiError {
  constructor(public readonly refusal: TaskSetRefusal) {
    super("TASK_SET_WAITING", `Set ${refusal.set.position} has to wait until the tasks of the earlier sets are finished and their pull requests are merged`, 409, refusal);
    this.name = "TaskSetWaitingError";
    // Keep titles out of logs that print an error's enumerable fields.
    for (const key of ["details", "refusal"]) Object.defineProperty(this, key, { enumerable: false });
  }
}
