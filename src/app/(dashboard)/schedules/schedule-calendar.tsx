"use client";

import { useDeferredValue, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { isValidCron, isValidTimezone } from "@/lib/cron";
import { addMonths, daysInMonth, monthRuns, zonedDate } from "@/lib/schedule-calendar";
import { cn } from "@/lib/utils";

const RUNS_PER_DAY = 3;
const MONTHS_AHEAD = 12;
// 2023-01-01 was a Sunday; the grid starts weeks on Sunday, matching cron day-of-week 0.
const WEEKDAYS = Array.from({ length: 7 }, (_, index) => new Date(Date.UTC(2023, 0, 1 + index)));

interface ScheduleCalendarProps {
  cron: string;
  timezone: string;
  /** Overrides the current time; tests pin it. */
  now?: Date;
}

export function ScheduleCalendar({ cron: cronProp, timezone: timezoneProp, now: nowProp }: ScheduleCalendarProps) {
  const t = useTranslations("schedules.calendar");
  const format = useFormatter();
  // Recomputing a month can take tens of ms, so let keystrokes in the form render first.
  const cron = useDeferredValue(cronProp);
  const timezone = useDeferredValue(timezoneProp);
  const [mountedAt] = useState(() => new Date());
  const now = nowProp ?? mountedAt;
  const [offset, setOffset] = useState(0);
  const valid = isValidCron(cron) && isValidTimezone(timezone);
  const today = valid ? zonedDate(now, timezone) : null;
  const month = today ? addMonths(today, offset) : null;
  const year = month?.year;
  const monthIndex = month?.month;
  const runs = useMemo(
    () => (year === undefined || monthIndex === undefined
      ? null
      : monthRuns(cron, timezone, { year, month: monthIndex, day: 1 }, now, RUNS_PER_DAY)),
    [cron, timezone, now, year, monthIndex],
  );

  if (!month || !runs || !today) return null;

  const monthLabel = format.dateTime(new Date(Date.UTC(month.year, month.month, 1)), {
    month: "long", year: "numeric", timeZone: "UTC",
  });
  const leading = new Date(Date.UTC(month.year, month.month, 1)).getUTCDay();
  const cells: (number | null)[] = [
    ...Array<null>(leading).fill(null),
    ...Array.from({ length: daysInMonth(month.year, month.month) }, (_, index) => index + 1),
  ];
  while (cells.length % 7) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, index) => cells.slice(index * 7, index * 7 + 7));
  const isCurrentMonth = offset === 0;

  return (
    <section className="space-y-2 rounded-md border p-3" aria-label={t("label")}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium" aria-live="polite">{monthLabel}</p>
        <div className="flex gap-1">
          <Button
            type="button" variant="ghost" size="icon" className="size-7"
            aria-label={t("previousMonth")} disabled={offset === 0}
            onClick={() => setOffset((value) => Math.max(0, value - 1))}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <Button
            type="button" variant="ghost" size="icon" className="size-7"
            aria-label={t("nextMonth")} disabled={offset >= MONTHS_AHEAD}
            onClick={() => setOffset((value) => Math.min(MONTHS_AHEAD, value + 1))}
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>
      <table className="w-full table-fixed border-collapse text-xs">
        <caption className="sr-only">{t("caption", { month: monthLabel, timezone })}</caption>
        <thead>
          <tr>
            {WEEKDAYS.map((day) => (
              <th key={day.getUTCDay()} scope="col" className="pb-1 font-medium text-muted-foreground">
                {format.dateTime(day, { weekday: "short", timeZone: "UTC" })}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week, index) => (
            <tr key={index}>
              {week.map((day, column) => {
                const entry = day ? runs.get(day) : undefined;
                const isToday = isCurrentMonth && day === today.day;
                return (
                  <td
                    key={column}
                    data-day={day ?? undefined}
                    aria-current={isToday ? "date" : undefined}
                    className={cn(
                      "h-14 border align-top p-1",
                      !day && "bg-muted/30",
                      entry && "bg-primary/5",
                    )}
                  >
                    {day && (
                      <>
                        <span className={cn("block text-muted-foreground", isToday && "font-semibold text-foreground")}>
                          {day}
                        </span>
                        {entry && (
                          <ul className="space-y-0.5 tabular-nums">
                            {entry.runs.map((run) => (
                              <li key={run.toISOString()} className="truncate">
                                <time dateTime={run.toISOString()}>
                                  {format.dateTime(run, { timeStyle: "short", timeZone: timezone })}
                                </time>
                              </li>
                            ))}
                            {entry.more && <li className="text-muted-foreground">{t("more")}</li>}
                          </ul>
                        )}
                      </>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {runs.size === 0 && <p className="text-xs text-muted-foreground">{t("empty")}</p>}
    </section>
  );
}
