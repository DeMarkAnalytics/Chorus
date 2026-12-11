import * as chrono from "chrono-node";
import { isValidTimezone } from "@/lib/cron";

export type AtAdjustment = "none" | "gap-shifted" | "overlap-earlier";
export type AtTimeErrorReason = "when" | "timezone" | "past";

export interface ResolvedAtTime {
  instant: Date;
  timezone: string;
  /** Wall clock of `instant` in `timezone`, `YYYY-MM-DDTHH:mm:ss`. */
  wallClock: string;
  /** Wall clock the input asked for; differs from `wallClock` only when `adjustment` is `gap-shifted`. */
  requestedWallClock: string;
  adjustment: AtAdjustment;
}

/** Exactly one of `when` (phrase) or `local` (ISO date-time, wall clock in `timezone` unless it carries Z or an offset). */
export type AtTimeInput = { timezone: string; now?: Date } & (
  | { when: string; local?: undefined }
  | { local: string; when?: undefined }
);

export class AtTimeError extends Error {
  constructor(public reason: AtTimeErrorReason, message: string) {
    super(message);
    this.name = "AtTimeError";
  }
}

/** Instants this far in the past still count as now, for client/server clock skew. */
export const AT_PAST_SKEW_MS = 5_000;

const DAY_MS = 24 * 60 * 60 * 1000;
const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

interface WallFields {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timezone, formatter);
  }
  return formatter;
}

function wallFields(epochMs: number, timezone: string): WallFields {
  const parts: Record<string, number> = {};
  for (const { type, value } of zoneFormatter(timezone).formatToParts(new Date(epochMs))) {
    if (type !== "literal") parts[type] = Number(value);
  }
  return {
    year: parts.year, month: parts.month, day: parts.day,
    hour: parts.hour % 24, minute: parts.minute, second: parts.second,
  };
}

function fieldsAsUtc(f: WallFields): number {
  return Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second);
}

function sameFields(a: WallFields, b: WallFields): boolean {
  return fieldsAsUtc(a) === fieldsAsUtc(b);
}

/** Zone offset from UTC at an instant, in ms (positive east). Sub-second parts are dropped. */
function zoneOffsetMs(epochMs: number, timezone: string): number {
  return fieldsAsUtc(wallFields(epochMs, timezone)) - Math.floor(epochMs / 1000) * 1000;
}

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

function formatWallClock(f: WallFields): string {
  return `${pad(f.year, 4)}-${pad(f.month)}-${pad(f.day)}T${pad(f.hour)}:${pad(f.minute)}:${pad(f.second)}`;
}

/** A gap time shifts forward by the gap; an overlap time takes its first occurrence (earlier instant and offset). */
function wallToInstant(fields: WallFields, timezone: string): { epochMs: number; adjustment: AtAdjustment } {
  const asUtc = fieldsAsUtc(fields);
  const offsetBefore = zoneOffsetMs(asUtc - DAY_MS, timezone);
  const offsetAfter = zoneOffsetMs(asUtc + DAY_MS, timezone);
  const matches = [...new Set([offsetBefore, offsetAfter])]
    .map((offset) => asUtc - offset)
    .filter((epochMs) => sameFields(wallFields(epochMs, timezone), fields))
    .sort((a, b) => a - b);
  if (matches.length === 0) return { epochMs: asUtc - offsetBefore, adjustment: "gap-shifted" };
  return { epochMs: matches[0], adjustment: matches.length > 1 ? "overlap-earlier" : "none" };
}

/** `forward` is how far to move a wall-clock result that landed before now ("9am" said at 10am means tomorrow). */
type Forward = "day" | "week" | "year";
type Parsed = { kind: "exact"; epochMs: number } | { kind: "wall"; fields: WallFields; forward?: Forward };

function validFields(f: WallFields): boolean {
  const date = new Date(Date.UTC(f.year, f.month - 1, f.day));
  return date.getUTCFullYear() === f.year && date.getUTCMonth() === f.month - 1 && date.getUTCDate() === f.day &&
    f.hour < 24 && f.minute < 60 && f.second < 60;
}

function parseLocal(local: string): Parsed {
  const match = LOCAL_PATTERN.exec(local.trim());
  const reject = () => new AtTimeError("when", `"${local}" is not a date-time like 2026-12-25T09:00 (optionally with Z or an offset)`);
  if (!match) throw reject();
  const [, year, month, day, hour, minute, second = "0", zone] = match;
  const fields = {
    year: Number(year), month: Number(month), day: Number(day),
    hour: Number(hour), minute: Number(minute), second: Number(second),
  };
  if (!validFields(fields)) throw reject();
  if (!zone) return { kind: "wall", fields };
  if (zone.toUpperCase() === "Z") return { kind: "exact", epochMs: fieldsAsUtc(fields) };
  const [, sign, offsetHours, offsetMinutes = "00"] = /^([+-])(\d{2}):?(\d{2})?$/.exec(zone)!;
  const offset = (Number(offsetHours) * 60 + Number(offsetMinutes)) * 60_000 * (sign === "-" ? -1 : 1);
  if (Number(offsetHours) > 14 || Number(offsetMinutes) > 59) throw reject();
  return { kind: "exact", epochMs: fieldsAsUtc(fields) - offset };
}

