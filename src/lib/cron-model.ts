import { cronPatternError, MAX_CRON_LENGTH, nextRuns } from "./cron";

export type CronFieldName = "minute" | "hour" | "dayOfMonth" | "month" | "dayOfWeek";

export type CronField =
  | { kind: "any" }
  | { kind: "every"; step: number }
  | { kind: "values"; values: number[] };

export type CronModel = Record<CronFieldName, CronField>;

export type CronParseResult =
  | { ok: false; error: string }
  | { ok: true; representable: true; model: CronModel }
  | { ok: true; representable: false; model: null };

/** One field as croner reads it: expanded values plus the modifiers a builder cannot show. */
export interface ParsedCronField {
  text: string;
  star: boolean;
  values: number[];
  /** Set for a bare wildcard step (star-slash-n). */
  step?: number;
  /** L, W and # items. */
  specials: CronSpecial[];
  /** Only `*`, a wildcard step, or plain values and ranges. */
  simple: boolean;
}

export type CronSpecial =
  | { kind: "lastDay" }
  | { kind: "lastWeekday" }
  | { kind: "nearestWeekday"; day: number }
  | { kind: "nthWeekday"; weekday: number; nth: number | "last" };

export interface ParsedCron {
  fields: Record<CronFieldName, ParsedCronField>;
  /** Leading `+` on day-of-week: day-of-month AND day-of-week. */
  dayAnd: boolean;
}

const CRON_FIELD_ORDER: CronFieldName[] = ["minute", "hour", "dayOfMonth", "month", "dayOfWeek"];

const BOUNDS: Record<CronFieldName, { min: number; max: number; label: string }> = {
  minute: { min: 0, max: 59, label: "Minute" },
  hour: { min: 0, max: 23, label: "Hour" },
  dayOfMonth: { min: 1, max: 31, label: "Day of month" },
  month: { min: 1, max: 12, label: "Month" },
  // 7 is accepted as Sunday and normalized to 0.
  dayOfWeek: { min: 0, max: 7, label: "Day of week" },
};

const MONTH_NAMES = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const DAY_NAMES = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

class CronSyntaxError extends Error {}

/** Consecutive runs in sorted values, as [from, to] pairs. */
export function groupRuns(values: number[]): [number, number][] {
  const runs: [number, number][] = [];
  for (const v of values) {
    const last = runs[runs.length - 1];
    if (last && v === last[1] + 1) last[1] = v;
    else runs.push([v, v]);
  }
  return runs;
}

function parseNumber(token: string, field: CronFieldName): number {
  const upper = token.toUpperCase();
  if (field === "month" && MONTH_NAMES.includes(upper)) return MONTH_NAMES.indexOf(upper) + 1;
  if (field === "dayOfWeek" && DAY_NAMES.includes(upper)) return DAY_NAMES.indexOf(upper);
  const { min, max, label } = BOUNDS[field];
  if (!/^\d+$/.test(token)) throw new CronSyntaxError(`${label} value "${token}" is not a number`);
  const value = Number(token);
  const range = field === "dayOfWeek" ? "0-6, or 7 for Sunday" : `${min}-${max}`;
  if (value < min || value > max) throw new CronSyntaxError(`${label} ${value} is out of range (${range})`);
  return value;
}

function parseStep(token: string, field: CronFieldName): number {
  if (!/^\d+$/.test(token)) throw new CronSyntaxError(`${BOUNDS[field].label} step "${token}" is not a number`);
  const step = Number(token);
  if (step < 1) throw new CronSyntaxError(`${BOUNDS[field].label} step must be at least 1`);
  return step;
}

function parseRange(token: string, field: CronFieldName): [number, number] {
  const parts = token.split("-");
  if (parts.length > 2) throw new CronSyntaxError(`${BOUNDS[field].label} range "${token}" is invalid`);
  const from = parseNumber(parts[0], field);
  const to = parts.length === 2 ? parseNumber(parts[1], field) : from;
  if (from > to) throw new CronSyntaxError(`${BOUNDS[field].label} range ${token} runs backwards`);
  return [from, to];
}

function fullRange(field: CronFieldName): [number, number] {
  return field === "dayOfWeek" ? [0, 6] : [BOUNDS[field].min, BOUNDS[field].max];
}

function rangeValues(from: number, to: number, step = 1): number[] {
  const values: number[] = [];
  for (let v = from; v <= to; v += step) values.push(v);
  return values;
}

