// src/services/session.service.ts
// Agent Session Service Layer — sub-session management (swarm mode observability)
// UUID-Based Architecture: All operations use UUIDs

import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { eventBus } from "@/lib/event-bus";
import { claimTask } from "@/services/task.service";
import { isSessionStale, isTurnRunning } from "@/lib/agent-busy-time";
import { CLI_SESSION_TRIGGER } from "@/services/daemon-cli-lease";
import { resolveSessionProjects } from "@/services/turn-project.service";
import { openSessionInterval, closeSessionIntervals } from "@/services/session-interval.service";
import { tryLockLiveAgent } from "@/services/task-owner-change";
import {
  isAgentActivity,
  isWaitingOn,
  REPORTED_ACTIVITY_MAX_SKEW_MS,
  REPORTED_ACTIVITY_REASON_MAX,
  REPORTED_ACTIVITY_TTL_MS,
  type AgentActivity,
  type ReportedActivity,
  type WaitingOn,
} from "@/lib/agent-activity";

// ===== Type Definitions =====

export interface SessionCreateParams {
  companyUuid: string;
  agentUuid: string;
  name: string;
  description?: string | null;
}

export interface SessionCheckinInfo {
  taskUuid: string;
  checkinAt: string;
  checkoutAt: string | null;
}

export interface SessionResponse {
  uuid: string;
  agentUuid: string;
  name: string;
  description: string | null;
  status: string;
  lastActiveAt: string;
  createdAt: string;
  updatedAt: string;
  checkins: SessionCheckinInfo[];
}

export interface TaskSessionInfo {
  sessionUuid: string;
  sessionName: string;
  agentUuid: string;
  agentName: string;
  checkinAt: string;
}

// ===== Staleness Primitives =====

// A session is "fresh" if its lastActiveAt is within this window.
// Default-list reads (UI) hide stale active sessions; audit-trail reads
// (MCP listAgentSessions, getSession) ignore this filter.
export const SESSION_STALE_THRESHOLD_MS = 60 * 60 * 1000;

// Where-clause fragment matching active+fresh sessions.
export function freshSessionWhereClause(now = new Date()) {
  return {
    status: "active",
    lastActiveAt: { gt: new Date(now.getTime() - SESSION_STALE_THRESHOLD_MS) },
  };
}

// Records activity, and what `report` adds; skips closed rows. After a gap longer than the stale threshold, the
// open interval ends at its stale cutoff and a new one starts now, so the gap is not busy time.
async function touchLastActiveAt(
  session: { uuid: string; companyUuid: string; agentUuid: string },
  report?: (now: Date) => ReportedActivityColumns
): Promise<void> {
  const { uuid: sessionUuid, companyUuid, agentUuid } = session;
  await prisma.$transaction(async (tx) => {
    // The agent before the session, as in closeSession: its deletion must not miss an interval opened here.
    if (!(await tryLockLiveAgent(tx, companyUuid, agentUuid))) return;
    // FOR UPDATE: of two calls after a gap, the second sees the first one's lastActiveAt.
    const [locked] = await tx.$queryRaw<Array<{ status: string; lastActiveAt: Date }>>`
      SELECT "status", "lastActiveAt" FROM "AgentSession" WHERE "uuid" = ${sessionUuid} FOR UPDATE`;
    if (!locked || locked.status === "closed") return;

    const now = new Date();
    if (isSessionStale(locked.lastActiveAt, now, SESSION_STALE_THRESHOLD_MS)) {
      const staleCutoff = new Date(locked.lastActiveAt.getTime() + SESSION_STALE_THRESHOLD_MS);
      await closeSessionIntervals(tx, sessionUuid, staleCutoff);
      await openSessionInterval(tx, { companyUuid, agentUuid, sessionUuid, startedAt: now });
    }
    await tx.agentSession.update({ where: { uuid: sessionUuid }, data: { lastActiveAt: now, ...report?.(now) } });
  });
}

// ===== Internal Helper Functions =====

