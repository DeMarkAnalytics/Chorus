// src/components/swarm/swarm-status.ts
// State pill classes for swarm runs / workers / attempts. Every color is a role of
// public/brand/colors.json (docs/BRAND.md), chosen by what the state means, and each
// role has its light and its dark value.

const GREY = "border-border bg-secondary text-muted-foreground";
const BLUE = "border-info-border bg-info-surface text-info-text";
const AMBER = "border-warning-border bg-warning-surface text-warning-text";
const GREEN = "border-success-border bg-success-surface text-success-text";
const RED = "border-error-border bg-error-surface text-error-text";
/** No role of its own: a run that collects its results still works, and a recommendation is a hint. */
const PURPLE = BLUE;

export const SWARM_PILL = { GREY, BLUE, AMBER, GREEN, RED, PURPLE } as const;

const RUN: Record<string, string> = {
  requested: AMBER,
  pending_confirmation: AMBER,
  running: BLUE,
  aggregating: PURPLE,
  completed: GREEN,
  partially_failed: AMBER,
  failed: RED,
  cancelled: GREY,
};

const WORKER: Record<string, string> = {
  pending: GREY,
  dispatched: BLUE,
  running: BLUE,
  retrying: AMBER,
  succeeded: GREEN,
  failed: RED,
  cancelled: GREY,
};

const ATTEMPT: Record<string, string> = {
  dispatched: GREY,
  received: AMBER,
  running: BLUE,
  succeeded: GREEN,
  failed: RED,
  timed_out: RED,
  lost: RED,
  cancelled: GREY,
  superseded: GREY,
};

export const runStatusClass = (status: string) => RUN[status] ?? GREY;
export const workerStatusClass = (status: string) => WORKER[status] ?? GREY;
export const attemptStatusClass = (status: string) => ATTEMPT[status] ?? GREY;

/** Event types the message board highlights as warnings / failures. */
const EVENT_TONE: Record<string, string> = {
  delivery_accepted: GREEN,
  worker_succeeded: GREEN,
  attempt_lost: RED,
  attempt_timed_out: RED,
  completed: GREEN,
  finalized: GREEN,
  confirmed: BLUE,
  request_created: AMBER,
  launched: BLUE,
  dispatched: BLUE,
  ack: BLUE,
  delivery_late: AMBER,
  delivery_verified: GREEN,
  delivery_unverified: RED,
  heartbeat_stalled: AMBER,
  budget_warning: AMBER,
  no_capable_daemon: AMBER,
  worktree_retained: AMBER,
  worktree_busy: AMBER,
  retry: AMBER,
  late_exit: AMBER,
  delivery_rejected_stale: RED,
  worker_failed: RED,
  conflict: RED,
  cancelled: GREY,
  worker_cancelled: GREY,
  executor_revoked: RED,
  swarm_delegation_dispatched: BLUE,
  revoked_merge_authorized: AMBER,
  revoked_branch_head: BLUE,
  revoked_branch_unverified: RED,
};

export const eventToneClass = (type: string) => EVENT_TONE[type] ?? GREY;

/** A solid dot in the text role of the event's pill (Activity rows). */
const DOT: Record<string, string> = {
  [GREY]: "bg-muted-foreground",
  [BLUE]: "bg-info-text",
  [AMBER]: "bg-warning-text",
  [GREEN]: "bg-success-text",
  [RED]: "bg-error-text",
};
export const eventDotClass = (type: string) => DOT[eventToneClass(type)] ?? DOT[GREY];

/** Known values: rendered through i18n; anything else falls back to the raw value. */
export const RUN_STATUS_KEYS = Object.keys(RUN);
export const WORKER_STATUS_KEYS = Object.keys(WORKER);
export const ATTEMPT_STATUS_KEYS = Object.keys(ATTEMPT);
export const EVENT_TYPE_KEYS = [
  "request_created", "launched", "plan_created", "plan_updated", "confirmed", "dispatched", "received", "ack", "heartbeat_stalled", "progress",
  "delivery_accepted", "delivery_late", "delivery_verified", "delivery_unverified", "worker_failed", "worker_cancelled", "retry", "no_capable_daemon",
  "budget_warning", "conflict", "delivery_rejected_stale", "late_exit", "worktree_busy", "completed", "finalized",
  "worktree_retained", "cancelled", "worker_succeeded", "attempt_exited", "attempt_lost", "attempt_timed_out",
  "executor_revoked", "swarm_delegation_dispatched", "revoked_merge_authorized", "revoked_branch_head", "revoked_branch_unverified",
];

