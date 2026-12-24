"use client";

// The "Approval requests" section on the task, idea, proposal and document views.
// Open requests come first, with answer buttons for the people who may answer; closed ones follow
// with their result. Renders nothing while the item has no requests.

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Bot, Clock, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ApprovalRequestCard, ApprovalRequestOutcome } from "@/components/approval-request-card";
import { useRealtimeEntityEvent } from "@/contexts/realtime-context";
import { usePendingCount } from "@/contexts/pending-count-context";
import { formatDateTime } from "@/lib/format-date";
import { elapsedBucket } from "@/lib/pending-time";
import { getApprovalRequestsAction } from "@/app/(dashboard)/pending/approval-request-actions";
import type { ApprovalRequestForViewer, ApprovalRequestView, ApprovalTargetType } from "@/types/approval-request";

/** Closed requests shown before "Show earlier", unless the host asks for another number. */
const PAST_SHOWN = 3;

// Status pills: light hue + dark: pair (CLAUDE.md dark-theme rules).
const STATUS_CLASS = {
  open: "bg-[#FFF3E0] text-[#B26A00] dark:bg-[#33240f] dark:text-[#F0B860]",
  answered: "bg-[#E8F5E9] text-[#2E7D32] dark:bg-[#14281a] dark:text-[#6FD19A]",
  withdrawn: "bg-[#ECEFF1] text-[#546E7A] dark:bg-[#22282b] dark:text-[#A7B6BE]",
  onHold: "bg-[#ECEFF1] text-[#546E7A] dark:bg-[#22282b] dark:text-[#A7B6BE]",
} as const;

interface ApprovalRequestsSectionProps {
  targetType: ApprovalTargetType;
  targetUuid: string;
  className?: string;
  /** How many closed requests to show before "Show earlier"; 0 where space is tight. */
  pastShown?: number;
}

