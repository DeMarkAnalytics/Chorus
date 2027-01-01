// When a stopped agent no longer needs a person: pure rules for the execution items of the Pending list.
// When a rule can't tell, the stop counts as open.

import { normalizeWakeError } from "@/lib/daemon-wake-error";
import { executionSessionId, parseSessionAnchor } from "@/lib/session-anchor";

/** `interruptedReason` that the server sets on the `resume` turn of a wake that the agent never started. */
export const WAKE_NOT_STARTED = "wake_not_started";

/** A run and its failed turn are reported separately, so one crash has two times. */
export const SAME_STOP_WINDOW_MS = 2 * 60_000;

/** The daemon reports the failed turn and then its run, right after each other. A resume takes longer. */
const SAME_REPORT_MS = 5_000;

export interface AgentRun {
  uuid: string;
  agentUuid: string;
  connectionUuid: string;
  entityType: string;
  entityUuid: string;
  sessionId: string;
  directIdeaUuid: string | null;
  status: string;
  startedAt: Date | null;
  updatedAt: Date;
}

export interface FailedTurn {
  executionUuid: string | null;
  admissionConnectionUuid: string | null;
  wakeTargetConnectionUuid: string | null;
  wakeError: unknown;
  endedAt: Date | null;
  createdAt: Date;
  session: { agentUuid: string; sessionId: string; directIdeaUuid: string | null; originConnectionUuid: string | null };
}

export interface Assignment {
  assigneeType: string | null;
  assigneeUuid: string | null;
  assignedAt: Date | null;
}

export const turnStoppedAt = (turn: Pick<FailedTurn, "endedAt" | "createdAt">): Date => turn.endedAt ?? turn.createdAt;

/**
 * Whether the run is work the agent took up after the stop. `updatedAt` alone never proves it:
 * snapshots and disconnects also touch older runs.
 */
export function isNewerRun(run: Pick<AgentRun, "status" | "startedAt" | "updatedAt">, stop: Date): boolean {
  // `startedAt` is the agent's clock. Checking both keeps two stops from hiding each other.
  if (run.updatedAt <= stop) return false;
  return run.status === "queued" || (run.startedAt !== null && run.startedAt > stop);
}

/** Whether the run's last change is part of the stop. Both times are the server's, so the agent's clock doesn't matter. */
const changedWithStop = (run: Pick<AgentRun, "updatedAt">, stop: Date): boolean =>
  Math.abs(run.updatedAt.getTime() - stop.getTime()) <= SAME_REPORT_MS;

/** The task, proposal or idea a conversation is about; null when it was started by hand or by a swarm. */
export function conversationTarget(session: Pick<FailedTurn["session"], "sessionId" | "directIdeaUuid">): { kind: "idea" | "entity"; entityType: string; entityUuid: string } | null {
  const anchor = parseSessionAnchor(session.sessionId, session.directIdeaUuid);
  if (anchor.kind === "adhoc" || anchor.kind === "swarm") return null;
  if (anchor.kind === "idea") return { kind: "idea", entityType: "idea", entityUuid: anchor.sessionId };
  return { kind: "entity", entityType: anchor.entityType, entityUuid: anchor.entityUuid };
}

/** Another run of the same agent on the same item, taken up after this one stopped. */
export function runContinuesRun(run: AgentRun, stopped: AgentRun): boolean {
  return run.uuid !== stopped.uuid && run.agentUuid === stopped.agentUuid
    && run.entityType === stopped.entityType && run.entityUuid === stopped.entityUuid
    && isNewerRun(run, stopped.updatedAt);
}

/**
 * A run that continues the conversation of a failed turn. The turn's own run counts once it was resumed.
 * `wokenRuns`: the runs whose `resume` turn the agent hasn't started.
 */
export function runContinuesTurn(run: AgentRun, turn: FailedTurn, wokenRuns: ReadonlySet<string>): boolean {
  const stop = turnStoppedAt(turn);
  if (run.agentUuid !== turn.session.agentUuid || !isNewerRun(run, stop)) return false;
  // A wake that failed during setup ends its run without interrupting it.
  if (run.status === "ended" && changedWithStop(run, stop)) return false;
  if (run.uuid === turn.executionUuid) return true;
  const target = conversationTarget(turn.session);
  if (!target) return false;
  // A wake elsewhere in the idea is no work on it yet: it would cancel a wake kept for this conversation.
  if (target.kind === "idea" && wokenRuns.has(run.uuid)) return false;
  if (target.kind === "idea" && run.directIdeaUuid === target.entityUuid) return true;
  return run.entityType === target.entityType && run.entityUuid === target.entityUuid;
}

