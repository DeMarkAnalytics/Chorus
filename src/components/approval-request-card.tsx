"use client";

// One approval request: its question, background, links and answers, and the confirmation
// that sends an answer. The Pending page and the item pages share both. The page renders the
// confirmation next to its list, not inside the card, so a reload that moves or drops the
// request leaves the confirmation open.

import { useId, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CheckCircle2, ExternalLink, Info, Link2, Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NoteDialogContent } from "@/components/ui/note-dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ChorusLink, useChorusHref } from "@/components/chorus-link";
import { CollapsibleMarkdown } from "@/components/collapsible-markdown";
import { WithOutsideHost } from "@/components/outside-host";
import { formatDateTime } from "@/lib/format-date";
import { safeReferenceUrl } from "@/lib/reference-citations";
import { answerApprovalRequestAction } from "@/app/(dashboard)/pending/approval-request-actions";
import {
  APPROVAL_LIMITS,
  type ApprovalOption,
  type ApprovalRequestActionErrorCode,
  type ApprovalRequestForPage,
  type ClosedApprovalRequest,
} from "@/types/approval-request";

type CardRequest = Pick<
  ApprovalRequestForPage,
  "uuid" | "question" | "details" | "options" | "recommendedOptionId" | "links"
>;

type Outcome = Pick<
  ApprovalRequestForPage,
  "status" | "options" | "selectedOptionId" | "note" | "answeredByName" | "answeredAt" | "withdrawnAt" | "createdByName"
>;

/** Long words and URLs wrap instead of widening the card. */
export const WRAP_ANYWHERE = "break-words [overflow-wrap:anywhere]";
// A 40-character answer wraps inside its button on a narrow screen.
const ANSWER_BUTTON = "h-auto min-h-8 max-w-full whitespace-normal py-1.5 text-left";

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
  request: CardRequest;
  /**
   * The person pressed an answer: open ApprovalAnswerDialog for it. Each answer is a button
   * when this is given; without it the answers are listed as text.
   */
  onChoose?: (option: ApprovalOption) => void;
  /** Shown under the question: who asked, for whom, how long ago. */
  meta?: ReactNode;
  /** Extra controls after the answers. */
  children?: ReactNode;
}

export function ApprovalRequestCard({ request, onChoose, meta, children }: ApprovalRequestCardProps) {
  const t = useTranslations("approvalRequests");
  const links = request.links.filter((link) => safeReferenceUrl(link.url));
  const described = request.options.some((option) => option.description);

  return (
    <div className="@container flex min-w-0 flex-col gap-2.5" data-testid="approval-request-card">
      <p className={`text-sm font-medium text-foreground ${WRAP_ANYWHERE}`}>{request.question}</p>
      {meta}

      {request.details && (
        <CollapsibleMarkdown guardOutside content={request.details} className={`text-sm text-muted-foreground ${WRAP_ANYWHERE}`} />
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
                {onChoose ? (
                  <Button
                    size="sm"
                    variant={recommended ? "default" : "outline"}
                    className={`${ANSWER_BUTTON} ${described ? "self-start @lg:max-w-[50%] @lg:self-auto" : ""}`}
                    onClick={() => onChoose(option)}
                    data-testid="approval-answer-button"
                    data-recommended={recommended || undefined}
                  >
                    <span className={`min-w-0 ${WRAP_ANYWHERE}`}>{option.label}</span>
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
                    <span className={`min-w-0 ${WRAP_ANYWHERE}`}>{option.label}</span>
                    {recommended && (
                      <Badge variant="secondary" className="text-[10px]">
                        {t("recommended")}
                      </Badge>
                    )}
                  </span>
                )}
                {option.description && (
                  <span className={`min-w-0 text-xs text-muted-foreground ${WRAP_ANYWHERE}`}>{option.description}</span>
                )}
              </li>
            );
          })}
        </ul>
        {children}
      </div>
    </div>
  );
}

