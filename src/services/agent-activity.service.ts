// Gathers Chorus lifecycle signals per agent and resolves each agent's pixel-workspace activity.

import { prisma } from "@/lib/prisma";
import { isTurnRunning } from "@/lib/agent-busy-time";
import {
  resolveActivity,
  type ActivityEntityRef,
  type AgentLifecycleSignals,
  type ResolvedActivity,
} from "@/lib/agent-activity";
import { freshSessionWhereClause, getReportedActivitiesForAgents } from "@/services/session.service";
import { STALE_THRESHOLD_MS } from "@/services/daemon-connection.service";
import { privateProjectMemberUuids } from "@/services/project-access.service";
import { CLI_SESSION_TRIGGER, DAEMON_OWNED_TURN, cliLeasedWhere, isCliLeased } from "@/services/daemon-cli-lease";
import { resolveSessionProjects } from "@/services/turn-project.service";

export interface WorkspaceAgent extends ResolvedActivity {
  key: string;
  name: string;
}

/** Presence is independent of work. An assignment by itself cannot keep a sprite online. */
export async function getProjectWorkspaceAgents(
  companyUuid: string,
  projectUuid: string,
  { now = new Date(), viewerUuid }: { now?: Date; viewerUuid?: string } = {},
): Promise<WorkspaceAgent[]> {
  const members = await privateProjectMemberUuids(companyUuid, projectUuid);
  const online = await prisma.agent.findMany({
    where: {
      companyUuid,
      ...(members === null ? {} : { ownerUuid: { in: members } }),
      OR: [
        { sessions: { some: { companyUuid, ...freshSessionWhereClause(now) } } },
        { daemonConnections: { some: {
          companyUuid,
          status: "online",
          lastSeenAt: { gte: new Date(now.getTime() - STALE_THRESHOLD_MS) },
        } } },
        { daemonSessions: { some: { companyUuid, ...cliLeasedWhere(now) } } },
      ],
    },
    select: { uuid: true, name: true, ownerUuid: true },
    orderBy: { uuid: "asc" },
  });
  const activities = await getAgentActivities(companyUuid, online.map((agent) => agent.uuid), { projectUuid, now });
  return online.map(({ uuid, name, ownerUuid }) => {
    const { reason, ...activity } = activities.get(uuid)!;
    // A heartbeat is agent-wide and carries no verified project context.
    // Only the owner can see its free text. State and wait category remain shared.
    return {
      key: uuid,
      name,
      ...activity,
      ...(reason && viewerUuid && ownerUuid === viewerUuid ? { reason } : {}),
    };
  });
}

const RESEARCH_TRIGGER = "research_requested";
// Claimed tasks count as work; in_progress first so it is the one shown.
const WORK_STATUS_ORDER = ["in_progress", "assigned", "to_verify"];

export interface AgentActivityQuery {
  // Limit lifecycle signals to one project; reports are agent-wide.
  projectUuid?: string;
  now?: Date;
}

type Assignee = { assigneeType: string | null; assigneeUuid: string | null };

function signalsFor(map: Map<string, AgentLifecycleSignals>, agentUuid: string): AgentLifecycleSignals {
  let s = map.get(agentUuid);
  if (!s) {
    s = {};
    map.set(agentUuid, s);
  }
  return s;
}

function push<K extends keyof AgentLifecycleSignals>(
  s: AgentLifecycleSignals,
  key: K,
  item: NonNullable<AgentLifecycleSignals[K]>[number],
) {
  ((s[key] ??= []) as unknown[]).push(item);
}

