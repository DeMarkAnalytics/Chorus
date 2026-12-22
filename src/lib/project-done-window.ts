export const MAX_DONE_VISIBLE_DAYS = 365;

export function isDoneVisibleDays(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_DONE_VISIBLE_DAYS;
}

export const DONE_VISIBLE_DAYS_ERROR = `doneVisibleDays must be an integer between 0 and ${MAX_DONE_VISIBLE_DAYS}`;
