import { nextRuns } from "./cron";

export interface ZonedDate {
  year: number;
  /** 0-11, like Date#getUTCMonth. */
  month: number;
  day: number;
}

export interface CalendarDay {
  runs: Date[];
  /** True when the day has more runs than `runs` holds. */
  more: boolean;
}

const partFormatters = new Map<string, Intl.DateTimeFormat>();

function partFormatter(timeZone: string) {
  let formatter = partFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23",
      year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
    });
    partFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function zonedParts(date: Date, timeZone: string) {
  const parts: Record<string, number> = {};
  for (const part of partFormatter(timeZone).formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return parts;
}

export function zonedDate(date: Date, timeZone: string): ZonedDate {
  const { year, month, day } = zonedParts(date, timeZone);
  return { year, month: month - 1, day };
}

function offsetAt(instant: number, timeZone: string): number {
  const p = zonedParts(new Date(instant), timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(instant / 1000) * 1000;
}

/** The first instant of a local calendar day in `timeZone`; DST days are 23 or 25 hours long. */
export function zonedDayStart({ year, month, day }: ZonedDate, timeZone: string): Date {
  const wall = Date.UTC(year, month, day);
  const guess = wall - offsetAt(wall, timeZone);
  let start = wall - offsetAt(guess, timeZone);
  if (zonedDate(new Date(start), timeZone).day !== day) {
    // The zone skips local midnight (e.g. America/Santiago): find the first instant of the day.
    let high = start + 3 * 3_600_000;
    while (high - start > 1000) {
      const mid = start + Math.floor((high - start) / 2000) * 1000;
      if (zonedDate(new Date(mid), timeZone).day === day) high = mid; else start = mid;
    }
    start = high;
  }
  return new Date(start);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

export function addMonths({ year, month }: ZonedDate, count: number): ZonedDate {
  const total = year * 12 + month + count;
  return { year: Math.floor(total / 12), month: total % 12, day: 1 };
}

/**
 * Upcoming runs after `now` in one local month, keyed by day of month. Each day holds at most `perDay`
 * runs; `nextRuns` is queried once per day that has runs, so empty stretches cost one lookup.
 */
export function monthRuns(
  cron: string,
  timeZone: string,
  { year, month }: ZonedDate,
  now: Date,
  perDay: number,
): Map<number, CalendarDay> {
  const days = new Map<number, CalendarDay>();
  const monthEnd = zonedDayStart({ ...addMonths({ year, month, day: 1 }, 1), day: 1 }, timeZone).getTime();
  // nextRuns excludes `from`, so step back 1 ms to include a run at the exact start.
  let cursor = Math.max(now.getTime(), zonedDayStart({ year, month, day: 1 }, timeZone).getTime() - 1);
  while (cursor < monthEnd) {
    const runs = nextRuns(cron, timeZone, new Date(cursor), perDay + 1);
    if (!runs.length || runs[0].getTime() >= monthEnd) break;
    const first = zonedDate(runs[0], timeZone);
    const sameDay = runs.filter((run) => zonedDate(run, timeZone).day === first.day && run.getTime() < monthEnd);
    days.set(first.day, { runs: sameDay.slice(0, perDay), more: sameDay.length > perDay });
    if (first.day >= daysInMonth(year, month)) break;
    cursor = Math.max(cursor + 1, zonedDayStart({ year, month, day: first.day + 1 }, timeZone).getTime() - 1);
  }
  return days;
}