/** chrono does hour and day math in the process zone, so a server-zone DST change skews it (pinned by the TZ sweep test); parse under UTC. */
function parseUnderUtc(text: string, now: Date, referenceOffsetMinutes: number) {
  const original = process.env.TZ;
  const pin = original !== "UTC";
  if (pin) process.env.TZ = "UTC";
  try {
    return chrono.parse(text, { instant: now, timezone: referenceOffsetMinutes });
  } finally {
    if (pin) {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  }
}

function parsePhrase(when: string, timezone: string, now: Date): Parsed {
  const text = when.trim();
  const unreadable = (detail: string) => new AtTimeError("when", `${detail}: "${text}"`);
  if (!text) throw new AtTimeError("when", "A run time is required");
  // chrono takes offsets, not IANA names: pin its reference to the offset at `now` and use only
  // its wall-clock fields (or its instant for relative durations); the zone conversion is ours.
  const referenceOffsetMinutes = Math.round(zoneOffsetMs(now.getTime(), timezone) / 60_000);
  const results = parseUnderUtc(text, now, referenceOffsetMinutes);
  if (results.length === 0) throw unreadable("Could not understand the run time");
  if (results.length > 1) throw unreadable("The run time is ambiguous (more than one date or time found)");
  const [result] = results;
  if (result.end) throw unreadable("Time ranges are not supported");
  const leftover = (text.slice(0, result.index) + text.slice(result.index + result.text.length)).replace(/[\s,.;!]/g, "");
  if (leftover) throw unreadable("Could not understand all of the run time");

  const { start } = result;
  // Sub-day relative durations ("in 3 hours") are exact instants; chrono has already added them.
  const exact = result.tags().has("result/relativeDateAndTime") || start.isCertain("timezoneOffset");
  if (exact) return { kind: "exact", epochMs: Math.floor(start.date().getTime() / 1000) * 1000 };
  const certain = (component: Parameters<typeof start.isCertain>[0]) => start.isCertain(component);
  const dateCertain = certain("day") || certain("month") || certain("year");
  const forward: Forward | undefined =
    !dateCertain && !certain("weekday") ? "day"
    : certain("weekday") && !certain("day") && !certain("month") ? "week"
    : certain("month") && !certain("year") ? "year"
    : undefined;
  return {
    kind: "wall",
    forward,
    fields: {
      year: start.get("year")!, month: start.get("month")!, day: start.get("day")!,
      hour: start.get("hour")!, minute: start.get("minute")!, second: start.get("second")!,
    },
  };
}

function addDays(f: WallFields, days: number): WallFields {
  const date = new Date(Date.UTC(f.year, f.month - 1, f.day + days));
  return { ...f, year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

/** Wall clock to instant, moved forward per `forward` while it is before `now`. */
function resolveWall(parsed: Extract<Parsed, { kind: "wall" }>, timezone: string, now: Date) {
  let fields = parsed.fields;
  let result = wallToInstant(fields, timezone);
  if (parsed.forward === "day" || parsed.forward === "week") {
    if (result.epochMs < now.getTime()) {
      fields = addDays(fields, parsed.forward === "day" ? 1 : 7);
      result = wallToInstant(fields, timezone);
    }
  } else if (parsed.forward === "year" && result.epochMs < now.getTime()) {
    fields = { ...fields, year: fields.year + 1 };
    result = wallToInstant(fields, timezone);
  }
  return { ...result, fields };
}

/**
 * The single place run instants are computed: REST preview, create/patch, MCP and the UI all call this.
 * Phrases read against the wall clock of `timezone` at `now`, never the server's own zone.
 */
export function resolveAtTime(input: AtTimeInput): ResolvedAtTime {
  const timezone = input.timezone?.trim() ?? "";
  if (!isValidTimezone(timezone)) throw new AtTimeError("timezone", "A valid IANA time zone is required");
  const now = input.now ?? new Date();
  if ((input.when === undefined) === (input.local === undefined)) {
    throw new AtTimeError("when", "Provide either a phrase (when) or a date-time (local)");
  }
  const parsed = input.when !== undefined ? parsePhrase(input.when, timezone, now) : parseLocal(input.local!);

  let epochMs: number;
  let adjustment: AtAdjustment = "none";
  let requestedWallClock: string | undefined;
  if (parsed.kind === "exact") {
    epochMs = parsed.epochMs;
  } else {
    const wall = resolveWall(parsed, timezone, now);
    ({ epochMs, adjustment } = wall);
    requestedWallClock = formatWallClock(wall.fields);
  }
  const wallClock = formatWallClock(wallFields(epochMs, timezone));
  if (epochMs < now.getTime() - AT_PAST_SKEW_MS) {
    throw new AtTimeError("past", `The run time ${wallClock} (${timezone}) is in the past`);
  }
  return { instant: new Date(epochMs), timezone, wallClock, requestedWallClock: requestedWallClock ?? wallClock, adjustment };
}
