"use client";

// The parts of a stopped-agent row on the Pending page: the agent's error text, the notice about
// its wake, and the Wake, "Wake at reset", "Cancel wake" and Dismiss buttons.

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { AlarmClock, Ban, CircleAlert, EyeOff, Hourglass, Loader2, Play, WifiOff, X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { WRAP_ANYWHERE } from "@/components/approval-request-card";
import { cn } from "@/lib/utils";
import type { PendingItem } from "@/services/pending-actions.service";

export type StopActionKind = "wake" | "cancel_wake" | "dismiss";

/** The reset time as the viewer reads it: their own time zone and language. */
export function useResetTime(): (iso: string) => string {
  const format = useFormatter();
  return (iso) =>
    format.dateTime(new Date(iso), {
      month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
}

// ===== Error text =====

/** The agent's error as plain text: two lines, and "Show more" only when there is more. */
export function AgentErrorText({ text }: { text: string }) {
  const t = useTranslations();
  const textId = useId();
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    // The open text has no cut to measure, so "Show less" stays until it is closed again.
    if (!el || open) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, text]);

  return (
    <div className="flex flex-col items-start gap-1 rounded-md bg-secondary px-2.5 py-2">
      <span className="text-[11px] font-medium text-muted-foreground">{t("pending.errorText.label")}</span>
      <p
        ref={ref}
        id={textId}
        className={cn("w-full whitespace-pre-wrap text-xs leading-relaxed text-foreground", WRAP_ANYWHERE, !open && "line-clamp-2")}
        data-testid="pending-error-text"
      >
        {text}
      </p>
      {long && (
        <Button
          variant="link"
          className="h-auto p-0 text-xs font-medium"
          aria-expanded={open}
          aria-controls={textId}
          onClick={() => setOpen((value) => !value)}
          data-testid="pending-error-toggle"
        >
          {t(open ? "common.showLess" : "common.showMore")}
        </Button>
      )}
    </div>
  );
}

// ===== Notice =====

type NoticeKind = "limit" | "waiting" | "failed" | "unavailable";

// Status colors: light hue + dark: pair (CLAUDE.md dark-theme rules).
const NOTICE_STYLE: Record<NoticeKind, { icon: LucideIcon; box: string; iconColor: string; title: string; body: string }> = {
  limit: {
    icon: Hourglass,
    box: "border-[#F3D98B] bg-[#FEF3C7] dark:border-[#5C4A1A] dark:bg-[#33290F]",
    iconColor: "text-[#92400E] dark:text-[#F2C46D]",
    title: "text-[#92400E] dark:text-[#F2C46D]",
    body: "text-[#92400E] dark:text-[#F2C46D]",
  },
  waiting: { icon: WifiOff, box: "border-border bg-secondary", iconColor: "text-muted-foreground", title: "text-foreground", body: "text-muted-foreground" },
  failed: {
    icon: CircleAlert,
    box: "border-[#F6C9C9] bg-[#FEF4F4] dark:border-[#5E2B28] dark:bg-[#33201E]",
    iconColor: "text-[#DC2626] dark:text-[#F28B8B]",
    title: "text-[#DC2626] dark:text-[#F28B8B]",
    body: "text-foreground",
  },
  unavailable: { icon: Ban, box: "border-border bg-secondary", iconColor: "text-muted-foreground", title: "text-foreground", body: "text-muted-foreground" },
};

function Notice({ kind, title, children }: { kind: NoticeKind; title: ReactNode; children?: ReactNode }) {
  const style = NOTICE_STYLE[kind];
  const Icon = style.icon;
  return (
    <div className={cn("flex items-start gap-2 rounded-md border px-2.5 py-2", style.box)} data-testid="pending-wake-notice" data-kind={kind}>
      <Icon className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", style.iconColor)} aria-hidden />
      <div className={cn("flex min-w-0 flex-1 flex-col gap-0.5", WRAP_ANYWHERE)}>
        <p className={cn("text-[13px] font-medium leading-snug", kind === "limit" && "font-normal", style.title)}>{title}</p>
        {children && <p className={cn("text-xs leading-normal", style.body)}>{children}</p>}
      </div>
    </div>
  );
}

/** Which notices a stop shows. A waiting wake and "can't be woken" each stand alone. */
export function wakeNotices(item: PendingItem): NoticeKind[] {
  const { wake } = item;
  if (!wake) return [];
  if (wake.state === "waiting") return ["waiting"];
  if (wake.unavailableReason) return ["unavailable"];
  return [...(wake.state === "failed" ? ["failed" as const] : []), ...(wake.limitResetsAt ? ["limit" as const] : [])];
}

export function WakeNotices({ item, agentName }: { item: PendingItem; agentName: string }) {
  const t = useTranslations();
  const resetTime = useResetTime();
  const { wake } = item;
  if (!wake) return null;
  return (
    <>
      {wakeNotices(item).map((kind) => {
        switch (kind) {
          case "waiting":
            return (
              <Notice key={kind} kind={kind} title={t("pending.wakeNotice.waitingTitle")}>
                {t("pending.wakeNotice.waitingBody", { agentName })}
              </Notice>
            );
          case "unavailable":
            return (
              <Notice key={kind} kind={kind} title={t("pending.wakeNotice.unavailableTitle", { agentName })}>
                {t(wake.unavailableReason!)}
              </Notice>
            );
          case "failed":
            return (
              <Notice key={kind} kind={kind} title={t("pending.wakeNotice.failedTitle")}>
                {wake.error ? t(wake.error) : null}
              </Notice>
            );
          case "limit":
            return (
              <Notice
                key={kind}
                kind={kind}
                title={t.rich("pending.wakeNotice.limit", {
                  agentName,
                  time: resetTime(wake.limitResetsAt!),
                  b: (chunks) => (
                    <time dateTime={wake.limitResetsAt!} className="font-semibold">
                      {chunks}
                    </time>
                  ),
                })}
              />
            );
        }
      })}
    </>
  );
}

// ===== Buttons =====

const MAIN_ACTIONS = ["wake", "cancel_wake"] as const;

/**
 * The buttons of a stopped-agent row. Keyboard order: the main button, the links, Dismiss.
 * In a narrow card the main button takes the free width beside Dismiss and the links go below.
 */
export function StopActions({
  item,
  busy,
  onStop,
  children,
}: {
  item: PendingItem;
  busy: StopActionKind | null;
  onStop: (kind: StopActionKind) => void;
  /** The links: "Open session" and "Open". */
  children: ReactNode;
}) {
  const t = useTranslations("pending.actions");
  const hintId = useId();
  const main = MAIN_ACTIONS.find((action) => item.actions.includes(action));
  const atLimit = main === "wake" && !!item.wake?.limitResetsAt;
  const MainIcon = busy === main ? Loader2 : main === "cancel_wake" ? X : atLimit ? AlarmClock : Play;
  const mainLabel = main === "cancel_wake" ? t("cancelWake") : busy === "wake" ? t("waking") : atLimit ? t("wakeAtReset") : t("wake");

  // The button that works keeps the keyboard focus, so it is not `disabled`.
  const working = (kind: StopActionKind) => ({
    "aria-disabled": busy ? true : undefined,
    "aria-busy": busy === kind ? true : undefined,
    disabled: !!busy && busy !== kind,
    onClick: () => !busy && onStop(kind),
  });

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 pt-1 @lg:flex @lg:flex-wrap" data-testid="pending-stop-actions">
      {main && (
        <Button
          size="sm"
          variant={main === "wake" ? "default" : "outline"}
          className={cn("w-full gap-1.5 @lg:w-auto", busy && "opacity-50")}
          data-testid={`pending-action-${main}`}
          {...working(main)}
        >
          <MainIcon className={cn("h-4 w-4", busy === main && "animate-spin")} aria-hidden />
          {mainLabel}
        </Button>
      )}
      <div className={cn("flex min-w-0 flex-wrap items-center gap-2 @lg:contents", main && "col-span-2 row-start-2")}>{children}</div>
      {item.actions.includes("dismiss") && (
        <>
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="sm"
                  variant="outline"
                  className={cn("col-start-2 row-start-1 gap-1.5 @lg:ml-auto", busy && "opacity-50")}
                  aria-describedby={hintId}
                  data-testid="pending-action-dismiss"
                  {...working("dismiss")}
                >
                  {busy === "dismiss" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <EyeOff className="h-4 w-4" aria-hidden />}
                  {t("dismiss")}
                </Button>
              </TooltipTrigger>
              <TooltipContent align="end" className="max-w-[min(24rem,calc(100vw-2rem))]" aria-hidden>
                {t("dismissHint")}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
          {/* Always there for screen readers, so a touch screen loses nothing either. */}
          <span id={hintId} className="sr-only">
            {t("dismissHint")}
          </span>
        </>
      )}
    </div>
  );
}
