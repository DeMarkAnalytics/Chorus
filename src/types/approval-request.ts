// Approval requests: one decision with fixed answers that an agent asks a person to make.

import { QUESTION_TARGET_TYPES, isQuestionTargetType, type QuestionTargetType } from "./question-round";

export const APPROVAL_TARGET_TYPES = QUESTION_TARGET_TYPES;
export type ApprovalTargetType = QuestionTargetType;
export const isApprovalTargetType: (value: unknown) => value is ApprovalTargetType = isQuestionTargetType;

export const APPROVAL_LIMITS = {
  question: 300,
  optionsMin: 2,
  optionsMax: 5,
  optionId: 100,
  optionLabel: 40,
  optionDescription: 500,
  details: 2_000,
  links: 5,
  linkLabel: 100,
  linkUrl: 2_000,
  reference: 200,
  addressees: 20,
  note: 2_000,
  openPerTarget: 10,
} as const;

export type ApprovalRequestStatus = "open" | "answered" | "withdrawn";

export type ApprovalOption = {
  id: string;
  label: string;
  description?: string;
};

export type ApprovalLink = {
  label: string;
  url: string;
};

export type ApprovalAddressee = {
  type: "user";
  uuid: string;
};

export interface ApprovalRequestView {
  uuid: string;
  companyUuid: string;
  targetType: ApprovalTargetType;
  targetUuid: string;
  question: string;
  details: string | null;
  options: ApprovalOption[];
  recommendedOptionId: string | null;
  links: ApprovalLink[];
  reference: string | null;
  addressees: ApprovalAddressee[];
  status: ApprovalRequestStatus;
  createdByUuid: string;
  /** null when the agent was deleted. */
  createdByName: string | null;
  selectedOptionId: string | null;
  note: string | null;
  answeredByUuid: string | null;
  answeredByName: string | null;
  answeredAt: string | null;
  withdrawnAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** The item is closed, deleted, or a task that is now a deployment. */
  unavailable: boolean;
}

/** What the browser gets of a request: no company, and not the text the asking agent keeps for itself. */
export type ApprovalRequestForPage = Omit<ApprovalRequestView, "companyUuid" | "reference">;

/** A request that closed before the caller's answer arrived. */
export interface ClosedApprovalRequest {
  request: ApprovalRequestForPage;
  /** The caller gave the earlier answer, for example in another tab. */
  answeredByCaller: boolean;
}

/** A request as one viewer sees it on the item's page. */
export interface ApprovalRequestForViewer extends ApprovalRequestForPage {
  /** The viewer may answer now: a named person or a workspace admin, while the request is open and its item available. */
  canAnswer: boolean;
  /** Names of the people it is addressed to. A removed person is left out. */
  addresseeNames: string[];
  /** Why the item puts it on hold; null when it does not. */
  unavailableReason: "closed" | "deploy" | null;
}

export type ApprovalRequestErrorCode =
  | "INVALID_PARAM"
  | "NOT_FOUND"
  | "NOT_ALLOWED"
  | "DEPLOY_NOT_ALLOWED"
  | "ALREADY_CLOSED"
  | "TARGET_CLOSED"
  | "TOO_MANY_OPEN"
  /** The item moved to another project, or the request changed hands, during the call; trying again is safe. */
  | "CONFLICT";

/** Failure codes of `answerApprovalRequestAction`; clients translate them. */
export type ApprovalRequestActionErrorCode = ApprovalRequestErrorCode | "UNAUTHORIZED" | "INVALID_ARGS" | "FAILED";
