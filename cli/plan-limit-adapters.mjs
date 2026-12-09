// Plan-limit adapters: provider rate-limit frames -> the C1 snapshot that rides turnAdvance.
// Each adapter returns null on input it cannot parse; it never throws or invents a value.

const CODEX_WINDOW_BY_MINUTES = new Map([[300, "five_hour"], [10080, "seven_day"]]);
const CLAUDE_WINDOWS = ["five_hour", "seven_day"];

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const MALFORMED = Symbol("malformed");

function isoFromEpochSeconds(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return MALFORMED;
  const date = new Date(value * 1000);
  return Number.isNaN(date.getTime()) ? MALFORMED : date.toISOString();
}

function percent(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) return MALFORMED;
  // 0.35 * 100 is 35.00000000000001; keep two decimals.
  return Math.round(value * 100) / 100;
}

function status(value) {
  if (value === undefined || value === null) return null;
  return typeof value === "string" && value.length > 0 && value.length <= 60 ? value : MALFORMED;
}

function observedAtIso(observedAt) {
  const date = observedAt instanceof Date ? observedAt : new Date(observedAt ?? Date.now());
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Claude Code stream `rate_limit_event` (or its `rate_limit_info`) -> C1 for a daemon wake.
 * @param {unknown} frame
 * @param {{ observedAt?: Date|string|number, credentialKind?: "daemon"|"seat" }} [opts]
 * @returns {object|null}
 */
export function claudeStreamLimitsAdapter(frame, opts = {}) {
  try {
    const info = isObject(frame) && frame.type === "rate_limit_event" ? frame.rate_limit_info : frame;
    if (!isObject(info) || !isObject(info.unifiedWindows)) return null;
    const windows = [];
    for (const name of CLAUDE_WINDOWS) {
      const raw = info.unifiedWindows[name];
      if (raw === undefined || raw === null) continue;
      if (!isObject(raw) || typeof raw.utilization !== "number" || raw.utilization > 1) return null;
      const usedPercent = percent(raw.utilization * 100);
      const resetsAt = isoFromEpochSeconds(raw.resetsAt);
      const windowStatus = status(raw.status);
      if ([usedPercent, resetsAt, windowStatus].includes(MALFORMED)) return null;
      windows.push({ window: name, usedPercent, resetsAt, status: windowStatus });
    }
    const observedAt = observedAtIso(opts.observedAt);
    if (windows.length === 0 || !observedAt) return null;
    return { credentialKind: opts.credentialKind ?? "daemon", source: "claude_code", observedAt, windows };
  } catch {
    return null;
  }
}

function mergeCodexWindow(previous, next) {
  if (!isObject(next)) return isObject(previous) ? previous : null;
  if (!isObject(previous)) return { ...next };
  const merged = { ...previous };
  for (const [key, value] of Object.entries(next)) if (value !== null && value !== undefined) merged[key] = value;
  return merged;
}

/**
 * Merge a sparse Codex `account/rateLimits/updated` RateLimitSnapshot into the last one.
 * Per the v2 protocol, a null field in an update does not clear a value seen earlier.
 * A snapshot for a different `limitId` replaces rather than merges.
 * @param {object|null} previous
 * @param {unknown} update
 * @returns {object|null}
 */
export function mergeCodexRateLimitSnapshot(previous, update) {
  if (!isObject(update)) return previous ?? null;
  const base = isObject(previous) && (update.limitId == null || previous.limitId == null || update.limitId === previous.limitId)
    ? previous : {};
  const merged = { ...base };
  for (const [key, value] of Object.entries(update)) {
    if (key === "primary" || key === "secondary") merged[key] = mergeCodexWindow(base[key], value);
    else if (value !== null && value !== undefined) merged[key] = value;
  }
  return merged;
}

/**
 * Codex RateLimitSnapshot (merged) -> C1. Windows map by `windowDurationMins`
 * (300 five_hour, 10080 seven_day); any other duration is dropped.
 * @param {unknown} snapshot
 * @param {{ observedAt?: Date|string|number }} [opts]
 * @returns {object|null}
 */
export function codexLimitsAdapter(snapshot, opts = {}) {
  try {
    if (!isObject(snapshot)) return null;
    const windows = [];
    for (const slot of ["primary", "secondary"]) {
      const raw = snapshot[slot];
      if (raw === undefined || raw === null) continue;
      if (!isObject(raw)) return null;
      const name = CODEX_WINDOW_BY_MINUTES.get(raw.windowDurationMins);
      if (!name) continue;
      if (windows.some((w) => w.window === name)) return null;
      const usedPercent = percent(raw.usedPercent);
      const resetsAt = isoFromEpochSeconds(raw.resetsAt);
      if (usedPercent === MALFORMED || resetsAt === MALFORMED) return null;
      windows.push({ window: name, usedPercent, resetsAt, status: null });
    }
    const observedAt = observedAtIso(opts.observedAt);
    if (windows.length === 0 || !observedAt) return null;
    return { credentialKind: "codex", source: "codex", observedAt, windows };
  } catch {
    return null;
  }
}
