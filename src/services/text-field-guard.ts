import { ApiError } from "@/lib/api-handler";

/** Refuses a value sent for a text field that is not text. Leaving the field out is fine; null only where the caller allows it. */
export function assertText(label: string, value: unknown, { nullable = false } = {}): void {
  if (value === undefined || typeof value === "string" || (nullable && value === null)) return;
  throw new ApiError("VALIDATION_ERROR", `${label} must be a string`, 422);
}