function weekdayItem(item: string, out: ParsedCronField): boolean {
  const nth = /^(.+?)(?:#([1-5L])|(L))$/i.exec(item);
  if (!nth) return false;
  const [from, to] = parseRange(nth[1], "dayOfWeek");
  const which = nth[2] ?? "L";
  const n = which.toUpperCase() === "L" ? "last" : Number(which);
  for (const day of rangeValues(from, to)) {
    const special: CronSpecial = { kind: "nthWeekday", weekday: day % 7, nth: n };
    if (!out.specials.some((s) => s.kind === "nthWeekday" && s.weekday === special.weekday && s.nth === n)) {
      out.specials.push(special);
    }
  }
  return true;
}

function monthDayItem(item: string, out: ParsedCronField): boolean {
  const upper = item.toUpperCase();
  let special: CronSpecial;
  if (upper === "L") special = { kind: "lastDay" };
  else if (upper === "LW") special = { kind: "lastWeekday" };
  else if (/^\d+W$/.test(upper)) special = { kind: "nearestWeekday", day: parseNumber(upper.slice(0, -1), "dayOfMonth") };
  else return false;
  if (!out.specials.some((s) => JSON.stringify(s) === JSON.stringify(special))) out.specials.push(special);
  return true;
}

function parseField(raw: string, field: CronFieldName): ParsedCronField {
  const text = raw === "?" ? "*" : raw;
  const out: ParsedCronField = { text, star: text === "*", values: [], specials: [], simple: true };
  if (out.star) {
    out.values = rangeValues(...fullRange(field));
    return out;
  }
  const items = text.split(",");
  const values = new Set<number>();
  for (const item of items) {
    if (item === "") throw new CronSyntaxError(`${BOUNDS[field].label} field "${raw}" has an empty list item`);
    if (field === "dayOfWeek" && weekdayItem(item, out)) continue;
    if (field === "dayOfMonth" && monthDayItem(item, out)) continue;
    const [base, stepText, extra] = item.split("/");
    if (extra !== undefined) throw new CronSyntaxError(`${BOUNDS[field].label} step "${item}" is invalid`);
    if (stepText === undefined) {
      for (const v of rangeValues(...parseRange(base, field))) values.add(v);
      continue;
    }
    const step = parseStep(stepText, field);
    if (base === "*" || base === "?") {
      for (const v of rangeValues(...fullRange(field), step)) values.add(v);
      if (items.length === 1 && step > 1) out.step = step;
      if (items.length > 1) out.simple = false;
    } else if (base.includes("-")) {
      for (const v of rangeValues(...parseRange(base, field), step)) values.add(v);
      out.simple = false;
    } else {
      throw new CronSyntaxError(
        `${BOUNDS[field].label} step "${item}" needs a range or *, e.g. */${step} or 0-30/${step}`,
      );
    }
  }
  if (out.specials.length) out.simple = false;
  const normalize = field === "dayOfWeek" ? (v: number) => v % 7 : (v: number) => v;
  out.values = [...new Set([...values].map(normalize))].sort((a, b) => a - b);
  return out;
}

/** Parse croner-style 5-field syntax into expanded fields; returns an error message for bad input. */
export function parseCronFields(expression: string): { ok: true; parsed: ParsedCron } | { ok: false; error: string } {
  const trimmed = (expression ?? "").trim();
  if (!trimmed) return { ok: false, error: "Enter a cron expression" };
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return { ok: false, error: "Expected a recurring cron expression, not a one-time date" };
  }
  if (trimmed.startsWith("@")) {
    return { ok: false, error: `Shortcuts like ${trimmed.split(/\s+/)[0]} are not supported; use five fields` };
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) {
    return {
      ok: false,
      error: `Expected 5 fields (minute hour day-of-month month day-of-week), got ${parts.length}`,
    };
  }
  let dayAnd = false;
  if (parts[4].startsWith("+")) {
    dayAnd = true;
    parts[4] = parts[4].slice(1);
    if (!parts[4]) return { ok: false, error: "Day of week is missing after +" };
  }
  try {
    const fields = {} as Record<CronFieldName, ParsedCronField>;
    for (const [i, name] of CRON_FIELD_ORDER.entries()) {
      if (!/^[\w*?,\-/#]+$/.test(parts[i])) {
        throw new CronSyntaxError(`${BOUNDS[name].label} field "${parts[i]}" contains invalid characters`);
      }
      fields[name] = parseField(parts[i], name);
    }
    return { ok: true, parsed: { fields, dayAnd } };
  } catch (error) {
    if (error instanceof CronSyntaxError) return { ok: false, error: error.message };
    throw error;
  }
}

function toModelField(field: ParsedCronField): CronField {
  if (field.star) return { kind: "any" };
  if (field.step !== undefined) return { kind: "every", step: field.step };
  // A lone */1 matches every value.
  if (/^[*?]\/1$/.test(field.text)) return { kind: "any" };
  return { kind: "values", values: field.values };
}

export type CronAnalysis =
  | { ok: false; error: string }
  /** `parsed` is null when croner accepts syntax this parser does not know. */
  | { ok: true; parsed: ParsedCron | null };

/** Validates with croner and parses once; shared by the model, the summary and error display. */
export function analyzeCron(expression: string): CronAnalysis {
  if ((expression ?? "").length > MAX_CRON_LENGTH) {
    return { ok: false, error: `Cron expression is longer than ${MAX_CRON_LENGTH} characters` };
  }
  const patternError = cronPatternError(expression ?? "");
  const fields = parseCronFields(expression);
  if (patternError !== null) return { ok: false, error: fields.ok ? patternError : fields.error };
  // croner accepts dates that never occur, e.g. February 31st.
  if (!nextRuns(expression, "UTC", new Date(), 1).length) {
    return { ok: false, error: "This schedule never runs: no date matches its day and month" };
  }
  return { ok: true, parsed: fields.ok ? fields.parsed : null };
}

/** Null when the runner accepts the expression; otherwise a message naming the problem. */
export function cronError(expression: string): string | null {
  const analysis = analyzeCron(expression);
  return analysis.ok ? null : analysis.error;
}

const NOT_REPRESENTABLE: CronParseResult = { ok: true, representable: false, model: null };

/** Parse a 5-field cron. `representable` is false when the builder pickers cannot express it. */
export function parseCronModel(expression: string): CronParseResult {
  const analysis = analyzeCron(expression);
  if (!analysis.ok) return analysis;
  if (!analysis.parsed) return NOT_REPRESENTABLE;
  const { fields } = analysis.parsed;
  if (CRON_FIELD_ORDER.some((name) => !fields[name].simple)) return NOT_REPRESENTABLE;
  // croner ORs (or with `+`, ANDs) the day fields when neither is a literal `*`; pickers cannot show that.
  if (!fields.dayOfMonth.star && !fields.dayOfWeek.star) return NOT_REPRESENTABLE;
  const model = {} as CronModel;
  for (const name of CRON_FIELD_ORDER) model[name] = toModelField(fields[name]);
  return { ok: true, representable: true, model };
}

/** Runs of 3+ become `a-b`; shorter runs stay listed. */
export function formatRuns(values: number[], label: (v: number) => string, range: (a: string, b: string) => string): string[] {
  return groupRuns(values).flatMap(([from, to]) =>
    to - from >= 2 ? [range(label(from), label(to))] : rangeValues(from, to).map(label),
  );
}

function serializeValues(values: number[]): string {
  const sorted = [...new Set(values)].sort((a, b) => a - b);
  return formatRuns(sorted, String, (a, b) => `${a}-${b}`).join(",");
}

function serializeField(field: CronField): string {
  if (field.kind === "any") return "*";
  if (field.kind === "every") return field.step === 1 ? "*" : `*/${field.step}`;
  if (!field.values.length) throw new Error("A cron field needs at least one value");
  return serializeValues(field.values);
}

export function serializeCronModel(model: CronModel): string {
  return CRON_FIELD_ORDER.map((name) => serializeField(model[name])).join(" ");
}

function runValues(field: CronField, name: CronFieldName): number[] {
  if (field.kind === "values") return [...new Set(field.values)].sort((a, b) => a - b);
  return rangeValues(...fullRange(name), field.kind === "every" ? field.step : 1);
}

/** Whether two models run at the same times, however each is written: every 30 minutes equals :00 and :30. */
export function sameRunTimes(a: CronModel, b: CronModel): boolean {
  return CRON_FIELD_ORDER.every((name) => runValues(a[name], name).join() === runValues(b[name], name).join());
}
