// Sends a stopped agent back to work in the conversation that stopped: the body of POST /api/daemon/resume,
// and the same for a wake from the Pending list.

import { prisma } from "@/lib/prisma";
import { RESUME_TURN_CLIENT_TYPES, dispatchControl, type ControlEntityType } from "@/services/daemon-control.service";
import {
  isConnectionLive, publishExecutionChange, restoreInterruptedExecution, resumeExecution, type ResumeExecutionResult,
} from "@/services/daemon-execution.service";
import { createResumeTurn } from "@/services/daemon-session.service";
import { resolveResourceOrchestrator } from "@/services/orchestrator.service";

export interface ResumeRunParams {
  companyUuid: string;
  agentUuid: string;
  connectionUuid: string;
  entityType: ControlEntityType;
  entityUuid: string;
  sessionId?: string;
  /**
   * From the Pending list: the start time to write, and the uuid of the turn, which every client then gets.
   * When the turn can't be created, the caller puts the run back.
   */
  wake?: { startedAt: Date; turnUuid: string };
}

export type ResumeRunResult =
  | { ok: true }
  | { ok: false; reason: "offline" }
  | { ok: false; reason: "no_turn" }
  | Extract<ResumeExecutionResult, { ok: false }>;

/** Continues an interrupted run. The caller has checked that the actor may control the connection. */
export async function resumeInterruptedRun(params: ResumeRunParams): Promise<ResumeRunResult> {
  const { companyUuid, agentUuid, connectionUuid, entityType, entityUuid, sessionId = "", wake } = params;
  // The command is a transient event. For an offline daemon it would be lost, and the row, by then `running`,
  // would be hidden with its connection.
  if (!(await isConnectionLive(companyUuid, connectionUuid))) return { ok: false, reason: "offline" };

  const orchestrator = await resolveResourceOrchestrator(companyUuid, entityType, entityUuid);
  const result = await resumeExecution(
    companyUuid, connectionUuid, entityType, entityUuid, sessionId, ...(wake ? [wake.startedAt] : []),
  );
  if (!result.ok) return result;

  const execution = await prisma.daemonExecution?.findFirst({
    where: { companyUuid, connectionUuid, entityType, entityUuid, sessionId },
    select: { uuid: true, directIdeaUuid: true, sessionId: true },
  });
  const session = await prisma.daemonSession?.findFirst({
    where: { companyUuid, agentUuid, sessionId: execution?.sessionId || execution?.directIdeaUuid || entityUuid },
    select: { uuid: true, runtimeCwd: true },
  });
  const connection = await prisma.daemonConnection?.findFirst({
    where: { companyUuid, uuid: connectionUuid },
    select: { clientType: true },
  });

  // A client that admits every run by turn (Hermes) would take another pending turn of the session if it got
  // none, so for it nothing is sent without a turn.
  const byTurn = !!connection && RESUME_TURN_CLIENT_TYPES.has(connection.clientType);
  let turnUuid: string | undefined;
  if (byTurn || wake) {
    try {
      if (!session?.uuid || !execution?.uuid) throw new Error("no session to resume");
      turnUuid = (await createResumeTurn({
        sessionUuid: session.uuid,
        executionUuid: execution.uuid,
        resumedFrom: result.resumedFrom,
        ...(wake ? { uuid: wake.turnUuid } : {}),
      })).uuid;
    } catch {
      if (!wake) {
        await restoreInterruptedExecution(companyUuid, connectionUuid, entityType, entityUuid, result.resumedFrom, sessionId);
        await publishExecutionChange(companyUuid, connectionUuid);
      }
      return { ok: false, reason: "no_turn" };
    }
  }

  // The daemon chooses its "continue" text by `resumeReason`.
  dispatchControl({
    companyUuid,
    targetConnectionUuid: connectionUuid,
    command: "resume",
    entityType,
    entityUuid,
    sessionId: execution?.sessionId ?? "",
    resumeReason: result.resumedFrom,
    orchestrator,
    ...(byTurn && turnUuid ? { turnUuid } : {}),
    ...(session?.runtimeCwd ? { runtimeCwd: session.runtimeCwd } : {}),
  });
  await publishExecutionChange(companyUuid, connectionUuid);
  return { ok: true };
}

/** Continues the conversation of a failed turn. It has no interrupted run to change. */
export async function resumeFailedConversation(params: {
  companyUuid: string;
  connectionUuid: string;
  session: { uuid: string; runtimeCwd: string | null };
  entityType: ControlEntityType;
  entityUuid: string;
  /** Of a task or review conversation, else empty. */
  sessionId: string;
  turnUuid: string;
}): Promise<void> {
  const { companyUuid, connectionUuid, session, entityType, entityUuid, sessionId, turnUuid } = params;
  const orchestrator = await resolveResourceOrchestrator(companyUuid, entityType, entityUuid);
  await createResumeTurn({ sessionUuid: session.uuid, resumedFrom: "crash", uuid: turnUuid });
  dispatchControl({
    companyUuid,
    targetConnectionUuid: connectionUuid,
    command: "resume",
    entityType,
    entityUuid,
    sessionId,
    resumeReason: "crash",
    orchestrator,
    ...(session.runtimeCwd ? { runtimeCwd: session.runtimeCwd } : {}),
  });
}
