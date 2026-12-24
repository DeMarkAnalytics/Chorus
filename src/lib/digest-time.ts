// When the daily pending digest is due, in server-local time.

export const DEFAULT_PENDING_DIGEST_HOUR = 9;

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
export function digestTime(now: Date, hour = pendingDigestHour()): Date {
  const time = startOfLocalDay(now);
  time.setHours(hour);
  return time;
}

/** YYYY-MM-DD in server-local time. */
export function localDate(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
