"use client";

import { useFormatter, useTranslations } from "next-intl";
import { ScheduleCalendar } from "./schedule-calendar";
import type { SchedulePreviewState } from "./use-schedule-preview";

interface SchedulePreviewProps {
  idPrefix: string;
  /** Masked by the caller: "" when the cron has an issue, so a never-running cron draws no grid. */
  cron: string;
  timezone: string;
  summary: string | null;
  preview: SchedulePreviewState;
  errorMessage: (error: unknown) => string;
}

export function SchedulePreview({ idPrefix, cron, timezone, summary, preview, errorMessage }: SchedulePreviewProps) {
  const t = useTranslations("schedules.editor");
  const format = useFormatter();
  const headingId = `${idPrefix}-next-runs`;

  return (
    <>
      <div className="space-y-1.5 rounded-md border bg-muted/40 p-3" aria-live="polite" aria-atomic="true">
        {summary && (
          <div className="space-y-0.5">
            <p className="text-sm font-medium">{summary}</p>
            <p className="text-xs text-muted-foreground"><code>{cron}</code> · {timezone}</p>
          </div>
        )}
        <p id={headingId} className="text-sm font-medium">{t("nextRuns")}</p>
        {preview.status === "idle" && <p className="text-sm text-muted-foreground">{t("previewPrompt")}</p>}
        {preview.status === "loading" && <p className="text-sm text-muted-foreground">{t("previewLoading")}</p>}
        {preview.status === "error" && (
          <p className="text-sm text-destructive">{errorMessage(preview.error)}</p>
        )}
        {preview.status === "ready" && (
          <ol aria-labelledby={headingId} className="space-y-1 text-sm tabular-nums text-muted-foreground">
            {preview.runs.map((run) => (
              <li key={run}>
                <time dateTime={run}>
                  {format.dateTime(new Date(run), { dateStyle: "medium", timeStyle: "short", timeZone: timezone })}
                </time>
              </li>
            ))}
          </ol>
        )}
      </div>
      {/* Stays mounted while the preview reloads or fails transiently, so the paged month survives edits. */}
      {!preview.rejected && <ScheduleCalendar cron={cron} timezone={timezone} />}
    </>
  );
}
