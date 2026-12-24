"use client";

// The "Approval requests" section on the task, idea, proposal and document views.
// Open requests come first, with answer buttons for the people who may answer; closed ones follow
// with their result. Renders nothing while the item has no requests.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Bot, Clock, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ApprovalAnswerDialog,
  ApprovalRequestCard,
  ApprovalRequestOutcome,
  WRAP_ANYWHERE,
} from "@/components/approval-request-card";
import { useRealtimeEntityEvent } from "@/contexts/realtime-context";
import { usePendingCount } from "@/contexts/pending-count-context";
import { formatDateTime } from "@/lib/format-date";
import { elapsedBucket } from "@/lib/pending-time";
import { getApprovalRequestsAction } from "@/app/(dashboard)/pending/approval-request-actions";
import type {
  ApprovalOption,
  ApprovalRequestForViewer,
  ApprovalRequestView,
  ApprovalTargetType,
} from "@/types/approval-request";

/** Closed requests shown before "Show earlier", unless the host asks for another number. */
const PAST_SHOWN = 3;

// Status pills: light hue + dark: pair (CLAUDE.md dark-theme rules).
const GREY_PILL = "bg-[#ECEFF1] text-[#546E7A] dark:bg-[#22282b] dark:text-[#A7B6BE]";
const STATUS_CLASS = {
  open: "bg-[#FFF3E0] text-[#B26A00] dark:bg-[#33240f] dark:text-[#F0B860]",
  answered: "bg-[#E8F5E9] text-[#2E7D32] dark:bg-[#14281a] dark:text-[#6FD19A]",
  withdrawn: GREY_PILL,
  onHold: GREY_PILL,
} as const;
const META_LINE = "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground";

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
  const [showAllPast, setShowAllPast] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // The answer being confirmed. It holds its own copy of the request, so the confirmation stays
  // open, and can say who closed the request, after a reload has moved it to the closed ones.
  const [answering, setAnswering] = useState<{
    target: string;
    request: ApprovalRequestForViewer;
    option: ApprovalOption;
  } | null>(null);

  // A reply sets the list only for the item still shown, and only when no newer reply for that
  // item has come back already. So a reload for the item the person has left, or an older reply,
  // changes nothing. The order is recorded for an item the person has left too, so an old reply
  // cannot be used after they come back.
  const shown = useRef(target);
  useLayoutEffect(() => {
    shown.current = target;
  }, [target]);
  const started = useRef(0);
  const used = useRef(new Map<string, number>());
  const claim = useCallback(
    (mine: number) => {
      if (mine < (used.current.get(target) ?? 0)) return false;
      used.current.set(target, mine);
      return shown.current === target;
    },
    [target],
  );
  const load = useCallback(async () => {
    const mine = ++started.current;
    const result = await getApprovalRequestsAction(targetType, targetUuid).catch(() => null);
    if (result?.success) {
      if (!claim(mine)) return;
      setLoaded({ target, requests: result.data });
      setNow(Date.now());
    } else if (result?.code === "NOT_FOUND") {
      // The item is gone, or no longer this person's to open: stop showing its requests.
      if (claim(mine)) setLoaded({ target, requests: [] });
    }
    // Any other failed reload keeps what is shown; the next live update tries again.
  }, [target, targetType, targetUuid, claim]);

  useEffect(() => {
    setShowAllPast(false);
    setAnswering(null);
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

  // Closes the confirmation these callbacks belong to. A late reply to an answer sent earlier,
  // on this item or on the one the person has left, must not close one opened since.
  const closeAnswering = () => setAnswering((a) => (a === answering ? null : a));

  const closeAndReload = () => {
    closeAnswering();
    refreshPendingCount();
    void load();
  };

  const onAnswered = (answered: ApprovalRequestView) => {
    // Show the result at once; the reload confirms it. A load that started before the answer
    // holds the request as still open, so it no longer counts.
    claim(++started.current);
    setLoaded((prev) =>
      prev?.target === target
        ? {
            target,
            requests: prev.requests.map((r) => (r.uuid === answered.uuid ? { ...r, ...answered, canAnswer: false } : r)),
          }
        : prev,
    );
    closeAndReload();
  };

  // After the list in both returns below, so it keeps its note whatever the list shows.
  const dialog = answering?.target === target && (
    <ApprovalAnswerDialog
      request={answering.request}
      option={answering.option}
      targetType={targetType}
      targetUuid={targetUuid}
      askerName={answering.request.createdByName}
      onCancel={closeAnswering}
      onAnswered={onAnswered}
      onStale={closeAndReload}
    />
  );

  if (!requests || requests.length === 0) {
    return (
      <>
        {null}
        {dialog}
      </>
    );
  }

  const open = requests.filter((r) => r.status === "open");
  const past = requests.filter((r) => r.status !== "open");
  const shownPast = showAllPast ? past : past.slice(0, pastShown);
  const answerable = open.filter((r) => !r.unavailable).length;

  return (
    <>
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
              now={now}
              onChoose={(option) => setAnswering({ target, request, option })}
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
      {dialog}
    </>
  );
}

function OpenRequest({
  request,
  targetType,
  now,
  onChoose,
}: {
  request: ApprovalRequestForViewer;
  targetType: ApprovalTargetType;
  now: number;
  onChoose: (option: ApprovalOption) => void;
}) {
  const t = useTranslations("approvalRequests");
  const tPending = useTranslations("pending");
  const waiting = elapsedBucket(request.createdAt, now);
  const names = request.addresseeNames.join(t("nameSeparator"));

  return (
    <div
      className="min-w-0 rounded-xl border border-border bg-card p-4"
      data-testid="approval-request"
      data-status={request.unavailable ? "on-hold" : "open"}
    >
      <ApprovalRequestCard
        request={request}
        onChoose={request.canAnswer ? onChoose : undefined}
        meta={
          <div className={META_LINE}>
            <Badge className={request.unavailable ? STATUS_CLASS.onHold : STATUS_CLASS.open}>
              {request.unavailable ? t("status.onHold") : t("status.open")}
            </Badge>
            <span className={`flex min-w-0 items-center gap-1 ${WRAP_ANYWHERE}`}>
              <Bot className="h-3.5 w-3.5 shrink-0" aria-hidden />
              {tPending("actor", { name: request.createdByName ?? t("unknownAgent") })}
            </span>
            {names && (
              <span className={`flex min-w-0 items-center gap-1 ${WRAP_ANYWHERE}`}>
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
      <p className={`text-sm font-medium text-foreground ${WRAP_ANYWHERE}`}>{request.question}</p>
      <div className={META_LINE}>
        <Badge className={withdrawn ? STATUS_CLASS.withdrawn : STATUS_CLASS.answered}>
          {withdrawn ? t("status.withdrawn") : t("status.answered")}
        </Badge>
        <span className={`flex min-w-0 items-center gap-1 ${WRAP_ANYWHERE}`}>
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