/**
 * Shared surfaces: the "act now" callout / warning banner, the failure callout, and the
 * Confirm button (pending view + plan dialog), which is a main button like any other.
 */
export const SWARM_CALLOUT = {
  AMBER: "rounded-md border border-warning-border bg-warning-surface text-warning-text",
  RED: "rounded-md border border-error-border bg-error-surface text-error-text",
  NEUTRAL: "rounded-md border border-border bg-secondary text-muted-foreground",
} as const;

export const SWARM_CONFIRM_BUTTON = "bg-primary text-primary-foreground hover:bg-primary/90";

/**
 * Goal-request budget tiers (simplify-swarm-goal-entry). Mirrors SWARM_BUDGET_TIERS in
 * swarm-run.types: a value import would pull zod into the client bundle. A parity test
 * keeps the two in step. `usd: null` is the Unlimited tier (only the hard limits apply).
 */
export const BUDGET_TIERS = [
  { name: "small", usd: 1, tokens: 200_000 },
  { name: "medium", usd: 5, tokens: 1_000_000 },
  { name: "large", usd: 20, tokens: 4_000_000 },
  { name: "unlimited", usd: null, tokens: null },
] as const;
export type BudgetTierName = (typeof BUDGET_TIERS)[number]["name"];
export const DEFAULT_TIER: BudgetTierName = "medium";
export const BUDGET_TIER_NAMES: readonly string[] = BUDGET_TIERS.map((tier) => tier.name);

/** "Medium · $5" (or "Unlimited · no cap"); an unknown tier falls back to the raw value. */
export function budgetTierLabel(t: (key: string, values?: Record<string, string | number>) => string, tier: string | null | undefined): string {
  const option = BUDGET_TIERS.find((o) => o.name === tier);
  if (!option) return tier ? t("codes.unknown", { code: tier }) : t("none");
  const amount = option.usd === null ? t("request.noCap") : t("request.usd", { usd: option.usd });
  return t("request.tierWithAmount", { tier: t(`request.tiers.${option.name}`), amount });
}

/** Minimum per-attempt USD a tier derives (mirrors MIN_WORKER_BUDGET_USD). */
const MIN_WORKER_BUDGET_USD = 0.05;

/**
 * Client mirror of `deriveTierBudgets` (swarm-run.types; a value import would pull zod into
 * the bundle — a parity test keeps them in step). A self-written plan takes its budget from
 * the same tier control as a goal request, so there is one budget input, not three.
 */
export function tierBudgets(tier: string | null | undefined, workerCount: number, maxAttemptsPerWorker = 1) {
  const option = BUDGET_TIERS.find((o) => o.name === (tier ?? DEFAULT_TIER)) ?? BUDGET_TIERS[1];
  if (option.usd === null || option.tokens === null || workerCount < 1) {
    return { budgetTokens: null, workerBudgetTokens: null, workerBudgetUsd: null, maxAttemptsPerWorker };
  }
  const affordable = Math.max(1, Math.floor(option.usd / (workerCount * MIN_WORKER_BUDGET_USD)));
  const attempts = Math.max(1, Math.min(maxAttemptsPerWorker, affordable));
  return {
    budgetTokens: option.tokens as number | null,
    workerBudgetTokens: Math.floor(option.tokens / (workerCount * attempts)) as number | null,
    workerBudgetUsd: Math.max(MIN_WORKER_BUDGET_USD, Math.floor((option.usd * 100) / (workerCount * attempts)) / 100) as number | null,
    maxAttemptsPerWorker: attempts,
  };
}
