import { ApiError } from "@/lib/api-handler";
import type { HiddenTaskLink } from "@/lib/task-links";
import type { BlockerInfo } from "@/services/task.service";

/** A task can't start while a dependency is unfinished. `blockers` shows only what the caller can access. */
export class UnresolvedDependenciesError extends ApiError {
  constructor(public readonly blockers: (BlockerInfo | HiddenTaskLink)[]) {
    super("DEPENDENCIES_NOT_RESOLVED", "Dependencies not resolved", 409, { blockers });
    this.name = "UnresolvedDependenciesError";
    // Keeps task titles out of the logs, which print an error's enumerable fields.
    for (const key of ["details", "blockers"]) Object.defineProperty(this, key, { enumerable: false });
  }
}
