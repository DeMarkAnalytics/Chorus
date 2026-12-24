"use client";

// One approval request: its question, background, links and answers, and the confirmation
// that sends an answer. The Pending page and the item pages share it.

import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CheckCircle2, ExternalLink, Info, Link2, Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ChorusLink, useChorusHref } from "@/components/chorus-link";
import { CollapsibleMarkdown } from "@/components/collapsible-markdown";
import { formatDateTime } from "@/lib/format-date";
import {
  answerApprovalRequestAction,
  getApprovalRequestsAction,
} from "@/app/(dashboard)/pending/approval-request-actions";
import {
  APPROVAL_LIMITS,
  type ApprovalOption,
  type ApprovalRequestActionErrorCode,
  type ApprovalRequestView,
  type ApprovalTargetType,
} from "@/types/approval-request";

export type ApprovalRequestCardRequest = Pick<
  ApprovalRequestView,
  "uuid" | "question" | "details" | "options" | "recommendedOptionId" | "links"
>;

type Outcome = Pick<
  ApprovalRequestView,
  "status" | "options" | "selectedOptionId" | "note" | "answeredByName" | "answeredAt" | "withdrawnAt" | "createdByName"
>;

// Long words and URLs wrap instead of widening the card.
const WRAP = "break-words [overflow-wrap:anywhere]";
// The renderer's own list classes are not always generated, and the collapsed box clips markers outside it.
const BACKGROUND = "[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5";
// A 40-character answer wraps inside its button on a narrow screen.
const ANSWER_BUTTON = "h-auto min-h-8 max-w-full whitespace-normal py-1.5 text-left";
const isWebLink = (url: string) => /^https?:\/\//i.test(url);

/** After these the request cannot be answered by this person now, so the host reloads on close. */
const TERMINAL_CODES = new Set<ApprovalRequestActionErrorCode>([
  "NOT_FOUND",
  "NOT_ALLOWED",
  "TARGET_CLOSED",
  "DEPLOY_NOT_ALLOWED",
]);
const ERROR_KEY: Partial<Record<ApprovalRequestActionErrorCode, string>> = {
  CONFLICT: "conflict",
  NOT_FOUND: "notFound",
  NOT_ALLOWED: "notAllowed",
  TARGET_CLOSED: "targetClosed",
  DEPLOY_NOT_ALLOWED: "deployNotAllowed",
  UNAUTHORIZED: "unauthorized",
  INVALID_PARAM: "invalid",
  INVALID_ARGS: "invalid",
};

interface ApprovalRequestCardProps {
  request: ApprovalRequestCardRequest;
  /** The item the request is on. */
  targetType: ApprovalTargetType;
  targetUuid: string;
  /** The asking agent; null when it was removed. */
  askerName: string | null;
  /** Show each answer as a button. Without it the answers are listed as text. */
  canAnswer: boolean;
  /** The answer was saved. */
  onAnswered: (request: ApprovalRequestView) => void;
  /** The request changed under the viewer, or can no longer be answered: reload. */
  onStale: () => void;
  /**
   * The confirmation opened or closed. While it is open the host keeps this card mounted,
   * even when a live update says the request is gone, so the person is told what happened.
   */
  onConfirmingChange?: (confirming: boolean) => void;
  /** Shown under the question: who asked, for whom, how long ago. */
  meta?: ReactNode;
  /** Extra controls after the answers. */
  children?: ReactNode;
}

