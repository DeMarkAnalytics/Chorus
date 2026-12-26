import type { ProjectAgentCwdDraftInput } from "@/services/project-agent-cwd.service";
import type { AnswerInput } from "@/types/elaboration";

// Server actions receive untyped client values; a non-string id would reach Prisma as a filter object.
export const MAX_ANSWERS = 200;
export const MAX_CUSTOM_TEXT = 10_000;
const MAX_OPTION_ID = 200;

export const INVALID_ARGS = { success: false, error: "Invalid arguments" } as const;

export function areIds(...values: unknown[]): boolean {
  return values.every((v) => typeof v === "string" && v.length > 0);
}

export function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => areIds(id));
}

/** Like areIds, but an omitted, null or empty ID is fine: callers read those as "none". */
export function areOptionalIds(...values: unknown[]): boolean {
  return values.every((v) => v === undefined || v === null || typeof v === "string");
}

/** An object with named fields. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An object with named fields, or nothing. */
export function isOptionalRecord(value: unknown): boolean {
  return value === undefined || value === null || isRecord(value);
}

/** The two IDs of a validated project directory choice. */
export function isDirectoryDraft(draft: unknown): draft is ProjectAgentCwdDraftInput {
  const { agentUuid, validationRequestUuid } = (draft ?? {}) as Record<string, unknown>;
  return areIds(agentUuid, validationRequestUuid);
}

export function isBoundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

export function areValidAnswers(answers: unknown): answers is AnswerInput[] {
  const nullable = (v: unknown, max: number) => v === null || isBoundedString(v, max);
  return (
    Array.isArray(answers) &&
    answers.length > 0 &&
    answers.length <= MAX_ANSWERS &&
    answers.every(
      (a) => !!a && areIds(a.questionId) && nullable(a.selectedOptionId, MAX_OPTION_ID) && nullable(a.customText, MAX_CUSTOM_TEXT)
    )
  );
}
