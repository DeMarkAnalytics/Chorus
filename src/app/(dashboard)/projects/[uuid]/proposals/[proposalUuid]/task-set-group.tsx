"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Hourglass } from "lucide-react";
import { Badge } from "@/components/ui/badge";

interface TaskSetGroupProps {
  /** The set's place in the order, from 1. Null for the task drafts that are in no set. */
  position: number | null;
  title: string;
  reason: string | null;
  count: number;
  /** The cards of the task drafts. */
  children: ReactNode;
}

export function TaskSetGroup({ position, title, reason, count, children }: TaskSetGroupProps) {
  const t = useTranslations("proposals.sets");
  return (
    <section className="border-t border-border py-5 first:border-t-0 first:pt-0 last:pb-0">
      <div className="mb-3 flex flex-col gap-1.5 text-xs text-foreground">
        <div className="flex items-start gap-2">
          {position !== null && (
            <Badge variant="outline" className="shrink-0 rounded-sm px-1.5 py-0 text-[11px] font-semibold leading-4">{t("label", { position })}</Badge>
          )}
          <h3 className="min-w-0 flex-1 text-[13px] font-semibold leading-[18px] wrap-anywhere">{title}</h3>
          <span className="shrink-0 text-[11px] leading-[18px] text-muted-foreground">{t("taskCount", { count })}</span>
        </div>
        {reason && (
          <p className="leading-[18px] wrap-anywhere"><span className="text-muted-foreground">{t("reason")}</span> {reason}</p>
        )}
        {position !== null && position > 1 && (
          <p className="flex items-center gap-1.5 font-medium leading-[18px]">
            <Hourglass className="h-3 w-3 shrink-0" aria-hidden />
            {t("waitsFor", { last: position - 1 })}
          </p>
        )}
      </div>
      {children}
    </section>
  );
}
