// Pixel workspace activity model: which zone an online agent belongs in.

export const AGENT_ACTIVITIES = ["working", "waiting", "researching", "planning", "idle"] as const;
export type AgentActivity = (typeof AGENT_ACTIVITIES)[number];

export const WAITING_ON = ["human", "machine"] as const;
export type WaitingOn = (typeof WAITING_ON)[number];

// A self-report older than this falls back to the lifecycle-derived activity.
export const REPORTED_ACTIVITY_TTL_MS = 15 * 60 * 1000;

export const REPORTED_ACTIVITY_REASON_MAX = 200;

export interface ActivityEntityRef {
  type: "task" | "idea" | "proposal";
  uuid: string;
  title?: string;
}

export interface ActivityWait {
  on: WaitingOn;
  // Free-form detail, e.g. "elaboration", "review", "ci", "rate_limit".
  kind?: string;
  entity?: ActivityEntityRef;
}

// Lifecycle signals for one agent, gathered by the caller from Chorus state.
export interface AgentLifecycleSignals {
  // Tasks the agent has in progress.
  workingTasks?: ActivityEntityRef[];
  // Ideas with a research turn running for this agent.
  researching?: ActivityEntityRef[];
  // Ideas being elaborated and proposals in draft by this agent.
  planning?: ActivityEntityRef[];
  // Known blockers on the agent's working tasks.
  waitingOnHuman?: ActivityWait[];
  waitingOnMachine?: ActivityWait[];
}

export interface ReportedActivity {
  activity: AgentActivity;
  waitingOn?: WaitingOn | null;
  reason?: string | null;
  reportedAt: Date | string;
}

export interface ResolvedActivity {
  activity: AgentActivity;
  source: "reported" | "lifecycle";
  wait?: ActivityWait;
  entity?: ActivityEntityRef;
  reason?: string;
}

export interface ResolveActivityInput {
  lifecycle: AgentLifecycleSignals;
  reported?: ReportedActivity | null;
  now?: Date;
  ttlMs?: number;
}

export function isAgentActivity(value: unknown): value is AgentActivity {
  return typeof value === "string" && (AGENT_ACTIVITIES as readonly string[]).includes(value);
}

export function isWaitingOn(value: unknown): value is WaitingOn {
  return typeof value === "string" && (WAITING_ON as readonly string[]).includes(value);
}

export function isReportFresh(
  reported: ReportedActivity | null | undefined,
  now: Date = new Date(),
  ttlMs: number = REPORTED_ACTIVITY_TTL_MS,
): reported is ReportedActivity {
  if (!reported || !isAgentActivity(reported.activity)) return false;
  const at = new Date(reported.reportedAt).getTime();
  if (Number.isNaN(at)) return false;
  const age = now.getTime() - at;
  // A report stamped slightly in the future (clock skew) still counts as fresh.
  return age < ttlMs;
}

function firstOf(list: ActivityEntityRef[] | undefined): ActivityEntityRef | undefined {
  return list && list.length > 0 ? list[0] : undefined;
}

export function resolveActivity({
  lifecycle,
  reported,
  now = new Date(),
  ttlMs = REPORTED_ACTIVITY_TTL_MS,
}: ResolveActivityInput): ResolvedActivity {
  if (isReportFresh(reported, now, ttlMs)) {
    const result: ResolvedActivity = { activity: reported.activity, source: "reported" };
    if (reported.reason) result.reason = reported.reason;
    if (reported.activity === "waiting") {
      result.wait = { on: reported.waitingOn ?? "machine" };
    }
    const entity = entityFor(reported.activity, lifecycle);
    if (entity) result.entity = entity;
    return result;
  }

  const working = firstOf(lifecycle.workingTasks);
  if (working) {
    // Human waits take precedence: they need someone to act.
    const wait = lifecycle.waitingOnHuman?.[0] ?? lifecycle.waitingOnMachine?.[0];
    if (wait) {
      return { activity: "waiting", source: "lifecycle", wait, entity: wait.entity ?? working };
    }
    return { activity: "working", source: "lifecycle", entity: working };
  }
  const researching = firstOf(lifecycle.researching);
  if (researching) return { activity: "researching", source: "lifecycle", entity: researching };
  const planning = firstOf(lifecycle.planning);
  if (planning) return { activity: "planning", source: "lifecycle", entity: planning };
  return { activity: "idle", source: "lifecycle" };
}

const ENTITY_SOURCE: Record<AgentActivity, keyof AgentLifecycleSignals | null> = {
  working: "workingTasks",
  waiting: "workingTasks",
  researching: "researching",
  planning: "planning",
  idle: null,
};

function entityFor(activity: AgentActivity, lifecycle: AgentLifecycleSignals): ActivityEntityRef | undefined {
  const key = ENTITY_SOURCE[activity];
  return key ? (lifecycle[key] as ActivityEntityRef[] | undefined)?.[0] : undefined;
}
