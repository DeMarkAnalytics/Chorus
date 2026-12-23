"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { SchedulePreviewState } from "./use-schedule-preview";

export type ScheduleProblem = "cron" | "timezone" | "refused";

/** The line shown above every tab: the plain-language schedule, or what is wrong with it. */
export function ScheduleSummary({ summary, timezone, problem }: {
  summary: string | null;
  timezone: string;
  problem: ScheduleProblem | null;
}) {
  const t = useTranslations("schedules.editor");
  return (
    <p className="text-sm" aria-live="polite" aria-atomic="true">
      {problem ? (
        <span className="text-destructive">{t(`summaryProblem.${problem}`)}</span>
      ) : (
        <>
          <span className="font-medium">{summary}</span>
          <span className="text-muted-foreground"> · {timezone}</span>
        </>
      )}
    </p>
  );
}

interface NextRunsProps {
  idPrefix: string;
  timezone: string;
  preview: SchedulePreviewState;
  errorMessage: (error: unknown) => string;
}

/** The next five runs. A refused schedule prompts for a valid one, because its reason shows next to the fields. */
export function NextRuns({ idPrefix, timezone, preview, errorMessage }: NextRunsProps) {
  const t = useTranslations("schedules.editor");
  const format = useFormatter();
  const headingId = `${idPrefix}-next-runs`;

  return (
    <div className="space-y-1.5 rounded-md border bg-muted/40 p-3" aria-live="polite" aria-atomic="true">
      <p id={headingId} className="text-sm font-medium">{t("nextRuns")}</p>
      {(preview.status === "idle" || preview.rejected) && (
        <p className="text-sm text-muted-foreground">{t("previewPrompt")}</p>
      )}
      {preview.status === "loading" && <p className="text-sm text-muted-foreground">{t("previewLoading")}</p>}
      {preview.status === "error" && !preview.rejected && (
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
  );
}
