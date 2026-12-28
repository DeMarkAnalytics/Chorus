"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import type { ReviewNoticeKind } from "@/app/(dashboard)/projects/review-notice";

/** The review warning of the approve and verify dialogs. It never blocks their buttons. */
export function ReviewNotice({ kind, targetType }: { kind: ReviewNoticeKind; targetType: "task" | "proposal" }) {
  const t = useTranslations("reviewWarnings.dialog");
  if (kind === "loadFailed") {
    return <p data-testid="review-notice" className="text-xs text-muted-foreground">{t("loadFailed")}</p>;
  }

  return (
    <div data-testid="review-notice" className="space-y-1.5 rounded-lg border border-border bg-secondary/50 p-3 text-xs">
      <div className="flex items-center gap-1.5 font-semibold text-[#B26A00] dark:text-[#F0B860]">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
        {t(`${kind}.title`)}
      </div>
      <p className="pl-5 leading-normal text-muted-foreground">{t(`${kind}.${targetType}`)}</p>
    </div>
  );
}

/** A dialog's summary with its review warning. Nothing shows until both are there, so the buttons move only once. */
export function SummaryWithReviewNotice({ ready, notice, targetType, children }: {
  /** Whether the summary has loaded. */
  ready: boolean;
  /** Undefined while it loads, null for none. */
  notice: ReviewNoticeKind | null | undefined;
  targetType: "task" | "proposal";
  children: ReactNode;
}) {
  const t = useTranslations("pending.scope");
  if (!ready || notice === undefined) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {t("loading")}
      </div>
    );
  }
  return (
    <>
      {children}
      {notice && <ReviewNotice kind={notice} targetType={targetType} />}
    </>
  );
}
