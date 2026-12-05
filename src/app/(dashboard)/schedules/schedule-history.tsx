"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatScheduleDate, ScheduleOutcomeBadge, ScheduleTaskLink } from "./schedule-display";
import type { ScheduleDto } from "./schedule-types";
import { useScheduleRuns } from "./use-schedules";

export function ScheduleHistory({ schedule, revision, onClose, refreshSession }: {
  schedule: ScheduleDto | null;
  revision: number;
  onClose: () => void;
  refreshSession?: () => Promise<boolean>;
}) {
  return (
    <Sheet open={Boolean(schedule)} onOpenChange={(open) => { if (!open) onClose(); }}>
      {schedule && <HistoryContent key={schedule.uuid} schedule={schedule} revision={revision} refreshSession={refreshSession} />}
    </Sheet>
  );
}

function HistoryContent({ schedule, revision, refreshSession }: {
  schedule: ScheduleDto;
  revision: number;
  refreshSession?: () => Promise<boolean>;
}) {
  const t = useTranslations("schedules");
  const locale = useLocale();
  const [retries, setRetries] = useState(0);
  const runs = useScheduleRuns(schedule.uuid, revision + retries, refreshSession);
  const date = (value: string) => formatScheduleDate(value, locale, schedule.timezone);

  return (
    <SheetContent className="w-full sm:max-w-xl" showCloseButton={false}>
      <SheetHeader className="border-b">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <SheetTitle>{t("history.title")}</SheetTitle>
            <SheetDescription>{schedule.name} · {schedule.timezone}</SheetDescription>
          </div>
          <SheetClose asChild><Button variant="outline" size="sm">{t("close")}</Button></SheetClose>
        </div>
      </SheetHeader>
      <div className="min-h-0 overflow-y-auto px-4 pb-4">
        {runs.status === "loading" && <p role="status" className="text-muted-foreground">{t("loading")}</p>}
        {runs.status === "forbidden" && <p role="status" className="text-muted-foreground">{t("forbidden")}</p>}
        {runs.status === "error" && (
          <div role="alert" className="flex items-center gap-3 text-destructive">
            {t("history.error")} <Button onClick={() => setRetries((count) => count + 1)} variant="outline" size="sm">{t("retry")}</Button>
          </div>
        )}
        {runs.data?.length === 0 && <p className="text-muted-foreground">{t("history.empty")}</p>}
        {Boolean(runs.data?.length) && (
          <ul className="space-y-3">
            {runs.data?.map((run) => (
              <li key={run.uuid} className="space-y-2 rounded-lg border bg-card p-3 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <ScheduleOutcomeBadge outcome={run.outcome} />
                  <span className="text-muted-foreground">{t(`history.${run.trigger}`)}</span>
                </div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                  <dt className="text-muted-foreground">{t("history.scheduled")}</dt>
                  <dd><time dateTime={run.scheduledFor}>{date(run.scheduledFor)}</time></dd>
                  <dt className="text-muted-foreground">{t("history.started")}</dt>
                  <dd><time dateTime={run.startedAt}>{date(run.startedAt)}</time></dd>
                </dl>
                {run.missedCount !== null && <p>{t("history.missedCount", { count: run.missedCount })}</p>}
                {run.error && <p className="break-words text-destructive">{t("history.diagnostic", { message: run.error })}</p>}
                {run.taskUuid && <ScheduleTaskLink uuid={run.taskUuid} projectUuid={run.taskProjectUuid ?? schedule.projectUuid} />}
              </li>
            ))}
          </ul>
        )}
      </div>
    </SheetContent>
  );
}
