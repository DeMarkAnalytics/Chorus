/**
 * Shared acceptance-criteria validation — the single source of truth for the
 * "every task / task draft must have at least one non-empty acceptance criterion"
 * invariant.
 *
 * Used by both the proposal service (task drafts stored as JSON) and the MCP
 * tool handlers in `src/mcp/tools/public.ts` (real-task AcceptanceCriterion rows).
 * Keeping the rule here avoids drift between the two enforcement layers.
 */

/** Input shape accepted by the create/edit tools before normalization. */
export interface AcceptanceCriteriaItemInput {
  description: string;
  required?: boolean;
}

/** Normalized acceptance-criterion item ready for persistence. */
export interface NormalizedAcceptanceCriteriaItem {
  description: string;
  required: boolean;
}

/**
 * Standard error message thrown / returned when acceptance criteria are missing
 * or contain no non-blank description.
 */
export const ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE =
  "At least one acceptance criterion with a non-empty description is required.";

/**
 * Most criteria `createTaskBatch` gives one task, and most that one call may mark or replace;
 * it bounds how long the call holds its locks.
 */
export const MAX_CRITERIA_PER_WRITE = 200;

/** Most tasks one create call may hold. A create call saves its tasks and criteria in one transaction. */
export const MAX_TASKS_PER_CREATE = 50;

/** Most criteria one create call may hold, over all its tasks. */
export const MAX_CRITERIA_PER_CREATE = 500;

/** Longest description `createTaskBatch` or a replacement may give a criterion. A replacement may send back a longer one the task already stores. */
export const MAX_CRITERION_DESCRIPTION_LENGTH = 10_000;

/** Longest evidence one criterion may be given in a self-check or a mark. Evidence stored before the limit is left as it is. */
export const MAX_CRITERION_EVIDENCE_LENGTH = 10_000;

/** A draft's stored criteria, which are unchecked JSON: one without text becomes blank, and any required but a boolean means true. */
export function storedDraftCriteria(items: AcceptanceCriteriaItemInput[] | undefined | null): NormalizedAcceptanceCriteriaItem[] {
  return (Array.isArray(items) ? items : []).map((item) => ({
    description: typeof item?.description === "string" ? item.description : "",
    required: typeof item?.required === "boolean" ? item.required : true,
  }));
}

/** What a refused write is told when its criteria fail `areAcceptanceCriteriaItems`. */
export const ACCEPTANCE_CRITERIA_SHAPE_MESSAGE =
  "acceptanceCriteriaItems must be an array of objects with a text description and an optional boolean required";

/** Whether `normalizeAcceptanceCriteria` can read the value: no criteria, or a list of objects with a text description and, if given, a boolean required. */
export function areAcceptanceCriteriaItems(items: unknown): items is AcceptanceCriteriaItemInput[] | undefined | null {
  if (items === undefined || items === null) return true;
  return Array.isArray(items) && items.every((item) =>
    typeof item === "object" && item !== null && typeof item.description === "string" &&
    (item.required === undefined || item.required === null || typeof item.required === "boolean"));
}

/**
 * Drop items whose description is blank after trimming, trim the surviving
 * descriptions, and default `required` to `true`. Order is preserved.
 */
export function normalizeAcceptanceCriteria(
  items: AcceptanceCriteriaItemInput[] | undefined | null,
): NormalizedAcceptanceCriteriaItem[] {
  if (!items) return [];
  return items
    .filter((item) => item.description.trim().length > 0)
    .map((item) => ({
      description: item.description.trim(),
      required: item.required ?? true,
    }));
}

/**
 * True iff at least one item has a non-blank description (after trimming).
 * `undefined`, `null`, an empty array, and an all-blank array all return false.
 */
export function hasNonEmptyAcceptanceCriteria(
  items: AcceptanceCriteriaItemInput[] | undefined | null,
): boolean {
  return normalizeAcceptanceCriteria(items).length > 0;
}