function formatSessionResponse(
  session: {
    uuid: string;
    agentUuid: string;
    name: string;
    description: string | null;
    status: string;
    lastActiveAt: Date;
    createdAt: Date;
    updatedAt: Date;
    taskCheckins?: Array<{
      taskUuid: string;
      checkinAt: Date;
      checkoutAt: Date | null;
    }>;
  }
): SessionResponse {
  return {
    uuid: session.uuid,
    agentUuid: session.agentUuid,
    name: session.name,
    description: session.description,
    status: session.status,
    lastActiveAt: session.lastActiveAt.toISOString(),
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
    checkins: (session.taskCheckins || []).map((c) => ({
      taskUuid: c.taskUuid,
      checkinAt: c.checkinAt.toISOString(),
      checkoutAt: c.checkoutAt?.toISOString() ?? null,
    })),
  };
}

// ===== Service Methods =====

// Create Session
export async function createSession(params: SessionCreateParams): Promise<SessionResponse> {
  const session = await prisma.$transaction(async (tx) => {
    const created = await tx.agentSession.create({
      data: {
        companyUuid: params.companyUuid,
        agentUuid: params.agentUuid,
        name: params.name,
        description: params.description ?? null,
        status: "active",
      },
    });
    await openSessionInterval(tx, {
      companyUuid: created.companyUuid,
      agentUuid: created.agentUuid,
      sessionUuid: created.uuid,
      startedAt: created.createdAt,
    });
    return created;
  });

  return formatSessionResponse(session);
}

// Get Session details (including active checkins). Audit-trail read — does NOT
// apply the staleness filter, and does not count as activity.
// `agent` limits a lookup, list, close or reopen to sessions of matching agents. Callers acting for a user pass
// manageableAgents(auth); MCP tools omit it on lookups to tell another agent's session from an unknown one.
export async function getSession(
  companyUuid: string,
  sessionUuid: string,
  agent?: Prisma.AgentWhereInput
): Promise<SessionResponse | null> {
  const session = await prisma.agentSession.findFirst({
    where: { uuid: sessionUuid, companyUuid, agent },
    include: {
      taskCheckins: {
        where: { checkoutAt: null },
        select: { taskUuid: true, checkinAt: true, checkoutAt: true },
      },
    },
  });

  if (!session) return null;

  return formatSessionResponse(session);
}

// Owner and status only, for callers that do not need the checkins.
export async function getSessionOwnership(
  companyUuid: string,
  sessionUuid: string,
  agent?: Prisma.AgentWhereInput
): Promise<{ agentUuid: string; status: string } | null> {
  return prisma.agentSession.findFirst({
    where: { uuid: sessionUuid, companyUuid, agent },
    select: { agentUuid: true, status: true },
  });
}