export async function getAgentActivities(
  companyUuid: string,
  agentUuids: string[],
  { projectUuid, now = new Date() }: AgentActivityQuery = {},
): Promise<Map<string, ResolvedActivity>> {
  const result = new Map<string, ResolvedActivity>();
  if (agentUuids.length === 0) return result;

  const instances = await prisma.agentInstance.findMany({
    where: { companyUuid, agentUuid: { in: agentUuids } },
    select: { uuid: true, agentUuid: true },
  });
  const instanceToAgent = new Map(instances.map((i) => [i.uuid, i.agentUuid]));
  const assignedToAgents = {
    OR: [
      { assigneeType: "agent", assigneeUuid: { in: agentUuids } },
      ...(instances.length > 0
        ? [{ assigneeType: "agent_instance", assigneeUuid: { in: [...instanceToAgent.keys()] } }]
        : []),
    ],
  };
  const agentOf = (a: Assignee): string | null =>
    !a.assigneeUuid
      ? null
      : a.assigneeType === "agent_instance"
        ? instanceToAgent.get(a.assigneeUuid) ?? null
        : a.assigneeUuid;
  const project = projectUuid ? { projectUuid } : {};

  const liveCheckin = {
    checkoutAt: null,
    session: { companyUuid, agentUuid: { in: agentUuids }, ...freshSessionWhereClause(now) },
  };
  const online = new Set(agentUuids);
  const [tasks, ideas, proposals, turns, reported] = await Promise.all([
    prisma.task.findMany({
      where: {
        companyUuid,
        ...project,
        status: { in: WORK_STATUS_ORDER },
        OR: [...assignedToAgents.OR, { sessionCheckins: { some: liveCheckin } }],
      },
      select: {
        uuid: true, title: true, status: true, assigneeType: true, assigneeUuid: true,
        sessionCheckins: {
          where: liveCheckin,
          select: { session: { select: { agentUuid: true } } },
        },
      },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.idea.findMany({
      where: { companyUuid, ...project, status: "elaborating", ...assignedToAgents },
      select: { uuid: true, title: true, assigneeType: true, assigneeUuid: true },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.proposal.findMany({
      where: {
        companyUuid,
        ...project,
        status: "draft",
        createdByType: "agent",
        createdByUuid: { in: agentUuids },
      },
      select: { uuid: true, title: true, createdByUuid: true },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.daemonSessionTurn.findMany({
      where: {
        status: "running",
        endedAt: null,
        startedAt: { not: null, lt: now },
        session: { companyUuid, agentUuid: { in: agentUuids } },
        OR: [
          DAEMON_OWNED_TURN,
          { session: cliLeasedWhere(now) },
        ],
      },
      select: {
        status: true,
        trigger: true,
        startedAt: true,
        endedAt: true,
        session: {
          select: {
            sessionId: true, agentUuid: true, directIdeaUuid: true, cliLeaseHolder: true, cliLeaseExpiresAt: true,
          },
        },
      },
      orderBy: { startedAt: "desc" },
    }),
    getReportedActivitiesForAgents(companyUuid, agentUuids, now),
  ]);

  const signals = new Map<string, AgentLifecycleSignals>();

  const byStatus = (t: { status: string }) => WORK_STATUS_ORDER.indexOf(t.status);
  for (const t of [...tasks].sort((a, b) => byStatus(a) - byStatus(b))) {
    const assignee = agentOf(t);
    const workers = new Set(t.sessionCheckins.map((checkin) => checkin.session.agentUuid));
    if (assignee && online.has(assignee) && t.assigneeType !== "user") workers.add(assignee);
    const ref: ActivityEntityRef = { type: "task", uuid: t.uuid, title: t.title };
    for (const worker of workers) {
      const signalsForWorker = signalsFor(signals, worker);
      push(signalsForWorker, "workingTasks", ref);
      if (t.status === "to_verify") push(signalsForWorker, "waitingOnHuman", { on: "human", kind: "review", entity: ref });
    }
  }
  for (const i of ideas) {
    const agentUuid = agentOf(i);
    if (agentUuid) push(signalsFor(signals, agentUuid), "planning", { type: "idea", uuid: i.uuid, title: i.title });
  }
  for (const p of proposals) {
    push(signalsFor(signals, p.createdByUuid), "planning", { type: "proposal", uuid: p.uuid, title: p.title });
  }

  const liveTurns = turns.filter((turn) =>
    isTurnRunning({ ...turn, cliLeaseExpiresAt: turn.session.cliLeaseExpiresAt }, now)
      && (turn.trigger !== CLI_SESSION_TRIGGER || isCliLeased(turn.session, now)),
  );
  if (liveTurns.length > 0) {
    const targets = await resolveSessionProjects(companyUuid, liveTurns.map((turn) => turn.session));
    for (const turn of liveTurns) {
      const target = targets.get(turn.session.sessionId);
      if (!target || (projectUuid && target.projectUuid !== projectUuid)) continue;
      const kind = turn.trigger === RESEARCH_TRIGGER && target.entityType === "idea" ? "researching" : "activeWork";
      push(signalsFor(signals, turn.session.agentUuid), kind, {
        type: target.entityType,
        uuid: target.entityUuid,
        title: target.title,
      });
    }
  }

  for (const agentUuid of agentUuids) {
    result.set(
      agentUuid,
      resolveActivity({ lifecycle: signals.get(agentUuid) ?? {}, reported: reported.get(agentUuid), now }),
    );
  }
  return result;
}
