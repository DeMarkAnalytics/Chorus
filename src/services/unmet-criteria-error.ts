import { ApiError } from "@/lib/api-handler";
import type { AcceptanceCriterionResponse } from "@/services/task.service";

/** A task can't become done while a required acceptance criterion has not passed. */
export class UnmetCriteriaError extends ApiError {
  constructor(
    message = "Not all required acceptance criteria are passed",
    public readonly unresolvedCriteria: AcceptanceCriterionResponse[] = [],
  ) {
    super("BAD_REQUEST", message, 400, { unresolvedCriteria });
    this.name = "UnmetCriteriaError";
  }
}