// List Agent's Sessions — unfiltered MCP/audit-trail entry point. Returns
// every session for the agent regardless of staleness; status filter is
// optional and exact-match.
export async function listAgentSessions(
  companyUuid: string,
  agentUuid: string,
  status?: string
): Promise<SessionResponse[]> {
  const sessions = await prisma.agentSession.findMany({
    where: {
      companyUuid,
      agentUuid,
      ...(status && { status }),
    },
    include: {
      taskCheckins: {
        where: { checkoutAt: null },
        select: { taskUuid: true, checkinAt: true, checkoutAt: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return sessions.map(formatSessionResponse);
}

// List Agent's Sessions for the Settings UI — filtered to active+fresh only.
export async function listAgentSessionsForUI(
  companyUuid: string,
  agentUuid: string,
  agent: Prisma.AgentWhereInput
): Promise<SessionResponse[]> {
  const sessions = await prisma.agentSession.findMany({
    where: {
      companyUuid,
      agentUuid,
      agent,
      ...freshSessionWhereClause(),
    },
    include: {
      taskCheckins: {
        where: { checkoutAt: null },
        select: { taskUuid: true, checkinAt: true, checkoutAt: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return sessions.map(formatSessionResponse);
}

// Close Session: checks out all checkins, flips to closed and stamps lastActiveAt in one
// transaction; closing an already-closed session is a no-op.
export async function closeSession(
  companyUuid: string,
  sessionUuid: string,
  agent: Prisma.AgentWhereInput
): Promise<SessionResponse> {
  const session = await prisma.agentSession.findFirst({
    where: { uuid: sessionUuid, companyUuid, agent },
  });

  if (!session) throw new Error("Session not found");

  const closeInclude = {
    taskCheckins: { select: { taskUuid: true, checkinAt: true, checkoutAt: true } },
  } as const;
  // FOR UPDATE serializes close and reopen on this row, so the status read here stays true
  // through the checkout, the flip and the interval close; an already-closed session is a no-op.
  const { updated, activeCheckins } = await prisma.$transaction(async (tx) => {
    // The agent before the session, as the agent's deletion takes them: the deletion waits for this close, or this
    // close waits and then finds the session gone with its agent.
    if (!(await tryLockLiveAgent(tx, companyUuid, session.agentUuid))) throw new Error("Session not found");
    const [prior] = await tx.$queryRaw<Array<{ status: string; lastActiveAt: Date }>>`
      SELECT "status", "lastActiveAt" FROM "AgentSession" WHERE "uuid" = ${sessionUuid} FOR UPDATE`;
    if (!prior) throw new Error("Session not found");
    if (prior.status === "closed") {
      const row = await tx.agentSession.findUniqueOrThrow({ where: { uuid: sessionUuid, agent }, include: closeInclude });
      return { updated: row, activeCheckins: [] };
    }
    const checkins = await tx.sessionTaskCheckin.findMany({
      where: { sessionUuid, checkoutAt: null },
      select: { task: { select: { uuid: true, projectUuid: true } } },
    });
    await tx.sessionTaskCheckin.updateMany({
      where: { sessionUuid, checkoutAt: null },
      data: { checkoutAt: new Date() },
    });
    const closed = await tx.agentSession.update({
      where: { uuid: sessionUuid, status: prior.status, agent },
      data: { status: "closed", lastActiveAt: new Date() },
      include: closeInclude,
    });
    // A stale session's interval ends at its stale cutoff, not at the close.
    const intervalEnd = Math.min(
      closed.lastActiveAt.getTime(),
      prior.lastActiveAt.getTime() + SESSION_STALE_THRESHOLD_MS
    );
    await closeSessionIntervals(tx, sessionUuid, new Date(intervalEnd));
    return { updated: closed, activeCheckins: checkins };
  });

  for (const checkin of activeCheckins) {
    eventBus.emitChange({ companyUuid: session.companyUuid, projectUuid: checkin.task.projectUuid, entityType: "task", entityUuid: checkin.task.uuid, action: "updated" });
  }

  return formatSessionResponse(updated);
}

// Session checkin to Task
export async function sessionCheckinToTask(
  companyUuid: string,
  sessionUuid: string,
  taskUuid: string
): Promise<SessionCheckinInfo> {
  // Verify session exists and belongs to this company
  const session = await prisma.agentSession.findFirst({
    where: { uuid: sessionUuid, companyUuid, status: "active" },
  });
  if (!session) throw new Error("Session not found or not active");

  // Verify task exists and belongs to this company
  const task = await prisma.task.findFirst({
    where: { uuid: taskUuid, companyUuid },
  });
  if (!task) throw new Error("Task not found");

  // Auto-claim: if task has no assignee, claim it for the session's agent
  if (!task.assigneeUuid) {
    try {
      await claimTask({
        taskUuid,
        companyUuid,
        assigneeType: "agent",
        assigneeUuid: session.agentUuid,
      });
    } catch {
      // Claim may fail if task was concurrently claimed — safe to ignore
    }
  }

  // Upsert: reactivate if already exists
  const checkin = await prisma.sessionTaskCheckin.upsert({
    where: {
      sessionUuid_taskUuid: { sessionUuid, taskUuid },
    },
    create: { sessionUuid, taskUuid },
    update: { checkoutAt: null, checkinAt: new Date() },
  });

  await touchLastActiveAt(session);

  eventBus.emitChange({ companyUuid, projectUuid: task.projectUuid, entityType: "task", entityUuid: taskUuid, action: "updated" });

  return {
    taskUuid: checkin.taskUuid,
    checkinAt: checkin.checkinAt.toISOString(),
    checkoutAt: checkin.checkoutAt?.toISOString() ?? null,
  };
}

// Session checkout from Task
export async function sessionCheckoutFromTask(
  companyUuid: string,
  sessionUuid: string,
  taskUuid: string
): Promise<void> {
  // Verify session belongs to this company
  const session = await prisma.agentSession.findFirst({
    where: { uuid: sessionUuid, companyUuid },
  });
  if (!session) throw new Error("Session not found");

  const task = await prisma.task.findFirst({
    where: { uuid: taskUuid, companyUuid },
    select: { projectUuid: true },
  });

  await prisma.sessionTaskCheckin.updateMany({
    where: { sessionUuid, taskUuid, checkoutAt: null },
    data: { checkoutAt: new Date() },
  });

  await touchLastActiveAt(session);

  if (task) {
    eventBus.emitChange({ companyUuid, projectUuid: task.projectUuid, entityType: "task", entityUuid: taskUuid, action: "updated" });
  }
}

// Get all active+fresh Sessions for a Task
export async function getSessionsForTask(
  companyUuid: string,
  taskUuid: string
): Promise<TaskSessionInfo[]> {
  const checkins = await prisma.sessionTaskCheckin.findMany({
    where: {
      taskUuid,
      checkoutAt: null,
      session: { companyUuid, ...freshSessionWhereClause() },
    },
    include: {
      session: {
        select: {
          uuid: true,
          name: true,
          agentUuid: true,
          agent: { select: { name: true } },
        },
      },
    },
  });

  return checkins.map((c) => ({
    sessionUuid: c.session.uuid,
    sessionName: c.session.name,
    agentUuid: c.session.agentUuid,
    agentName: c.session.agent.name,
    checkinAt: c.checkinAt.toISOString(),
  }));
}

export interface ReportedActivityInput {
  activity: AgentActivity;
  waitingOn?: WaitingOn | null;
  reason?: string | null;
}

type ReportedActivityColumns = Pick<
  Prisma.AgentSessionUpdateInput,
  "reportedActivity" | "reportedWaitingOn" | "reportedActivityReason" | "reportedActivityAt"
>;

const CLEARED_REPORT: ReportedActivityColumns = {
  reportedActivity: null,
  reportedWaitingOn: null,
  reportedActivityReason: null,
  reportedActivityAt: null,
};

// Heartbeat: records activity on the session. `reported` is saved with it; `null` clears the last report.
export async function heartbeatSession(
  companyUuid: string,
  sessionUuid: string,
  reported?: ReportedActivityInput | null
): Promise<void> {
  const session = await prisma.agentSession.findFirst({
    where: { uuid: sessionUuid, companyUuid },
    select: { uuid: true, companyUuid: true, agentUuid: true },
  });
  if (!session) throw new Error("Session not found");

  await touchLastActiveAt(session, (now) => {
    if (reported === undefined) return {};
    if (reported === null) return CLEARED_REPORT;
    return {
      reportedActivity: reported.activity,
      reportedWaitingOn: reported.activity === "waiting" ? reported.waitingOn ?? null : null,
      reportedActivityReason: reported.reason?.slice(0, REPORTED_ACTIVITY_REASON_MAX) || null,
      reportedActivityAt: now,
    };
  });
}

// Newest fresh self-report per agent, across its active sessions.
export async function getReportedActivitiesForAgents(
  companyUuid: string,
  agentUuids: string[],
  now: Date = new Date()
): Promise<Map<string, ReportedActivity>> {
  const result = new Map<string, ReportedActivity>();
  if (agentUuids.length === 0) return result;

  const rows = await prisma.agentSession.findMany({
    where: {
      companyUuid,
      agentUuid: { in: agentUuids },
      status: "active",
      reportedActivityAt: {
        gt: new Date(now.getTime() - REPORTED_ACTIVITY_TTL_MS),
        lte: new Date(now.getTime() + REPORTED_ACTIVITY_MAX_SKEW_MS),
      },
    },
    select: {
      agentUuid: true,
      reportedActivity: true,
      reportedWaitingOn: true,
      reportedActivityReason: true,
      reportedActivityAt: true,
    },
    orderBy: { reportedActivityAt: "desc" },
  });

  for (const row of rows) {
    if (result.has(row.agentUuid) || !row.reportedActivityAt) continue;
    if (!isAgentActivity(row.reportedActivity)) continue;
    result.set(row.agentUuid, {
      activity: row.reportedActivity,
      waitingOn: isWaitingOn(row.reportedWaitingOn) ? row.reportedWaitingOn : null,
      reason: row.reportedActivityReason,
      reportedAt: row.reportedActivityAt,
    });
  }
  return result;
}

// Reopen a closed Session (closed -> active). Atomic single-statement: flips
// status and refreshes lastActiveAt in one update so a concurrent closeSession
// can't observe a half-applied "active row with stale timestamp" or, worse,
// flip us back to closed between our two writes.
export async function reopenSession(
  companyUuid: string,
  sessionUuid: string,
  agent: Prisma.AgentWhereInput
): Promise<SessionResponse> {
  const session = await prisma.agentSession.findFirst({
    where: { uuid: sessionUuid, companyUuid, agent },
  });

  if (!session) throw new Error("Session not found");
  if (session.status !== "closed") throw new Error("Only closed sessions can be reopened");

  const updated = await prisma.$transaction(async (tx) => {
    // The status guard makes a concurrent reopen that loses the race fail (P2025) instead of opening a second interval.
    const reopened = await tx.agentSession.update({
      where: { uuid: sessionUuid, status: "closed", agent },
      data: { status: "active", lastActiveAt: new Date(), ...CLEARED_REPORT },
      include: {
        taskCheckins: {
          where: { checkoutAt: null },
          select: { taskUuid: true, checkinAt: true, checkoutAt: true },
        },
      },
    });
    await openSessionInterval(tx, {
      companyUuid: reopened.companyUuid,
      agentUuid: reopened.agentUuid,
      sessionUuid,
      startedAt: reopened.lastActiveAt,
    });
    return reopened;
  }).catch((err: unknown) => {
    if ((err as { code?: string })?.code === "P2025") throw new Error("Only closed sessions can be reopened");
    throw err;
  });

  return formatSessionResponse(updated);
}

// Batch get active+fresh worker counts for multiple tasks (1 groupBy query
// instead of N individual queries).
export async function batchGetWorkerCountsForTasks(
  companyUuid: string,
  taskUuids: string[],
  projectUuid?: string,
): Promise<Record<string, number>> {
  if (taskUuids.length === 0) return {};

  const checkins = await prisma.sessionTaskCheckin.groupBy({
    by: ["taskUuid"],
    where: {
      taskUuid: { in: taskUuids },
      ...(projectUuid && { task: { companyUuid, projectUuid } }),
      checkoutAt: null,
      session: { companyUuid, ...freshSessionWhereClause() },
    },
    _count: { taskUuid: true },
  });

  const result: Record<string, number> = {};
  for (const checkin of checkins) {
    result[checkin.taskUuid] = checkin._count.taskUuid;
  }
  return result;
}

// Get Session name (for Activity display)
export async function getSessionName(sessionUuid: string): Promise<string | null> {
  const session = await prisma.agentSession.findUnique({
    where: { uuid: sessionUuid },
    select: { name: true },
  });
  return session?.name ?? null;
}

// Distinct agents listed for the pixel scene: above its 20-seat capacity so it can count overflow.
export const ACTIVE_AGENT_LIMIT = 40;

/**
 * Get all active workers for a project's PixelCanvas.
 * Returns workers for up to ACTIVE_AGENT_LIMIT distinct agents; one agent may have several rows.
 *
 * Sources (merged, session-based workers listed first):
 * 1. Session-based: each unique active+fresh session with active checkins = one sub-agent worker
 * 2. Sessionless: agents with in_progress tasks that have NO active session checkin
 *    on those tasks = the main agent working directly (e.g. OpenClaw single-agent mode).
 *    Even if the same agent has sessions on other tasks, the main agent still counts
 *    as a separate worker when it works on tasks without delegating to a session.
 * 3. Daemon turns: running turns (same definition as the Agent dashboard busy %) whose
 *    session key maps to this project; one desk per (agent, entity), skipping work
 *    already shown by 1 or 2.
 */
export async function getActiveSessionsForProject(
  companyUuid: string,
  projectUuid: string
): Promise<TaskSessionInfo[]> {
  // 1. Session-based workers: each unique active+fresh session = one sub-agent worker
  const checkins = await prisma.sessionTaskCheckin.findMany({
    where: {
      checkoutAt: null,
      task: { projectUuid },
      session: { companyUuid, ...freshSessionWhereClause() },
    },
    include: {
      session: {
        select: {
          uuid: true,
          name: true,
          agentUuid: true,
          agent: { select: { name: true } },
        },
      },
    },
    orderBy: { checkinAt: "asc" },
  });

  // Deduplicate by session UUID, keep first checkin per session
  const seenSessions = new Set<string>();
  const shownWork = new Set<string>(); // `${agentUuid}:${entityUuid}` already on a desk
  const results: TaskSessionInfo[] = [];
  const listedAgents = new Set<string>();
  const full = () => listedAgents.size >= ACTIVE_AGENT_LIMIT;
  // Collect task UUIDs that have active session checkins
  const tasksWithCheckins = new Set<string>();
  for (const c of checkins) {
    tasksWithCheckins.add(c.taskUuid);
    shownWork.add(`${c.session.agentUuid}:${c.taskUuid}`);
    if (seenSessions.has(c.session.uuid)) continue;
    seenSessions.add(c.session.uuid);
    results.push({
      sessionUuid: c.session.uuid,
      sessionName: c.session.name,
      agentUuid: c.session.agentUuid,
      agentName: c.session.agent.name,
      checkinAt: c.checkinAt.toISOString(),
    });
    listedAgents.add(c.session.agentUuid);
    if (full()) return results;
  }

  // 2. Sessionless workers: agents doing in_progress tasks without a session
  //    (the main agent working directly, not via a sub-agent session). Include
  //    BOTH plain `agent` and `agent_instance` assignments: a directly-pinned
  //    instance task is still the same main agent working — its `assigneeUuid` is
  //    an AgentInstance.uuid, so we resolve it to the owning agent before dedup +
  //    name lookup (add-agent-instance-addressing — otherwise instance-pinned
  //    in_progress work silently vanishes from the active-workers display).
  const sessionlessTasks = await prisma.task.findMany({
    where: {
      projectUuid,
      companyUuid,
      status: "in_progress",
      assigneeType: { in: ["agent", "agent_instance"] },
      assigneeUuid: { not: null },
      // Exclude tasks that already have active session checkins
      ...(tasksWithCheckins.size > 0
        ? { uuid: { notIn: [...tasksWithCheckins] } }
        : {}),
    },
    select: {
      uuid: true,
      assigneeType: true,
      assigneeUuid: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: "asc" },
  });

  // Resolve each task's assignee to its canonical agent UUID. For `agent_instance`
  // the stored uuid is an AgentInstance.uuid → map it to its owning agent (one
  // batched query); a plain `agent` uuid is already the agent.
  const instanceUuids = sessionlessTasks
    .filter((t) => t.assigneeType === "agent_instance" && t.assigneeUuid)
    .map((t) => t.assigneeUuid!);
  const instanceToAgent = new Map<string, string>();
  if (instanceUuids.length > 0) {
    const instances = await prisma.agentInstance.findMany({
      where: { uuid: { in: instanceUuids }, companyUuid },
      select: { uuid: true, agentUuid: true },
    });
    for (const inst of instances) instanceToAgent.set(inst.uuid, inst.agentUuid);
  }
  const resolveTaskAgentUuid = (t: (typeof sessionlessTasks)[number]): string | null =>
    t.assigneeType === "agent_instance"
      ? t.assigneeUuid
        ? instanceToAgent.get(t.assigneeUuid) ?? null
        : null
      : t.assigneeUuid;

  // Deduplicate by RESOLVED agent UUID — one entry per "main agent" working directly
  // (two instances of the same agent collapse to one worker entry).
  for (const t of sessionlessTasks) {
    const a = resolveTaskAgentUuid(t);
    if (a) shownWork.add(`${a}:${t.uuid}`);
  }
  const seenDirectAgents = new Set<string>();
  const uniqueAgentTasks: Array<{ agentUuid: string; updatedAt: Date }> = [];
  const pendingAgents = new Set(listedAgents);
  for (const task of sessionlessTasks) {
    const agentUuid = resolveTaskAgentUuid(task);
    if (!agentUuid || seenDirectAgents.has(agentUuid)) continue;
    seenDirectAgents.add(agentUuid);
    uniqueAgentTasks.push({ agentUuid, updatedAt: task.updatedAt });
    pendingAgents.add(agentUuid);
    if (pendingAgents.size >= ACTIVE_AGENT_LIMIT) break;
  }

  if (uniqueAgentTasks.length > 0) {
    // Batch-fetch agent names by the RESOLVED agent uuids
    const agents = await prisma.agent.findMany({
      where: { uuid: { in: uniqueAgentTasks.map((t) => t.agentUuid) } },
      select: { uuid: true, name: true },
    });
    const agentMap = new Map(agents.map((a) => [a.uuid, a.name]));

    for (const task of uniqueAgentTasks) {
      const agentName = agentMap.get(task.agentUuid);
      if (!agentName) continue;
      results.push({
        sessionUuid: "",
        sessionName: agentName,
        agentUuid: task.agentUuid,
        agentName,
        checkinAt: task.updatedAt.toISOString(),
      });
      listedAgents.add(task.agentUuid);
    }
  }

  if (full()) return results;

  // 3. Daemon turns: where almost all agent work runs; they never check in to sessions.
  const now = new Date();
  const turns = await prisma.daemonSessionTurn.findMany({
    where: {
      status: "running",
      endedAt: null,
      startedAt: { not: null, lt: now },
      session: { companyUuid },
      // A cli_session turn counts only under a live lease (matches isTurnRunning).
      OR: [
        { trigger: { not: CLI_SESSION_TRIGGER } },
        { session: { cliLeaseExpiresAt: { gt: now } } },
      ],
    },
    select: {
      uuid: true,
      status: true,
      trigger: true,
      startedAt: true,
      endedAt: true,
      session: {
        select: {
          sessionId: true,
          directIdeaUuid: true,
          agentUuid: true,
          cliLeaseExpiresAt: true,
          agent: { select: { name: true } },
        },
      },
    },
    orderBy: { startedAt: "asc" },
  });
  const live = turns.filter((t) =>
    isTurnRunning({ ...t, cliLeaseExpiresAt: t.session.cliLeaseExpiresAt }, now)
  );
  if (live.length === 0) return results;

  const targets = await resolveSessionProjects(
    companyUuid,
    live.map((t) => ({ sessionId: t.session.sessionId, directIdeaUuid: t.session.directIdeaUuid }))
  );
  for (const t of live) {
    const target = targets.get(t.session.sessionId);
    if (!target || target.projectUuid !== projectUuid) continue;
    const key = `${t.session.agentUuid}:${target.entityUuid}`;
    if (shownWork.has(key)) continue;
    if (full() && !listedAgents.has(t.session.agentUuid)) continue;
    shownWork.add(key);
    results.push({
      sessionUuid: "",
      sessionName: `${t.session.agent.name}: ${target.title}`,
      agentUuid: t.session.agentUuid,
      agentName: t.session.agent.name,
      checkinAt: t.startedAt!.toISOString(),
    });
    listedAgents.add(t.session.agentUuid);
  }
  return results;
}