export function ApprovalRequestCard({
  request,
  targetType,
  targetUuid,
  askerName,
  canAnswer,
  onAnswered,
  onStale,
  onConfirmingChange,
  meta,
  children,
}: ApprovalRequestCardProps) {
  const t = useTranslations("approvalRequests");
  const [chosen, setChosen] = useState<ApprovalOption | null>(null);
  const confirm = (option: ApprovalOption | null) => {
    setChosen(option);
    onConfirmingChange?.(option !== null);
  };
  const links = request.links.filter((link) => isWebLink(link.url));
  const described = request.options.some((option) => option.description);

  return (
    <div className="@container flex min-w-0 flex-col gap-2.5" data-testid="approval-request-card">
      <p className={`text-sm font-medium text-foreground ${WRAP}`}>{request.question}</p>
      {meta}

      {request.details && (
        <CollapsibleMarkdown content={request.details} className={`text-sm text-muted-foreground ${BACKGROUND} ${WRAP}`} />
      )}

      {links.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs" aria-label={t("links")}>
          {links.map((link, index) => (
            <li key={`${link.url}-${index}`} className="min-w-0">
              <RequestLink url={link.url} label={link.label || link.url} />
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-col gap-2 pt-1">
        <ul
          className={described ? "flex flex-col gap-2" : "flex flex-wrap items-center gap-2"}
          aria-label={t("answers")}
        >
          {request.options.map((option) => {
            const recommended = option.id === request.recommendedOptionId;
            return (
              <li
                key={option.id}
                className={
                  // Side by side only where the card itself is wide: a side panel stacks them like a phone does.
                  described ? "flex min-w-0 flex-col gap-1 @lg:flex-row @lg:items-center @lg:gap-3" : "min-w-0 max-w-full"
                }
              >
                {canAnswer ? (
                  <Button
                    size="sm"
                    variant={recommended ? "default" : "outline"}
                    className={`${ANSWER_BUTTON} ${described ? "self-start @lg:max-w-[50%] @lg:self-auto" : ""}`}
                    onClick={() => confirm(option)}
                    data-testid="approval-answer-button"
                    data-recommended={recommended || undefined}
                  >
                    <span className={`min-w-0 ${WRAP}`}>{option.label}</span>
                    {recommended && (
                      <span className="shrink-0 rounded-sm bg-primary-foreground/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase leading-none tracking-wide">
                        {t("recommended")}
                      </span>
                    )}
                  </Button>
                ) : (
                  // Plain text with a dot, so it does not look like something to press.
                  <span
                    className={`inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5 self-start text-sm text-foreground @lg:self-auto ${
                      described ? "@lg:max-w-[50%]" : ""
                    }`}
                    data-testid="approval-answer-text"
                  >
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/60" aria-hidden />
                    <span className={`min-w-0 ${WRAP}`}>{option.label}</span>
                    {recommended && (
                      <Badge variant="secondary" className="text-[10px]">
                        {t("recommended")}
                      </Badge>
                    )}
                  </span>
                )}
                {option.description && (
                  <span className={`min-w-0 text-xs text-muted-foreground ${WRAP}`}>{option.description}</span>
                )}
              </li>
            );
          })}
        </ul>
        {children}
      </div>

      {chosen && (
        <AnswerDialog
          request={request}
          option={chosen}
          targetType={targetType}
          targetUuid={targetUuid}
          askerName={askerName}
          onCancel={() => confirm(null)}
          onAnswered={(answered) => {
            onAnswered(answered);
            confirm(null);
          }}
          onStale={() => {
            onStale();
            confirm(null);
          }}
        />
      )}
    </div>
  );
}

/** A link on a request: a Chorus page opens in the same tab, any other address in a new one. */
function RequestLink({ url, label }: { url: string; label: string }) {
  const chorusHref = useChorusHref(url);
  const className = `inline-flex max-w-full items-start gap-1 text-primary hover:underline ${WRAP}`;
  const text = <span className="min-w-0">{label}</span>;
  if (chorusHref !== null) {
    return (
      <ChorusLink href={chorusHref} className={className}>
        <Link2 className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
        {text}
      </ChorusLink>
    );
  }
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className={className}>
      <ExternalLink className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
      {text}
    </a>
  );
}

/** The result of a closed request: the answer with who gave it and when, or who withdrew it. */
export function ApprovalRequestOutcome({ request }: { request: Outcome }) {
  const t = useTranslations("approvalRequests");
  if (request.status === "withdrawn") {
    return (
      <p className={`flex items-start gap-1.5 text-sm text-muted-foreground ${WRAP}`} data-testid="approval-outcome">
        <Undo2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span className="min-w-0">
          {t("withdrawnBy", {
            name: request.createdByName ?? t("unknownAgent"),
            time: request.withdrawnAt ? formatDateTime(request.withdrawnAt) : "",
          })}
        </span>
      </p>
    );
  }
  const answer = request.options.find((option) => option.id === request.selectedOptionId);
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="approval-outcome">
      <p className={`flex items-start gap-1.5 text-sm text-foreground ${WRAP}`}>
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#2E7D32] dark:text-[#6FD19A]" aria-hidden />
        <span className="min-w-0">
          <span className="font-medium">{answer?.label ?? request.selectedOptionId}</span>
          <span className="text-xs text-muted-foreground">
            {" · "}
            {t("answeredBy", {
              name: request.answeredByName ?? t("unknownPerson"),
              time: request.answeredAt ? formatDateTime(request.answeredAt) : "",
            })}
          </span>
        </span>
      </p>
      {request.note && (
        <p
          className={`whitespace-pre-wrap rounded-md border border-border bg-background px-3 py-2 text-xs text-muted-foreground ${WRAP}`}
        >
          <span className="font-medium text-foreground">{t("note")}</span> {request.note}
        </p>
      )}
    </div>
  );
}

function AnswerDialog({
  request,
  option,
  targetType,
  targetUuid,
  askerName,
  onCancel,
  onAnswered,
  onStale,
}: {
  request: ApprovalRequestCardRequest;
  option: ApprovalOption;
  targetType: ApprovalTargetType;
  targetUuid: string;
  askerName: string | null;
  onCancel: () => void;
  onAnswered: (request: ApprovalRequestView) => void;
  onStale: () => void;
}) {
  const t = useTranslations("approvalRequests");
  const noteId = useId();
  const [note, setNote] = useState("");
  const [error, setError] = useState<ApprovalRequestActionErrorCode | null>(null);
  // Someone else closed the request first: the result when it could be read, else "unknown".
  const [closed, setClosed] = useState<Outcome | "unknown" | null>(null);
  // Plain state, not a transition: the result and the end of sending must show in the same render.
  const [isPending, setIsPending] = useState(false);
  const terminal = error !== null && TERMINAL_CODES.has(error);
  const agent = askerName ?? t("unknownAgent");

  const send = async () => {
    if (isPending) return;
    setError(null);
    setIsPending(true);
    const result = await answerApprovalRequestAction(request.uuid, option.id, note.trim() || undefined).catch(
      () => ({ success: false as const, code: "FAILED" as const }),
    );
    if (result.success) {
      toast.success(t("toast.answered", { name: agent }));
      onAnswered(result.data);
      return;
    }
    if (result.code === "ALREADY_CLOSED") {
      // Not a failure: show who closed it and how.
      const list = await getApprovalRequestsAction(targetType, targetUuid).catch(() => null);
      const current = list?.success ? list.data.find((r) => r.uuid === request.uuid && r.status !== "open") : undefined;
      setClosed(current ?? "unknown");
    } else {
      setError(result.code);
    }
    setIsPending(false);
  };

  const close = () => {
    if (isPending) return;
    if (closed || terminal) onStale();
    else onCancel();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        data-testid="approval-answer-dialog"
      >
        <DialogHeader>
          <DialogTitle>{closed ? t("alreadyClosed.title") : t("dialog.title")}</DialogTitle>
          <DialogDescription className={WRAP}>{request.question}</DialogDescription>
        </DialogHeader>

        {closed ? (
          <div
            role="status"
            className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-secondary/60 p-3"
            data-testid="approval-already-closed"
          >
            <p className="flex items-start gap-1.5 text-sm text-foreground">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0">
                {closed === "unknown"
                  ? t("alreadyClosed.unknown")
                  : closed.status === "withdrawn"
                    ? t("alreadyClosed.withdrawn")
                    : t("alreadyClosed.answered")}
              </span>
            </p>
            {closed !== "unknown" && <ApprovalRequestOutcome request={closed} />}
          </div>
        ) : (
          <>
            <div className="min-w-0 rounded-lg border border-border bg-secondary/60 p-3">
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                {t("dialog.yourAnswer")}
              </p>
              <p className={`mt-1 text-sm font-medium text-foreground ${WRAP}`}>{option.label}</p>
              {option.description && (
                <p className={`mt-0.5 text-xs text-muted-foreground ${WRAP}`}>{option.description}</p>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={noteId} className="text-xs text-muted-foreground">
                {t("dialog.noteLabel")}
              </Label>
              <Textarea
                id={noteId}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                maxLength={APPROVAL_LIMITS.note}
                placeholder={t("dialog.notePlaceholder")}
                className="min-h-[80px] border-border"
                disabled={isPending || terminal}
              />
              <div className="flex items-start justify-between gap-3 text-[11px] text-muted-foreground">
                <span role="status">
                  {note.length >= APPROVAL_LIMITS.note ? t("dialog.noteLimit", { max: APPROVAL_LIMITS.note }) : ""}
                </span>
                <span className="shrink-0 tabular-nums">
                  {t("dialog.noteCount", { count: note.length, max: APPROVAL_LIMITS.note })}
                </span>
              </div>
            </div>

            <p className="text-xs text-muted-foreground">{t("dialog.finalHint")}</p>

            {error && (
              <p role="alert" className="text-xs text-destructive dark:text-[#F28B8B]">
                {t(`errors.${ERROR_KEY[error] ?? "failed"}`, { max: APPROVAL_LIMITS.note })}
              </p>
            )}
          </>
        )}

        <DialogFooter className="gap-2">
          {closed || terminal ? (
            <Button onClick={close} data-testid="approval-dialog-close">
              {t("dialog.close")}
            </Button>
          ) : (
            <>
              <Button
                variant="outline"
                onClick={close}
                disabled={isPending}
                className="border-border text-muted-foreground"
              >
                {t("dialog.cancel")}
              </Button>
              <Button onClick={send} disabled={isPending} data-testid="approval-dialog-confirm">
                {isPending ? t("dialog.sending") : t("dialog.confirm")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