export function ApprovalRequestsSection({
  targetType,
  targetUuid,
  className,
  pastShown = PAST_SHOWN,
}: ApprovalRequestsSectionProps) {
  const t = useTranslations("approvalRequests");
  const { refresh: refreshPendingCount } = usePendingCount();
  const target = `${targetType}:${targetUuid}`;
  // Tagged with its target, so a soft navigation never shows the previous item's requests.
  const [loaded, setLoaded] = useState<{ target: string; requests: ApprovalRequestForViewer[] } | null>(null);
  const requests = loaded?.target === target ? loaded.requests : null;
  const current = useRef(target);
  current.current = target;
  const [showAllPast, setShowAllPast] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // The request whose confirmation is open, and whether a reload has closed it since.
  const confirming = useRef<{ uuid: string; closed: boolean } | null>(null);

  const load = useCallback(async () => {
    const asked = `${targetType}:${targetUuid}`;
    const result = await getApprovalRequestsAction(targetType, targetUuid).catch(() => null);
    // A failed reload keeps what is shown; the next live update tries again.
    if (current.current !== asked || !result?.success) return;
    const next = result.data;
    setLoaded((prev) => {
      // A request stays open on screen while its confirmation is open: confirming then says who closed it.
      const open = confirming.current;
      const shown = open && prev?.target === asked ? prev.requests.find((r) => r.uuid === open.uuid) : undefined;
      const fresh = shown && next.find((r) => r.uuid === shown.uuid);
      if (!open || !shown || !fresh || (fresh.status === "open" && fresh.canAnswer)) return { target: asked, requests: next };
      open.closed = true;
      return { target: asked, requests: next.map((r) => (r === fresh ? shown : r)) };
    });
    setNow(Date.now());
  }, [targetType, targetUuid]);

  useEffect(() => {
    setShowAllPast(false);
    confirming.current = null;
    void load();
  }, [load]);

  useRealtimeEntityEvent(targetType, targetUuid, () => {
    void load();
  });

  // Keep "waiting" durations fresh while a request is open.
  const hasOpen = requests?.some((r) => r.status === "open") ?? false;
  useEffect(() => {
    if (!hasOpen) return;
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, [hasOpen]);

  const onAnswered = useCallback(
    (answered: ApprovalRequestView) => {
      const asked = `${targetType}:${targetUuid}`;
      // Show the result at once; the reload confirms it.
      setLoaded((prev) =>
        prev?.target === asked
          ? {
              target: asked,
              requests: prev.requests.map((r) => (r.uuid === answered.uuid ? { ...r, ...answered, canAnswer: false } : r)),
            }
          : prev,
      );
      confirming.current = null;
      refreshPendingCount();
      void load();
    },
    [targetType, targetUuid, load, refreshPendingCount],
  );

  const onStale = useCallback(() => {
    // This reload settles the request kept for the confirmation.
    confirming.current = null;
    refreshPendingCount();
    void load();
  }, [load, refreshPendingCount]);

  const onConfirmingChange = useCallback(
    (uuid: string, open: boolean) => {
      const was = confirming.current;
      confirming.current = open ? { uuid, closed: false } : null;
      // Cancelled on a request that was closed meanwhile: show its result now.
      if (!open && was?.closed) void load();
    },
    [load],
  );

  if (!requests || requests.length === 0) return null;

  const open = requests.filter((r) => r.status === "open");
  const past = requests.filter((r) => r.status !== "open");
  const shownPast = showAllPast ? past : past.slice(0, pastShown);
  const answerable = open.filter((r) => !r.unavailable).length;

  return (
    <section className={className} data-testid="approval-requests-section" aria-label={t("title")}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{t("title")}</h3>
        {answerable > 0 && (
          <span className="text-xs font-medium text-primary" data-testid="approval-open-count">
            {t("openCount", { count: answerable })}
          </span>
        )}
      </div>

      <div className="mt-3 flex flex-col gap-2.5">
        {open.map((request) => (
          <OpenRequest
            key={request.uuid}
            request={request}
            targetType={targetType}
            targetUuid={targetUuid}
            now={now}
            onAnswered={onAnswered}
            onStale={onStale}
            onConfirmingChange={onConfirmingChange}
          />
        ))}
        {shownPast.map((request) => (
          <PastRequest key={request.uuid} request={request} />
        ))}
        {past.length > pastShown && (
          <Button
            variant="link"
            size="sm"
            className="h-auto self-start p-0 text-xs"
            onClick={() => setShowAllPast((value) => !value)}
            data-testid="approval-past-toggle"
          >
            {showAllPast ? t("showFewer") : t("showEarlier", { count: past.length - pastShown })}
          </Button>
        )}
      </div>
    </section>
  );
}

function OpenRequest({
  request,
  targetType,
  targetUuid,
  now,
  onAnswered,
  onStale,
  onConfirmingChange,
}: {
  request: ApprovalRequestForViewer;
  targetType: ApprovalTargetType;
  targetUuid: string;
  now: number;
  onAnswered: (request: ApprovalRequestView) => void;
  onStale: () => void;
  onConfirmingChange: (uuid: string, open: boolean) => void;
}) {
  const t = useTranslations("approvalRequests");
  const tPending = useTranslations("pending");
  const waiting = elapsedBucket(request.createdAt, now);
  const names = request.addresseeNames.join(", ");

  return (
    <div
      className="min-w-0 rounded-xl border border-border bg-card p-4"
      data-testid="approval-request"
      data-status={request.unavailable ? "on-hold" : "open"}
    >
      <ApprovalRequestCard
        request={request}
        targetType={targetType}
        targetUuid={targetUuid}
        askerName={request.createdByName}
        canAnswer={request.canAnswer}
        onAnswered={onAnswered}
        onStale={onStale}
        onConfirmingChange={(open) => onConfirmingChange(request.uuid, open)}
        meta={
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <Badge className={request.unavailable ? STATUS_CLASS.onHold : STATUS_CLASS.open}>
              {request.unavailable ? t("status.onHold") : t("status.open")}
            </Badge>
            <span className="flex min-w-0 items-center gap-1 break-words [overflow-wrap:anywhere]">
              <Bot className="h-3.5 w-3.5 shrink-0" aria-hidden />
              {tPending("actor", { name: request.createdByName ?? t("unknownAgent") })}
            </span>
            {names && (
              <span className="flex min-w-0 items-center gap-1 break-words [overflow-wrap:anywhere]">
                <Users className="h-3.5 w-3.5 shrink-0" aria-hidden />
                {t("for", { names })}
              </span>
            )}
            <span className="flex items-center gap-1" title={formatDateTime(request.createdAt)}>
              <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden />
              {tPending(`waiting.${waiting.key}`, waiting.params)}
            </span>
          </div>
        }
      >
        {request.unavailable ? (
          <p className="text-xs text-muted-foreground" data-testid="approval-on-hold">
            {request.unavailableReason === "deploy" ? t("onHoldDeploy") : t("onHoldClosed", { targetType })}
          </p>
        ) : (
          !request.canAnswer && (
            <p className="text-xs text-muted-foreground" data-testid="approval-cannot-answer">
              {names ? t("onlyThesePeople", { names }) : t("onlyAdmin")}
            </p>
          )
        )}
      </ApprovalRequestCard>
    </div>
  );
}

function PastRequest({ request }: { request: ApprovalRequestForViewer }) {
  const t = useTranslations("approvalRequests");
  const withdrawn = request.status === "withdrawn";
  return (
    <div
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-4"
      data-testid="approval-request"
      data-status={request.status}
    >
      <p className="break-words text-sm font-medium text-foreground [overflow-wrap:anywhere]">{request.question}</p>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <Badge className={withdrawn ? STATUS_CLASS.withdrawn : STATUS_CLASS.answered}>
          {withdrawn ? t("status.withdrawn") : t("status.answered")}
        </Badge>
        <span className="flex min-w-0 items-center gap-1 break-words [overflow-wrap:anywhere]">
          <Bot className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {t("askedBy", {
            name: request.createdByName ?? t("unknownAgent"),
            time: formatDateTime(request.createdAt),
          })}
        </span>
      </div>
      <ApprovalRequestOutcome request={request} />
    </div>
  );
}
