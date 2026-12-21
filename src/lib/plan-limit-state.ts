// src/lib/plan-limit-state.ts
// Pure plan-limit state rules shared by the MCP tool and the agent dashboard (no server imports).

import { PLAN_LIMIT_STALE_MS, PLAN_LIMIT_WINDOWS, type PlanLimitWindow } from "@/lib/plan-limit-constants";

export type LimitState = "ok" | "slow" | "stop";
export type LimitSource = "agent" | "global" | "default";
export type StaleReason = "no_reading" | "older_than_6h" | "reset_since_reading";

const STATE_RANK: Record<LimitState, number> = { ok: 0, slow: 1, stop: 2 };

/** ok below slow, slow from slow up to stop, stop at or above stop. */
export function limitStateFor(usedPercent: number, slow: number, stop: number): LimitState {
  return usedPercent >= stop ? "stop" : usedPercent >= slow ? "slow" : "ok";
}

export function worstState(states: Iterable<LimitState>): LimitState {
  let worst: LimitState = "ok";
  for (const s of states) if (STATE_RANK[s] > STATE_RANK[worst]) worst = s;
  return worst;
}

/** A reading is stale when absent, older than six hours, or its window reset after it was taken. */
export function staleReasonFor(
  reading: { observedAt: string | null; resetsAt: string | null },
  now: Date,
): StaleReason | null {
  if (reading.observedAt === null) return "no_reading";
  if (now.getTime() - Date.parse(reading.observedAt) > PLAN_LIMIT_STALE_MS) return "older_than_6h";
  if (reading.resetsAt && Date.parse(reading.resetsAt) <= now.getTime()) return "reset_since_reading";
  return null;
}

/** Storage source names (builtin|default|override) mapped to the contract names. */
export function limitSourceFor(stored: "builtin" | "default" | "override"): LimitSource {
  return stored === "override" ? "agent" : stored === "default" ? "global" : "default";
}

export interface WindowLimitState {
  window: PlanLimitWindow;
  usedPercent: number | null;
  slow: number;
  stop: number;
  state: LimitState;
  source: LimitSource;
  observedAt: string | null;
  stale: boolean;
  staleReason: StaleReason | null;
}

export interface AgentLimitState {
  effectiveState: LimitState;
  windows: WindowLimitState[];
}

export interface EffectiveThresholds {
  fiveHourSlowPercent: number;
  fiveHourStopPercent: number;
  weeklySlowPercent: number;
  weeklyStopPercent: number;
  source: "builtin" | "default" | "override";
}

export interface ReadingLike {
  window: string;
  usedPercent: number | null;
  resetsAt: string | null;
  observedAt: string | null;
}

/** One window: a stale or missing reading is state ok; otherwise the worst fresh credential decides. */
export function windowLimitState(
  window: PlanLimitWindow, readings: ReadingLike[], limit: EffectiveThresholds, now: Date,
): WindowLimitState {
  const five = window === "five_hour";
  const slow = five ? limit.fiveHourSlowPercent : limit.weeklySlowPercent;
  const stop = five ? limit.fiveHourStopPercent : limit.weeklyStopPercent;
  const source = limitSourceFor(limit.source);
  const own = readings.filter((r) => r.window === window && r.usedPercent !== null && r.observedAt !== null);
  const fresh = own.filter((r) => staleReasonFor(r, now) === null);
  const newestFirst = (a: ReadingLike, b: ReadingLike) => Date.parse(b.observedAt!) - Date.parse(a.observedAt!);
  const pick = fresh.length
    ? fresh.reduce((a, b) => (b.usedPercent! > a.usedPercent! ? b : a))
    : [...own].sort(newestFirst)[0];
  const base = { window, slow, stop, source };
  if (!pick) {
    return { ...base, usedPercent: null, state: "ok", observedAt: null, stale: true, staleReason: "no_reading" };
  }
  const staleReason = staleReasonFor(pick, now);
  return {
    ...base,
    usedPercent: pick.usedPercent,
    state: staleReason === null ? limitStateFor(pick.usedPercent!, slow, stop) : "ok",
    observedAt: pick.observedAt,
    stale: staleReason !== null,
    staleReason,
  };
}

export function agentLimitState(readings: ReadingLike[], limit: EffectiveThresholds, now: Date): AgentLimitState {
  const windows = PLAN_LIMIT_WINDOWS.map((w) => windowLimitState(w, readings, limit, now));
  return { effectiveState: worstState(windows.map((w) => w.state)), windows };
}
