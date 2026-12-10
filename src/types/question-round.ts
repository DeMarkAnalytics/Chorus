// src/types/question-round.ts
// Generic question rounds on Ideas, Proposals, Tasks and Documents.

import type { ElaborationQuestionResponse } from "./elaboration";

export const QUESTION_TARGET_TYPES = ["idea", "proposal", "task", "document"] as const;
export type QuestionTargetType = (typeof QUESTION_TARGET_TYPES)[number];

// Idea rounds are open only while unanswered; other targets until resolved or withdrawn.
export function openStatusesFor(targetType: QuestionTargetType): string[] {
  return targetType === "idea" ? ["pending_answers"] : ["pending_answers", "answered"];
}

export function isQuestionTargetType(value: unknown): value is QuestionTargetType {
  return typeof value === "string" && (QUESTION_TARGET_TYPES as readonly string[]).includes(value);
}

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

export interface OpenRoundState {
  open: boolean;
  roundUuid?: string;
}
