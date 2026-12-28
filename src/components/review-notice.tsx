"use client";

import { useTranslations } from "next-intl";
import { AlertTriangle } from "lucide-react";
import type { ReviewNoticeKind } from "@/lib/review-notice";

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
