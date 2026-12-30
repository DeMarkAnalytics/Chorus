// Pixel workspace activity model: which zone an online agent belongs in.

import type { TokenLimitState } from "@/lib/plan-limit-state";

export const AGENT_ACTIVITIES = ["working", "waiting", "researching", "planning", "idle"] as const;
export type AgentActivity = (typeof AGENT_ACTIVITIES)[number];

export const WAITING_ON = ["human", "machine"] as const;
export type WaitingOn = (typeof WAITING_ON)[number];

// A self-report older than this falls back to the lifecycle-derived activity.
export const REPORTED_ACTIVITY_TTL_MS = 15 * 60 * 1000;

export const REPORTED_ACTIVITY_REASON_MAX = 200;

// Clock skew tolerated on a report stamped in the future.
export const REPORTED_ACTIVITY_MAX_SKEW_MS = 60 * 1000;

export interface ActivityEntityRef {
  type: "task" | "idea" | "proposal";
  uuid: string;
  title?: string;
  // Owning project, so a multi-project view can link to the entity.
  projectUuid?: string;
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
  // Other live, project-anchored daemon work (such as reviewing a task).
  activeWork?: ActivityEntityRef[];
  // Blockers. One with an `entity` blocks that working task only; one without blocks the agent.
  waitingOnHuman?: ActivityWait[];
  waitingOnMachine?: ActivityWait[];
}

export interface ReportedActivity {
  activity: AgentActivity;
  waitingOn?: WaitingOn | null;
  reason?: string | null;
  reportedAt: Date | string;
}

// What the browser gets of a token limit: the state and when it ends, nothing else of the reading. It is not an
// activity of its own: agents report themselves with AGENT_ACTIVITIES, and none of them can report this.
export interface ActivityLimit {
  state: TokenLimitState;
  resetsAt: string;
}

export interface ResolvedActivity {
  activity: AgentActivity;
  source: "reported" | "lifecycle";
  wait?: ActivityWait;
  entity?: ActivityEntityRef;
  relatedEntity?: ActivityEntityRef;
  reason?: string;
  // Set only when the limit is why the agent is idle. `relatedEntity` is then the work it keeps.
  limit?: ActivityLimit;
}

export interface ResolveActivityInput {
  lifecycle: AgentLifecycleSignals;
  reported?: ReportedActivity | null;
  now?: Date;
  ttlMs?: number;
  // The agent's token limit, with the time of the newest reading behind it.
  limit?: { state: TokenLimitState; resetsAt: Date; observedAt: Date } | null;
  // When the agent's newest live run started, in any project. A self-report is not a run: it can outlive one.
  liveRunStartedAt?: Date | null;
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
  return age >= -REPORTED_ACTIVITY_MAX_SKEW_MS && age < ttlMs;
}

function firstOf(list: ActivityEntityRef[] | undefined): ActivityEntityRef | undefined {
  return list && list.length > 0 ? list[0] : undefined;
}

const waitsOnHuman = (activity: ResolvedActivity) => activity.activity === "waiting" && activity.wait?.on === "human";

export function resolveActivity({ limit, liveRunStartedAt, ...input }: ResolveActivityInput): ResolvedActivity {
  const resolved = resolveWork(input);
  // The limit comes last: it moves an agent that cannot run to the idle zone, and leaves every other one alone.
  if (!limit || waitsOnHuman(resolved)) return resolved;
  // Near its limit, a run that is going goes on. Used up, only a run that started after the reading shows that
  // the provider lets the agent run again: readings arrive when a run ends, so that run has sent none yet.
  if (liveRunStartedAt && (limit.state === "near" || liveRunStartedAt > limit.observedAt)) return resolved;
  // A fresh self-report can hide a wait for a person for as long as it lasts, and this agent cannot renew it.
  const lifecycle = resolveLifecycle(input.lifecycle);
  if (waitsOnHuman(lifecycle)) return lifecycle;
  // No `entity`: the work is kept, not done, so the details name it as related work.
  const relatedEntity = resolved.entity ?? resolved.relatedEntity ?? lifecycle.entity;
  return {
    activity: "idle",
    source: "lifecycle",
    limit: { state: limit.state, resetsAt: limit.resetsAt.toISOString() },
    ...(relatedEntity ? { relatedEntity } : {}),
  };
}

function resolveWork({
  lifecycle,
  reported,
  now = new Date(),
  ttlMs = REPORTED_ACTIVITY_TTL_MS,
}: Omit<ResolveActivityInput, "limit" | "liveRunStartedAt">): ResolvedActivity {
  if (isReportFresh(reported, now, ttlMs)) {
    const result: ResolvedActivity = { activity: reported.activity, source: "reported" };
    if (reported.reason) result.reason = reported.reason;
    if (reported.activity === "waiting") {
      result.wait = { on: reported.waitingOn ?? "machine" };
    }
    const entity = entityFor(reported.activity, lifecycle);
    if (entity) result.entity = entity;
    else if (reported.activity !== "idle") {
      const related = resolveLifecycle(lifecycle).entity;
      if (related) result.relatedEntity = related;
    }
    return result;
  }
  return resolveLifecycle(lifecycle);
}

function resolveLifecycle(lifecycle: AgentLifecycleSignals): ResolvedActivity {
  const working = lifecycle.workingTasks ?? [];
  if (working.length > 0) {
    // Human waits first: they need someone to act.
    const waits = [...(lifecycle.waitingOnHuman ?? []), ...(lifecycle.waitingOnMachine ?? [])];
    const agentWait = waits.find((w) => !w.entity);
    const taskWaits = working.map((t) => waits.find((w) => w.entity?.uuid === t.uuid));
    // Waiting only when nothing is left to work on.
    if (agentWait) {
      return { activity: "waiting", source: "lifecycle", wait: agentWait, entity: working[0] };
    }
    if (taskWaits.every(Boolean)) {
      const wait = taskWaits.find((w) => w!.on === "human") ?? taskWaits[0]!;
      return { activity: "waiting", source: "lifecycle", wait, entity: wait.entity };
    }
    const free = working[taskWaits.findIndex((w) => !w)];
    return { activity: "working", source: "lifecycle", entity: free };
  }
  const researching = firstOf(lifecycle.researching);
  if (researching) return { activity: "researching", source: "lifecycle", entity: researching };
  const activeWork = firstOf(lifecycle.activeWork);
  if (activeWork) return { activity: "working", source: "lifecycle", entity: activeWork };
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
  const matching = key ? (lifecycle[key] as ActivityEntityRef[] | undefined)?.[0] : undefined;
  return matching ?? (activity === "working" ? firstOf(lifecycle.activeWork) : undefined);
}
