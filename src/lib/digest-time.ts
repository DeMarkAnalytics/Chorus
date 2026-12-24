// When the daily pending digest is due, in server-local time.

import { formatDateTime } from "./format-date";

const DEFAULT_PENDING_DIGEST_HOUR = 9;

export function pendingDigestHour(raw: string | undefined = process.env.PENDING_DIGEST_HOUR): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_PENDING_DIGEST_HOUR;
  const hour = Number(raw);
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_PENDING_DIGEST_HOUR;
}

export function startOfLocalDay(now: Date): Date {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start;
}

/** The digest hour on the day of `now`. */
export function digestTime(now: Date): Date {
  const time = startOfLocalDay(now);
  time.setHours(pendingDigestHour());
  return time;
}

/** YYYY-MM-DD in server-local time. */
export function localDate(now: Date): string {
  return formatDateTime(now).slice(0, 10);
}
