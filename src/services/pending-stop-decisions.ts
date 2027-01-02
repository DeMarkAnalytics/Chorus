// What people decided about stopped agents in the Pending list, and whether such an agent can be woken now.

import type { PendingStopDecision } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { executionSessionId } from "@/lib/session-anchor";
import { isEffectivelyOnline } from "@/services/daemon-connection.service";
import { RESUME_TURN_CLIENT_TYPES } from "@/services/daemon-control.service";
import type { WakeTarget } from "@/services/pending-stops";
import { PLAN_LIMIT_RETENTION_MS, latestPlanLimitSamples, planLimitResetsAt } from "@/services/plan-limit.service";

export type WakeState = "waiting" | "sending" | "sent" | "started" | "failed" | "cancelled";

/** Why a wake didn't work, as i18n keys. */
export const WAKE_ERROR = {
  notStarted: "pending.wakeError.notStarted",
  notStartedHour: "pending.wakeError.notStartedHour",
  notBackOnline: "pending.wakeError.notBackOnline",
  messageWaiting: "pending.wakeError.messageWaiting",
  terminalOpen: "pending.wakeError.terminalOpen",
  notSent: "pending.wakeError.notSent",
} as const;

/** Why an item has no Wake button, as i18n keys. */
export const WAKE_UNAVAILABLE = {
  notContinuable: "pending.wakeUnavailable.notContinuable",
  connectionRemoved: "pending.wakeUnavailable.connectionRemoved",
  fromSession: "pending.wakeUnavailable.fromSession",
} as const;

/** The decisions about these items, by `decisionId`. */
export async function loadDecisions(companyUuid: string, itemKeys: string[]): Promise<Map<string, PendingStopDecision>> {
  if (itemKeys.length === 0) return new Map();
  const rows = await prisma.pendingStopDecision.findMany({ where: { companyUuid, itemKey: { in: itemKeys } } });
  return new Map(rows.map((row) => [decisionId(row.itemKey, row.itemVersion), row]));
}

export const decisionId = (itemKey: string, itemVersion: string) => `${itemKey}@${itemVersion}`;

/** The original stop time survives an attempted wake that never started. */
export function runStoppedAt(run: { updatedAt: Date }, decision?: Pick<PendingStopDecision, "stoppedAt">): Date {
  return decision?.stoppedAt ?? run.updatedAt;
}

/** Whether the list leaves the item out. A due wake shows only while its agent is offline. */
export function isHidden(decision: PendingStopDecision | undefined, agentOnline: boolean, now: Date): boolean {
  if (!decision) return false;
  if (decision.dismissedAt) return true;
  if (decision.wakeState === "waiting") return agentOnline || (decision.wakeAt !== null && decision.wakeAt > now);
  return decision.wakeState === "sending" || decision.wakeState === "sent" || decision.wakeState === "started";
}

export interface WakeFacts {
  session: { uuid: string; runtimeCwd: string | null; cliLeaseHolder: string | null; cliLeaseExpiresAt: Date | null } | null;
  online: boolean;
  /** Set while the agent is at its plan limit. */
  limitResetsAt: Date | null;
  /** Set when the agent can't be woken from the list at all. */
  unavailableReason: string | null;
}

/** The readings that say whether these agents are at a plan limit now. A reading counts until its reset, so they go back as far as they are kept. */
export const planLimitReadings = (companyUuid: string, agentUuids: string[], now: Date) =>
  latestPlanLimitSamples(companyUuid, agentUuids, now, new Date(now.getTime() - PLAN_LIMIT_RETENTION_MS));

/** Three queries for any number of targets. */
export async function loadWakeFacts<K>(companyUuid: string, targets: ReadonlyMap<K, WakeTarget>, now: Date): Promise<Map<K, WakeFacts>> {
  if (targets.size === 0) return new Map();
  const all = [...targets.values()];
  const agentUuids = [...new Set(all.map((target) => target.agentUuid))];
  const [sessions, connections, samples] = await Promise.all([
    prisma.daemonSession.findMany({
      where: { companyUuid, agentUuid: { in: agentUuids }, sessionId: { in: all.map((target) => target.conversation) } },
      select: {
        uuid: true, agentUuid: true, sessionId: true, continuable: true, runtimeCwd: true, cliLeaseHolder: true, cliLeaseExpiresAt: true,
      },
    }),
    prisma.daemonConnection.findMany({
      where: { companyUuid, uuid: { in: all.flatMap((target) => target.connectionUuid ?? []) } },
      select: { uuid: true, clientType: true, status: true, lastSeenAt: true },
    }),
    planLimitReadings(companyUuid, agentUuids, now),
  ]);
  const sessionOf = new Map(sessions.map((session) => [`${session.agentUuid}:${session.sessionId}`, session]));
  const connectionOf = new Map(connections.map((connection) => [connection.uuid, connection]));
  return new Map([...targets].map(([key, target]) => {
    const session = sessionOf.get(`${target.agentUuid}:${target.conversation}`);
    const connection = connectionOf.get(target.connectionUuid ?? "");
    return [key, {
      session: session ?? null,
      online: !!connection && isEffectivelyOnline(connection.status, connection.lastSeenAt, now.getTime()),
      limitResetsAt: connection ? planLimitResetsAt(samples, target.agentUuid, connection.clientType, now) : null,
      unavailableReason: unavailableReason(target, session, connection?.clientType),
    }];
  }));
}

function unavailableReason(target: WakeTarget, session: { continuable: boolean } | undefined, clientType: string | undefined): string | null {
  if (target.adhoc) return WAKE_UNAVAILABLE.fromSession;
  if (!session?.continuable || !target.connectionUuid) return WAKE_UNAVAILABLE.notContinuable;
  if (!clientType) return WAKE_UNAVAILABLE.connectionRemoved;
  if (target.runUuid) return null;
  // Hermes needs a run to resume, and the OpenClaw plugin ignores which conversation is meant.
  const ignoresConversation = clientType === "openclaw" && executionSessionId(target.conversation) !== "";
  return RESUME_TURN_CLIENT_TYPES.has(clientType) || ignoresConversation ? WAKE_UNAVAILABLE.fromSession : null;
}