/**
 * The interrupted run that a failed turn belongs to. Older turns have no stored link: for those it is
 * the closest interrupted run of the same agent, connection and conversation.
 */
export function interruptedRunOf<R extends AgentRun>(turn: FailedTurn, interrupted: readonly R[]): R | undefined {
  if (turn.executionUuid) return interrupted.find((run) => run.uuid === turn.executionUuid);
  const { session } = turn;
  const connectionUuid = turn.admissionConnectionUuid ?? turn.wakeTargetConnectionUuid ?? session.originConnectionUuid;
  const lane = executionSessionId(session.sessionId);
  const distance = (run: R) => Math.abs(run.updatedAt.getTime() - turnStoppedAt(turn).getTime());
  return interrupted
    .filter((run) => run.agentUuid === session.agentUuid && run.connectionUuid === connectionUuid && run.sessionId === lane
      && (lane !== "" || run.directIdeaUuid === session.directIdeaUuid) && distance(run) <= SAME_STOP_WINDOW_MS)
    .sort((a, b) => distance(a) - distance(b))[0];
}

/** The agent's error text for one stop of a run; undefined when no failed turn belongs to that stop. */
export function runErrorText(run: AgentRun, turns: readonly FailedTurn[], interrupted: readonly AgentRun[]): string | undefined {
  const own = turns
    .filter((turn) => {
      const at = turnStoppedAt(turn);
      // A run that started after the turn ended was resumed, so this is a later stop.
      return Math.abs(run.updatedAt.getTime() - at.getTime()) <= SAME_STOP_WINDOW_MS
        && (changedWithStop(run, at) || !(run.startedAt && run.startedAt > at))
        && interruptedRunOf(turn, interrupted)?.uuid === run.uuid;
    })
    .sort((a, b) => turnStoppedAt(b).getTime() - turnStoppedAt(a).getTime())[0];
  return own && wakeErrorText(own.wakeError);
}

/** Cleaned of secrets when stored; undefined for a value that isn't a wake error. */
export const wakeErrorText = (wakeError: unknown): string | undefined => normalizeWakeError(wakeError)?.message;

/**
 * Whether the item went to someone else after the stop. An older assignment proves nothing, because
 * agents also work on items that were never theirs.
 */
export function isGivenAway(
  item: Assignment | undefined, agentUuid: string, stop: Date, agentOfInstance: ReadonlyMap<string, string>,
): boolean {
  if (!item?.assignedAt || item.assignedAt <= stop || !item.assigneeType || !item.assigneeUuid) return false;
  if (item.assigneeType !== "agent_instance") return item.assigneeType !== "agent" || item.assigneeUuid !== agentUuid;
  const assignee = agentOfInstance.get(item.assigneeUuid);
  return assignee !== undefined && assignee !== agentUuid;
}

/** Where the wake of a stop goes. */
export interface WakeTarget {
  agentUuid: string;
  connectionUuid: string | null;
  /** `DaemonSession.sessionId` of the conversation that stopped. */
  conversation: string;
  entityType: string;
  entityUuid: string;
  /** Null for a failed turn. */
  runUuid: string | null;
  /** A failed turn of a conversation that was started in a terminal. */
  adhoc: boolean;
}

export const runWakeTarget = (run: AgentRun): WakeTarget => ({
  agentUuid: run.agentUuid, connectionUuid: run.connectionUuid,
  conversation: run.sessionId || run.directIdeaUuid || run.entityUuid,
  entityType: run.entityType, entityUuid: run.entityUuid, runUuid: run.uuid, adhoc: false,
});

export function turnWakeTarget({ session }: Pick<FailedTurn, "session">): WakeTarget {
  const target = conversationTarget(session);
  return {
    agentUuid: session.agentUuid, connectionUuid: session.originConnectionUuid, conversation: session.sessionId,
    entityType: target?.entityType ?? "", entityUuid: target?.entityUuid ?? "", runUuid: null, adhoc: target === null,
  };
}
