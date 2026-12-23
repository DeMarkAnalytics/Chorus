import { ApiError } from "@/lib/api-handler";

/** A value changed after an edit form loaded it, so the form's save would overwrite the change. */
export class EditConflictError extends ApiError {
  constructor(entity: "Idea" | "Task") {
    super("CONFLICT", `${entity} changed after it was loaded. Reload it and make the change again.`, 409);
    this.name = "EditConflictError";
  }
}

/** The stored text is the text a form loaded. No text is stored as null or as an empty string. */
export function isLoadedText(stored: string | null, loaded: unknown): boolean {
  return (stored ?? "") === (loaded ?? "");
}
