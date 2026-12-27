// src/types/question-round.ts
// Generic question rounds on Ideas, Proposals, Tasks and Documents.

import type { ElaborationQuestionResponse } from "./elaboration";

export const QUESTION_ANSWER_RECORDED = "question_answer_recorded";

export const QUESTION_TARGET_TYPES = ["idea", "proposal", "task", "document"] as const;
export type QuestionTargetType = (typeof QUESTION_TARGET_TYPES)[number];

// Idea rounds are open only while unanswered; other targets until resolved or withdrawn.
export function openStatusesFor(targetType: QuestionTargetType): string[] {
  return targetType === "idea" ? ["pending_answers"] : ["pending_answers", "answered"];
}

export function isQuestionTargetType(value: unknown): value is QuestionTargetType {
  return typeof value === "string" && (QUESTION_TARGET_TYPES as readonly string[]).includes(value);
}

// Stored in addressees when the opener explicitly names only itself.
export const SELF_ONLY_QUESTION_ADDRESSEES = { selfOnly: true } as const;

export function isSelfOnlyQuestionAddressees(value: unknown): boolean {
  return !!value && typeof value === "object" && "selfOnly" in value && value.selfOnly === true;
}

/** True when stored addressees name this user. */
export function addressesUser(addressees: unknown, userUuid: string): boolean {
  return Array.isArray(addressees) && addressees.some(
    (a) => !!a && typeof a === "object" && (a as { type?: unknown }).type === "user" && (a as { uuid?: unknown }).uuid === userUuid,
  );
}

export type QuestionRoundErrorCode =
  | "NOT_OWNER"
  | "ROUND_NOT_FOUND"
  | "ROUND_CLOSED"
  | "INVALID_QUESTIONS"
  | "INVALID_PARAM";

// Failure codes the question-round server actions return; the panel translates them.
export type QuestionRoundActionErrorCode =
  | QuestionRoundErrorCode
  | "UNAUTHORIZED"
  | "INVALID_TARGET"
  | "INVALID_ARGS"
  | "ACCESS_DENIED"
  | "NOT_FOUND"
  | "FAILED";

export type QuestionRoundStatus = "pending_answers" | "answered" | "resolved" | "withdrawn";

export interface QuestionActor {
  type: string; // agent | user
  uuid: string;
}

export interface Addressee {
  type: "user" | "agent";
  uuid: string;
}

export type QuestionResponse = ElaborationQuestionResponse;

export interface QuestionRoundResponse {
  uuid: string;
  targetType: QuestionTargetType;
  targetUuid: string;
  roundNumber: number;
  status: QuestionRoundStatus;
  isAppended: boolean;
  createdBy: { type: string; uuid: string };
  addressees: Addressee[];
  validatedAt: string | null;
  resolvedAt: string | null;
  resolvedByUuid: string | null;
  withdrawnAt: string | null;
  createdAt: string;
  questions: QuestionResponse[];
}

/** The open round's number, or null when no round is open. */
export function openRoundNumber(state: { pendingRoundUuid: string | null; rounds: { uuid: string; roundNumber: number }[] }): number | null {
  return state.rounds.find((r) => r.uuid === state.pendingRoundUuid)?.roundNumber ?? null;
}

export interface OpenRoundState {
  open: boolean;
  roundUuid?: string;
}
