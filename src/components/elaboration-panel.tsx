"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import { useRouter } from "@/hooks/use-progress-router";
import { useTranslations } from "next-intl";
import {
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  ArrowRight,
  Pencil,
  Loader2,
  Check,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type {
  ElaborationRoundResponse,
  AnswerInput,
} from "@/types/elaboration";
import type { QuestionRoundActionErrorCode, QuestionTargetType } from "@/types/question-round";
import { useCanEditProject } from "@/contexts/project-access-context";
import { usePendingCount } from "@/contexts/pending-count-context";
import { submitElaborationAnswersAction } from "@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/elaboration-actions";
import {
  answerQuestionRoundAction,
  resolveQuestionRoundAction,
  withdrawQuestionRoundAction,
} from "@/app/(dashboard)/projects/[uuid]/questions/question-round-actions";
import { MAX_CUSTOM_TEXT } from "@/lib/action-args";
import { isImeComposing } from "@/lib/ime";
import type enMessages from "../../messages/en.json";

// Other option id prefix (when user picks "Other" and provides custom text)
const OTHER_OPTION_ID = "__other__";

// `questions` keys for action failures a user can act on; other codes show the action's generic message.
const ACTION_ERROR_KEYS: Partial<Record<QuestionRoundActionErrorCode, keyof (typeof enMessages)["questions"]>> = {
  UNAUTHORIZED: "errorUnauthorized",
  ACCESS_DENIED: "errorAccessDenied",
  NOT_FOUND: "errorTargetNotFound",
  NOT_OWNER: "errorNotOwner",
  ROUND_NOT_FOUND: "errorRoundNotFound",
  ROUND_CLOSED: "errorRoundClosed",
};

// Category i18n key mapping
const categoryI18nKeys: Record<string, string> = {
  functional: "functional",
  non_functional: "nonFunctional",
  business_context: "businessContext",
  technical_context: "technicalContext",
  user_scenario: "userScenario",
  scope: "scope",
};

/** The rounds and counters the panel renders; an Idea's ElaborationResponse satisfies it. */
export interface QuestionPanelData {
  rounds: ElaborationRoundResponse[];
  summary: { totalQuestions: number; answeredQuestions: number };
}

interface ElaborationPanelProps {
  targetType: QuestionTargetType;
  targetUuid: string;
  elaboration: QuestionPanelData | null;
  onRefresh?: () => Promise<void> | void;
  // Shows Resolve/Withdraw on the rounds this actor opened (non-Idea targets only).
  viewerUuid?: string;
}

export function ElaborationPanel({
  targetType,
  targetUuid,
  elaboration,
  onRefresh,
  viewerUuid,
}: ElaborationPanelProps) {
  const t = useTranslations("elaboration");
  const tQuestions = useTranslations("questions");
  const router = useRouter();

  if (!elaboration || elaboration.rounds.length === 0) {
    return null;
  }

  const { summary, rounds } = elaboration;

  return (
    <div className="space-y-3">
      {/* Header row */}
      <div className="flex items-center justify-between">
        <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {targetType === "idea" ? t("title") : tQuestions("title")}
        </label>
        <span className="text-xs font-medium text-primary">
          {t("answeredCounter", {
            answered: summary.answeredQuestions,
            total: summary.totalQuestions,
          })}
        </span>
      </div>

      {/* Round cards */}
      <div className="space-y-2.5">
        {rounds.map((round) => (
          <RoundCard
            key={round.uuid}
            round={round}
            targetType={targetType}
            targetUuid={targetUuid}
            isOpener={targetType !== "idea" && !!viewerUuid && round.createdBy.uuid === viewerUuid}
            onAnswered={async () => {
              await onRefresh?.();
              router.refresh();
            }}
          />
        ))}
      </div>
    </div>
  );
}

// ===== Round Card =====

interface RoundCardProps {
  round: ElaborationRoundResponse;
  targetType: QuestionTargetType;
  targetUuid: string;
  isOpener: boolean;
  onAnswered: () => Promise<void> | void;
}

function RoundCard({ round, targetType, targetUuid, isOpener, onAnswered }: RoundCardProps) {
  const t = useTranslations("elaboration");
  const tQuestions = useTranslations("questions");
  const tAccess = useTranslations("projectAccess");
  const canEdit = useCanEditProject();
  // The legacy status shows a skipped Idea's resolved round as pending_answers, so decide from the stored one.
  const isPending = (round.storedStatus ?? round.status) === "pending_answers";
  // `needs_followup` is legacy and no longer written; historical rows render as done.
  const isDone =
    round.status === "answered" ||
    round.status === "validated" ||
    round.status === "needs_followup";
  const isResolved = round.status === "resolved" || (round.status === "pending_answers" && round.storedStatus === "resolved");
  const isWithdrawn = round.status === "withdrawn";
  // Non-Idea rounds stay open until their opener resolves or withdraws them.
  const canClose = isOpener && canEdit && (isPending || round.status === "answered");
  const [isOpen, setIsOpen] = useState(isPending || canClose);

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen}>
      <div
        className="overflow-hidden rounded-xl border border-border bg-card"
      >
        {/* Collapsible header */}
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className={`flex w-full items-center justify-between px-4 py-3 text-left transition-colors cursor-pointer hover:bg-background ${
              isOpen ? "bg-[#F7F6F3] dark:bg-[#1e1d1b] border-b border-border" : ""
            }`}
          >
            <div className="flex items-center gap-2">
              {/* Chevron */}
              {isOpen ? (
                <ChevronDown className="h-4 w-4 text-muted-foreground" />
              ) : (
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              )}

              {/* Round number badge */}
              <span
                className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white ${
                  isPending ? "bg-primary" : "bg-[#888780]"
                }`}
              >
                {round.roundNumber}
              </span>

              {/* Label */}
              <span className="text-[13px] font-semibold text-foreground">
                {t("roundLabel", { number: round.roundNumber })}
              </span>

              {/* Appended (follow-up) badge — muted accent, distinct from
                  the round-number badge and the status badge */}
              {round.isAppended && (
                <span className="rounded bg-[#EDE7F6] dark:bg-[#221833] px-2 py-0.5 text-[10px] font-medium text-[#6A4FB6] dark:text-[#A99FF0]">
                  {t("appendedBadge")}
                </span>
              )}

              {/* Question count (shown when collapsed) */}
              {!isOpen && (
                <span className="text-xs text-muted-foreground">
                  &middot; {t("questionCount", { count: round.questions.length })}
                </span>
              )}
            </div>

            {/* Status badge */}
            {isResolved ? (
              <span className="rounded bg-[#E0F2F1] dark:bg-[#12292a] px-2 py-0.5 text-[10px] font-medium text-[#00796B] dark:text-[#4FD1C0]">
                {tQuestions("statusResolved")}
              </span>
            ) : isWithdrawn ? (
              <span className="rounded bg-secondary px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                {tQuestions("statusWithdrawn")}
              </span>
            ) : isDone ? (
              <span className="rounded bg-[#E8F5E9] dark:bg-[#14281a] px-2 py-0.5 text-[10px] font-medium text-[#2E7D32] dark:text-[#5FD07E]">
                {t("statusAnswered")}
              </span>
            ) : (
              <span className="rounded bg-[#FFF3E0] dark:bg-[#3a2a12] px-2 py-0.5 text-[10px] font-medium text-[#E65100] dark:text-[#F0A050]">
                {t("pendingAnswers")}
              </span>
            )}
          </button>
        </CollapsibleTrigger>

        <CollapsibleContent>
          {isPending && canEdit ? (
            <PendingRoundContent
              round={round}
              targetType={targetType}
              targetUuid={targetUuid}
              onAnswered={onAnswered}
            />
          ) : isPending ? (
            // Viewers see the open questions read-only (the server rejects answers too).
            <div className="space-y-3 px-4 py-3">
              <p className="text-xs text-muted-foreground">{tAccess("elaborationReadOnly")}</p>
              <ul className="list-disc space-y-1 pl-5 text-sm text-foreground">
                {round.questions.map((q) => (
                  <li key={q.questionId}>{q.text}</li>
                ))}
              </ul>
            </div>
          ) : (
            <AnsweredRoundContent round={round} />
          )}
          {canClose && targetType !== "idea" && (
            <RoundOwnerActions
              round={round}
              targetType={targetType}
              targetUuid={targetUuid}
              onClosed={onAnswered}
            />
          )}
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

// ===== Answered Round Content (Q/A text format) =====

interface AnsweredRoundContentProps {
  round: ElaborationRoundResponse;
}

function AnsweredRoundContent({ round }: AnsweredRoundContentProps) {
  const t = useTranslations("elaboration");

  return (
    <div className="space-y-4 px-4 py-4">
      {round.questions.map((question, index) => {
        const selectedOption = question.answer?.selectedOptionId
          ? question.options.find(
              (o) => o.id === question.answer?.selectedOptionId
            )
          : null;
        const answerText =
          question.answer?.customText ||
          selectedOption?.label ||
          t("noAnswer");
        const categoryKey =
          categoryI18nKeys[question.category] || question.category;

        return (
          <div key={question.uuid}>
            {/* Q row: question text + category right-aligned */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs leading-relaxed text-muted-foreground">
                Q: {question.text}
              </span>
              <span className="shrink-0 text-[11px] italic text-[#B0B0B0]">
                {t(`category.${categoryKey}`)}
              </span>
            </div>
            {/* A row */}
            <p className="mt-1 text-xs font-medium leading-relaxed text-foreground">
              A: {answerText}
            </p>
            {/* Divider (not after last) */}
            {index < round.questions.length - 1 && (
              <div className="mt-4 h-px bg-[#F0EEEA] dark:bg-[#1f1e1c]" />
            )}
          </div>
        );
      })}
    </div>
  );
}

// ===== Pending Round Content (carousel/slide UI) =====

interface PendingRoundContentProps {
  round: ElaborationRoundResponse;
  targetType: QuestionTargetType;
  targetUuid: string;
  onAnswered: () => Promise<void> | void;
}

const SLIDE_ANIMATION_MS = 200;

function PendingRoundContent({
  round,
  targetType,
  targetUuid,
  onAnswered,
}: PendingRoundContentProps) {
  const t = useTranslations("elaboration");
  const tQuestions = useTranslations("questions");
  const [currentIndex, setCurrentIndex] = useState(0);
  const currentIndexRef = useRef(currentIndex);
  const [enterFrom, setEnterFrom] = useState<"left" | "right">("right");
  const [answers, setAnswers] = useState<Record<string, AnswerInput>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    currentIndexRef.current = currentIndex;
  }, [currentIndex]);

  const goTo = useCallback(
    (next: number, dir: "left" | "right") => {
      // dir="left" means content moves left → new slide enters from right
      setEnterFrom(dir === "left" ? "right" : "left");
      setCurrentIndex(next);
    },
    []
  );

  const questions = round.questions;
  const question = questions[currentIndex];
  const categoryKey =
    categoryI18nKeys[question.category] || question.category;

  const handleSelectOption = useCallback(
    (questionId: string, optionId: string) => {
      setAnswers((prev) => ({
        ...prev,
        [questionId]: {
          questionId,
          selectedOptionId: optionId === OTHER_OPTION_ID ? null : optionId,
          customText:
            optionId === OTHER_OPTION_ID
              ? prev[questionId]?.customText || ""
              : null,
        },
      }));
      // Auto-advance to next question with slide-left animation
      if (optionId !== OTHER_OPTION_ID) {
        const nextIdx = Math.min(questions.length - 1, currentIndexRef.current + 1);
        if (nextIdx !== currentIndexRef.current) {
          setTimeout(() => goTo(nextIdx, "left"), SLIDE_ANIMATION_MS);
        }
      }
    },
    [questions.length, goTo]
  );

  const handleCustomTextChange = useCallback(
    (questionId: string, text: string) => {
      setAnswers((prev) => ({
        ...prev,
        [questionId]: {
          ...prev[questionId],
          questionId,
          selectedOptionId: null,
          customText: text,
        },
      }));
    },
    []
  );

  const getSelectedOptionId = (questionId: string): string | null => {
    const answer = answers[questionId];
    if (!answer) return null;
    if (
      answer.selectedOptionId === null &&
      answer.customText !== null &&
      answer.customText !== undefined
    ) {
      return OTHER_OPTION_ID;
    }
    return answer.selectedOptionId || null;
  };

  const allRequiredAnswered = questions
    .filter((q) => q.required)
    .every((q) => {
      const answer = answers[q.questionId];
      if (!answer) return false;
      if (answer.selectedOptionId) return true;
      if (answer.customText && answer.customText.trim()) return true;
      return false;
    });

  const { refreshAll: refreshPending } = usePendingCount();
  const handleSubmit = async () => {
    setIsSubmitting(true);
    setError(null);

    const answerList: AnswerInput[] = Object.values(answers);
    const result =
      targetType === "idea"
        ? await submitElaborationAnswersAction(targetUuid, round.uuid, answerList)
        : await answerQuestionRoundAction(targetType, targetUuid, round.uuid, answerList);

    if (result.success) {
      // First, and also after the person has left this page: the Pending page may show the round already.
      refreshPending();
      await onAnswered();
      setIsSubmitting(false);
    } else {
      setIsSubmitting(false);
      if ("code" in result) {
        const key = ACTION_ERROR_KEYS[result.code];
        setError(key ? tQuestions(key) : t("submitFailed"));
      } else {
        // Idea answers go through the elaboration action, which returns no code.
        setError(result.error || t("submitFailed"));
      }
    }
  };

  const selectedOptionId = getSelectedOptionId(question.questionId);
  const isOtherSelected = selectedOptionId === OTHER_OPTION_ID;
  const isLastQuestion = currentIndex === questions.length - 1;
  const hasOtherText = Boolean(
    (answers[question.questionId]?.customText ?? "").trim()
  );

  const handleConfirmOther = () => {
    if (isLastQuestion || !hasOtherText) return;
    const nextIdx = currentIndexRef.current + 1;
    setTimeout(() => goTo(nextIdx, "left"), SLIDE_ANIMATION_MS);
  };

  const handleOtherInputKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (isImeComposing(e)) return;
    if (e.key !== "Enter") return;
    if (e.shiftKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    if (isLastQuestion) return;
    if (!hasOtherText) return;
    const nextIdx = currentIndexRef.current + 1;
    setTimeout(() => goTo(nextIdx, "left"), SLIDE_ANIMATION_MS);
  };

  return (
    <div className="overflow-hidden p-3.5">
      {/* Sliding content wrapper — key change triggers CSS enter animation */}
      <div
        key={currentIndex}
        className={enterFrom === "right" ? "animate-in slide-in-from-right-4 duration-200" : "animate-in slide-in-from-left-4 duration-200"}
      >
      {/* Question text (left) + Nav (right) */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 text-sm text-muted-foreground">{question.text}</div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => goTo(currentIndex - 1, "right")}
            disabled={currentIndex === 0}
            className="h-7 w-7 text-muted-foreground disabled:opacity-30"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="text-xs text-muted-foreground">
            {t("navCounter", {
              current: currentIndex + 1,
              total: questions.length,
            })}
          </span>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => goTo(currentIndex + 1, "left")}
            disabled={currentIndex === questions.length - 1}
            className="h-7 w-7 text-muted-foreground disabled:opacity-30"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Options list */}
      <div className="mt-3">
        {question.options.map((option, idx) => {
          const isSelected = selectedOptionId === option.id;
          return (
            <div key={option.id}>
              <Button
                variant="ghost"
                onClick={() =>
                  handleSelectOption(question.questionId, option.id)
                }
                className={`flex w-full items-start justify-between gap-2.5 px-3.5 py-3 h-auto text-left transition-colors rounded-none ${
                  isSelected
                    ? "bg-[#F7F6F3] dark:bg-[#1e1d1b]"
                    : "hover:bg-background"
                }`}
              >
                <span className="flex flex-1 min-w-0 items-start gap-2.5">
                  <span
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-border text-xs font-medium text-foreground/80"
                  >
                    {idx + 1}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col items-start">
                    <span className="whitespace-normal [overflow-wrap:anywhere] text-[13px] text-foreground">
                      {option.label}
                    </span>
                    {option.description && (
                      <span className="whitespace-normal [overflow-wrap:anywhere] text-[11px] text-muted-foreground">
                        {option.description}
                      </span>
                    )}
                  </span>
                </span>
                {isSelected && (
                  <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />
                )}
              </Button>
              {idx < question.options.length - 1 && (
                <div className="h-px bg-[#F0EEEA] dark:bg-[#1f1e1c]" />
              )}
            </div>
          );
        })}

        {/* Divider before Other */}
        <div className="h-px bg-[#F0EEEA] dark:bg-[#1f1e1c]" />

        {/* Something else (Other) option — inline editable */}
        <div
          className={`flex w-full items-center gap-2.5 px-3.5 py-3 transition-colors ${
            isOtherSelected ? "bg-[#F7F6F3] dark:bg-[#1e1d1b]" : "hover:bg-background"
          }`}
        >
          <span
            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md bg-border"
            onClick={() =>
              handleSelectOption(question.questionId, OTHER_OPTION_ID)
            }
          >
            <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
          </span>
          {isOtherSelected ? (
            <>
              <Input
                type="text"
                maxLength={MAX_CUSTOM_TEXT}
                value={answers[question.questionId]?.customText || ""}
                onChange={(e) =>
                  handleCustomTextChange(question.questionId, e.target.value)
                }
                onKeyDown={handleOtherInputKeyDown}
                placeholder={t("somethingElse")}
                className="flex-1 border-none bg-transparent text-[13px] text-foreground placeholder:italic placeholder:text-[#B4B2A9] shadow-none focus-visible:ring-0"
                autoFocus
              />
              {!isLastQuestion && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={handleConfirmOther}
                  disabled={!hasOtherText}
                  aria-label={t("confirmAnswerAria")}
                  className="h-7 w-7 text-muted-foreground disabled:opacity-30"
                >
                  <Check className="h-4 w-4" />
                </Button>
              )}
            </>
          ) : (
            <Button
              variant="ghost"
              onClick={() =>
                handleSelectOption(question.questionId, OTHER_OPTION_ID)
              }
              className="flex-1 justify-start text-left text-[13px] italic text-muted-foreground h-auto p-0 hover:bg-transparent"
            >
              {t("somethingElse")}
            </Button>
          )}
        </div>
      </div>
      </div>

      {/* Error message */}
      {error && (
        <div className="mt-3 rounded-lg bg-destructive/10 p-2.5 text-[12px] text-destructive">
          {error}
        </div>
      )}

      {/* Category (left) + Submit (right) */}
      <div className="mt-3 flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-[11px] text-[#B0B0B0]">
          <span className="inline-block h-1.5 w-1.5 rounded-full bg-primary" />
          {t(`category.${categoryKey}`)}
        </span>
        <Button
          onClick={handleSubmit}
          disabled={!allRequiredAnswered || isSubmitting}
          className="bg-primary hover:bg-[#B56A42] text-white text-[13px]"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
              {t("submitting")}
            </>
          ) : (
            t("submitAnswers")
          )}
        </Button>
      </div>
    </div>
  );
}

// ===== Opener actions (Task, Proposal and Document rounds) =====

interface RoundOwnerActionsProps {
  round: ElaborationRoundResponse;
  targetType: Exclude<QuestionTargetType, "idea">;
  targetUuid: string;
  onClosed: () => Promise<void> | void;
}

function RoundOwnerActions({ round, targetType, targetUuid, onClosed }: RoundOwnerActionsProps) {
  const t = useTranslations("questions");
  const [busy, setBusy] = useState<"resolve" | "withdraw" | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canResolve = round.status === "answered";

  const run = async (kind: "resolve" | "withdraw") => {
    setBusy(kind);
    setError(null);
    const action = kind === "resolve" ? resolveQuestionRoundAction : withdrawQuestionRoundAction;
    const result = await action(targetType, targetUuid, round.uuid);
    setBusy(null);
    if (result.success) {
      await onClosed();
    } else {
      setError(t(ACTION_ERROR_KEYS[result.code] ?? (kind === "resolve" ? "resolveFailed" : "withdrawFailed")));
    }
  };

  return (
    <div className="border-t border-border px-4 py-3">
      {error && (
        <div className="mb-2 rounded-lg bg-destructive/10 p-2.5 text-[12px] text-destructive">{error}</div>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setConfirmOpen(true)}
          disabled={busy !== null}
          className="text-[13px]"
        >
          {busy === "withdraw" ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : null}
          {t("withdraw")}
        </Button>
        {canResolve && (
          <Button
            size="sm"
            onClick={() => run("resolve")}
            disabled={busy !== null}
            className="bg-primary hover:bg-[#B56A42] text-white text-[13px]"
          >
            {busy === "resolve" ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : null}
            {t("resolve")}
          </Button>
        )}
      </div>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("withdrawConfirmTitle", { number: round.roundNumber })}</AlertDialogTitle>
            <AlertDialogDescription>{t("withdrawConfirmDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => run("withdraw")}>{t("withdraw")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