/** A link on a request: a Chorus page opens in the same tab, any other address in a new one and with its host shown. */
function RequestLink({ url, label }: { url: string; label: string }) {
  const chorusHref = useChorusHref(url);
  const className = `inline-flex max-w-full items-start gap-1 text-primary hover:underline ${WRAP_ANYWHERE}`;
  if (chorusHref !== null) {
    return (
      <ChorusLink href={chorusHref} className={className}>
        <Link2 className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
        <span className="min-w-0">{label}</span>
      </ChorusLink>
    );
  }
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className={`group ${className}`}>
      <ExternalLink className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
      <span className="min-w-0">
        {/* The underline of the link does not reach into the box that holds the host. */}
        <WithOutsideHost url={url}><span className="group-hover:underline">{label}</span></WithOutsideHost>
      </span>
    </a>
  );
}

/** The result of a closed request: the answer with who gave it and when, or who withdrew it. */
export function ApprovalRequestOutcome({ request }: { request: Outcome }) {
  const t = useTranslations("approvalRequests");
  if (request.status === "withdrawn") {
    return (
      <p className={`flex items-start gap-1.5 text-sm text-muted-foreground ${WRAP_ANYWHERE}`} data-testid="approval-outcome">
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
      <p className={`flex items-start gap-1.5 text-sm text-foreground ${WRAP_ANYWHERE}`}>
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
          className={`whitespace-pre-wrap rounded-md border border-border bg-background px-3 py-2 text-xs text-muted-foreground ${WRAP_ANYWHERE}`}
        >
          <span className="font-medium text-foreground">{t("note")}</span> {request.note}
        </p>
      )}
    </div>
  );
}

interface ApprovalAnswerDialogProps {
  request: CardRequest;
  /** The answer the person pressed. */
  option: ApprovalOption;
  /** The asking agent; null when it was removed. */
  askerName: string | null;
  /** Closed without sending. */
  onCancel: () => void;
  /** The answer was saved. */
  onAnswered: (request: ApprovalRequestForPage) => void;
  /** Closed after the request changed under the viewer, or can no longer be answered: reload. */
  onStale: () => void;
}

/** The confirmation for one answer, with its optional note. Each callback means it should close. */
export function ApprovalAnswerDialog({
  request,
  option,
  askerName,
  onCancel,
  onAnswered,
  onStale,
}: ApprovalAnswerDialogProps) {
  const t = useTranslations("approvalRequests");
  const noteId = useId();
  const confirmRef = useRef<HTMLButtonElement>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<ApprovalRequestActionErrorCode | null>(null);
  // The request closed before this answer: how, when that could be read, else "unknown".
  const [closed, setClosed] = useState<ClosedApprovalRequest | "unknown" | null>(null);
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
      setClosed(result.closed ?? "unknown");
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
      <NoteDialogContent
        className="sm:max-w-lg"
        data-testid="approval-answer-dialog"
        confirmRef={confirmRef}
        footer={
          <>
            {closed || terminal ? (
              <Button ref={confirmRef} onClick={close} data-testid="approval-dialog-close">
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
                <Button ref={confirmRef} onClick={send} disabled={isPending} data-testid="approval-dialog-confirm">
                  {isPending ? t("dialog.sending") : t("dialog.confirm")}
                </Button>
              </>
            )}
          </>
        }
      >
        <DialogHeader>
          <DialogTitle>{closed ? t("alreadyClosed.title") : t("dialog.title")}</DialogTitle>
          <DialogDescription className={WRAP_ANYWHERE}>{request.question}</DialogDescription>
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
                  : closed.request.status === "withdrawn"
                    ? t("alreadyClosed.withdrawn")
                    : closed.answeredByCaller
                      ? t("alreadyClosed.answeredByYou")
                      : t("alreadyClosed.answered")}
              </span>
            </p>
            {closed !== "unknown" && <ApprovalRequestOutcome request={closed.request} />}
          </div>
        ) : (
          <>
            <div className="min-w-0 rounded-lg border border-border bg-secondary/60 p-3">
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                {t("dialog.yourAnswer")}
              </p>
              <p className={`mt-1 text-sm font-medium text-foreground ${WRAP_ANYWHERE}`}>{option.label}</p>
              {option.description && (
                <p className={`mt-0.5 text-xs text-muted-foreground ${WRAP_ANYWHERE}`}>{option.description}</p>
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
      </NoteDialogContent>
    </Dialog>
  );
}
