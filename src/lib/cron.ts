import { Cron } from "croner";

export const MAX_CRON_LENGTH = 256;

function parseCron(expression: string, timezone?: string): Cron {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error("Expected a five-field cron expression");
  const cron = new Cron(fields.join(" "), { mode: "5-part", timezone });
  if (cron.getOnce()) throw new Error("Expected recurring cron, not a one-time date");
  return cron;
}

/** croner's own rejection message, or null when the expression is a valid recurring cron. */
export function cronPatternError(expression: string): string | null {
  try {
    parseCron(expression);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message.replace(/^CronPattern:\s*/, "") : "Invalid cron expression";
  }
}

export function isValidCron(expression: string): boolean {
  return cronPatternError(expression) === null;
}

export function isValidTimezone(timezone: string): boolean {
  if (!timezone || /^[+-]/.test(timezone)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function nextRuns(expression: string, timezone: string, from: Date, count: number): Date[] {
  return parseCron(expression, timezone).nextRuns(count, from);
}

/** Parses once and returns the next run strictly after each `after`, or null when none remain. */
export function runIterator(expression: string, timezone: string): (after: Date) => Date | null {
  const cron = parseCron(expression, timezone);
  return (after) => cron.nextRun(after);
}
