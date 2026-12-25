import { ApiError } from "@/lib/api-handler";
import type { AcceptanceCriterionResponse } from "@/services/task.service";

/** A task can't become done while a required acceptance criterion has not passed. */
export class UnmetCriteriaError extends ApiError {
  constructor(message: string, public readonly unresolvedCriteria: AcceptanceCriterionResponse[]) {
    super("BAD_REQUEST", message, 400, { unresolvedCriteria });
    this.name = "UnmetCriteriaError";
    // Keeps criterion text and evidence out of the logs, which print an error's enumerable fields.
    for (const key of ["details", "unresolvedCriteria"]) Object.defineProperty(this, key, { enumerable: false });
  }
}
