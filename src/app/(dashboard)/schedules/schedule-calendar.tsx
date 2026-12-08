"use client";

import { memo, useDeferredValue, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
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
}

export const ScheduleCalendar = memo(function ScheduleCalendar({ cron: cronProp, timezone: timezoneProp }: ScheduleCalendarProps) {
  const t = useTranslations("schedules.calendar");
  const format = useFormatter();
  // Recomputing a month can take tens of ms, so let keystrokes in the form render first.
  const cron = useDeferredValue(cronProp);
  const timezone = useDeferredValue(timezoneProp);
  const [offset, setOffset] = useState(0);
  const view = useMemo(() => {
    if (!isValidCron(cron) || !isValidTimezone(timezone)) return null;
    const now = new Date();
    const today = zonedDate(now, timezone);
    const month = addMonths(today, offset);
    return { today, month, runs: monthRuns(cron, timezone, month, now, RUNS_PER_DAY) };
  }, [cron, timezone, offset]);

  if (!view) return null;
  const { today, month, runs } = view;
  const firstOfMonth = new Date(Date.UTC(month.year, month.month, 1));
  const monthLabel = format.dateTime(firstOfMonth, { month: "long", year: "numeric", timeZone: "UTC" });
  const cells: (number | null)[] = [
    ...Array<null>(firstOfMonth.getUTCDay()).fill(null),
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
            aria-label={t("previousMonth")} disabled={isCurrentMonth}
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
      <Table className="table-fixed border-collapse text-xs">
        <TableCaption className="sr-only">{t("caption", { month: monthLabel, timezone })}</TableCaption>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {WEEKDAYS.map((day) => (
              <TableHead key={day.getUTCDay()} scope="col" className="h-auto px-0 pb-1 text-center text-xs text-muted-foreground">
                {format.dateTime(day, { weekday: "short", timeZone: "UTC" })}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {weeks.map((week, index) => (
            <TableRow key={index} className="hover:bg-transparent">
              {week.map((day, column) => {
                const entry = day ? runs.get(day) : undefined;
                const isToday = isCurrentMonth && day === today.day;
                return (
                  <TableCell
                    key={column}
                    data-day={day ?? undefined}
                    aria-current={isToday ? "date" : undefined}
                    className={cn(
                      "h-14 whitespace-normal border p-1 align-top",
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
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {runs.size === 0 && <p className="text-xs text-muted-foreground">{t("empty")}</p>}
    </section>
  );
});
