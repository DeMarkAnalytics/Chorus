import { ApiError } from "@/lib/api-handler";

/** A value changed after an edit form loaded it, so the form's save would overwrite the change. */
export class EditConflictError extends ApiError {
  constructor(entity: "Idea" | "Task") {
    super("CONFLICT", `${entity} changed after it was loaded. Reload it and make the change again.`, 409);
    this.name = "EditConflictError";
  }
}

/** The task left the status which the action read, as checked under the row lock. */
export class TaskStatusChangedError extends ApiError {
  constructor() {
    super("CONFLICT", "Task changed during update. Refresh and try again.", 409);
    this.name = "TaskStatusChangedError";
  }
}

/**
 * Refuses to replace a value that is no longer the value the form loaded. A caller that sends no loaded
 * value is not checked. No text is stored as null or as an empty string.
 */
export function assertLoaded(entity: "Idea" | "Task", sent: unknown, loaded: unknown, stored: string | null): void {
  if (sent !== undefined && loaded !== undefined && (stored ?? "") !== (loaded ?? "")) throw new EditConflictError(entity);
}
