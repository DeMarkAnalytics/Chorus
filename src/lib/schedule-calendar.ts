import { runIterator } from "./cron";

export interface YearMonth {
  year: number;
  /** 0-11, like Date#getUTCMonth. */
  month: number;
}

export interface ZonedDate extends YearMonth {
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
    // Intl accepts any letter case, so typed variants could grow the cache; keep it small.
    if (partFormatters.size >= 32) partFormatters.clear();
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23",
      year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
    });
    partFormatters.set(timeZone, formatter);
  }
  return formatter;
}

export function zonedParts(date: Date, timeZone: string) {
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

export function offsetAt(instant: number, timeZone: string): number {
  const p = zonedParts(new Date(instant), timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(instant / 1000) * 1000;
}

/** The first instant of a local calendar day in `timeZone`; DST days are 23 or 25 hours long. */
export function zonedDayStart(date: ZonedDate, timeZone: string): Date {
  const wall = Date.UTC(date.year, date.month, date.day);
  const day = new Date(wall).getUTCDate(); // normalizes overflow such as day 32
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

export function addMonths({ year, month }: YearMonth, count: number): YearMonth {
  const total = year * 12 + month + count;
  return { year: Math.floor(total / 12), month: ((total % 12) + 12) % 12 };
}

/** Upcoming runs after `now` in one local month, keyed by day of month, at most `perDay` per day. */
export function monthRuns(
  cron: string,
  timeZone: string,
  { year, month }: YearMonth,
  now: Date,
  perDay: number,
): Map<number, CalendarDay> {
  const days = new Map<number, CalendarDay>();
  const next = runIterator(cron, timeZone);
  const monthStart = zonedDayStart({ year, month, day: 1 }, timeZone).getTime();
  const monthEnd = zonedDayStart({ year, month, day: daysInMonth(year, month) + 1 }, timeZone);
  // croner excludes `after`, so start 1 ms early to include a run at the month's first instant.
  let run = next(new Date(Math.max(now.getTime(), monthStart - 1)));
  // Guards against a tz-data transition that would stop dayEnd from advancing.
  for (let guard = 0; run && run < monthEnd && guard <= 31; guard += 1) {
    const { day } = zonedDate(run, timeZone);
    const dayEnd = zonedDayStart({ year, month, day: day + 1 }, timeZone);
    const runs: Date[] = [];
    while (run && run < dayEnd && runs.length < perDay) {
      runs.push(run);
      run = next(run);
    }
    const more = run !== null && run < dayEnd;
    days.set(day, { runs, more });
    if (more) run = next(new Date(dayEnd.getTime() - 1));
  }
  return days;
}
