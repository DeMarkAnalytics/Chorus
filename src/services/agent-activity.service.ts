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
import { agentTokenLimits } from "@/services/plan-limit.service";
import { STALE_THRESHOLD_MS } from "@/services/daemon-connection.service";
import { ProjectNotFoundError, privateProjectMemberUuids, privateProjectMembers } from "@/services/project-access.service";
import { CLI_SESSION_TRIGGER, DAEMON_OWNED_TURN, cliLeasedWhere, isCliLeased } from "@/services/daemon-cli-lease";
import { resolveSessionProjects } from "@/services/turn-project.service";
import {
  listWorkspaceScopeProjects,
  resolveWorkspaceScopeProjects,
  type WorkspaceScope,
  type WorkspaceScopeOptions,
} from "@/services/workspace-scope.service";
import type { AuthContext } from "@/types/auth";

export interface WorkspaceAgent extends ResolvedActivity {
  key: string;
  name: string;
}

const onlineAgentWhere = (companyUuid: string, now: Date) => ({
  OR: [
    { sessions: { some: { companyUuid, ...freshSessionWhereClause(now) } } },
    { daemonConnections: { some: {
      companyUuid,
      status: "online",
      lastSeenAt: { gte: new Date(now.getTime() - STALE_THRESHOLD_MS) },
    } } },
    { daemonSessions: { some: { companyUuid, ...cliLeasedWhere(now) } } },
  ],
});

interface RosterOptions {
  now: Date;
  viewerUuid?: string;
  // Owners allowed to appear (private project members); null = no narrowing.
  members: string[] | null;
  // Drop agents with no lifecycle signal in `projectUuids`.
  requireSignal: boolean;
}

async function resolveWorkspaceRoster(
  companyUuid: string,
  projectUuids: string[],
  { now, viewerUuid, members, requireSignal }: RosterOptions,
): Promise<WorkspaceAgent[]> {
  const online = await prisma.agent.findMany({
    where: {
      companyUuid,
      ...(members === null ? {} : { ownerUuid: { in: members } }),
      ...onlineAgentWhere(companyUuid, now),
    },
    select: { uuid: true, name: true, ownerUuid: true },
    orderBy: { uuid: "asc" },
  });
  const activities = await gatherAgentActivities(companyUuid, online.map((agent) => agent.uuid), { projectUuids, now });
  return online.flatMap(({ uuid, name, ownerUuid }) => {
    const { activity: resolved, hasLifecycleSignal } = activities.get(uuid)!;
    if (requireSignal && !hasLifecycleSignal) return [];
    const { reason, ...activity } = resolved;
    // A heartbeat is agent-wide and carries no verified project context.
    // Only the owner can see its free text. State and wait category remain shared, and so is `limit`:
    // every viewer sees that an agent is out of tokens and until when (see `agentTokenLimits`).
    return [{
      key: uuid,
      name,
      ...activity,
      ...(reason && viewerUuid && ownerUuid === viewerUuid ? { reason } : {}),
    }];
  });
}

/**
 * Online agents for a workspace scope, resolved against the projects `auth` can see.
 * `all` lists every online agent; `project` and `group` keep only agents with lifecycle
 * work in the scope (an agent-wide report alone does not count). Throws when the scope is not visible.
 */
export async function getWorkspaceAgents(
  companyUuid: string,
  scope: WorkspaceScope,
  { auth, now = new Date() }: { auth: AuthContext; now?: Date },
): Promise<WorkspaceAgent[]> {
  if (auth.companyUuid !== companyUuid) throw new ProjectNotFoundError();
  const [projectUuids, members] = await Promise.all([
    resolveWorkspaceScopeProjects(auth, scope),
    scope.kind === "project" ? privateProjectMemberUuids(companyUuid, scope.projectUuid) : null,
  ]);
  return resolveWorkspaceRoster(companyUuid, projectUuids, {
    now,
    viewerUuid: auth.actorUuid,
    members,
    requireSignal: scope.kind !== "all",
  });
}

/**
 * The projects in `projectUuids` where an online agent has a task in progress. The agent has the task when it or one
 * of its instances is the assignee, or one of its live sessions is checked in to it. A private project counts only
 * its members' agents. These are the rules of the project's own scene, so an active project never shows it empty.
 */
export async function getActiveProjectUuids(
  companyUuid: string,
  projectUuids: string[],
  now: Date = new Date(),
): Promise<Set<string>> {
  if (projectUuids.length === 0) return new Set();
  const online = await prisma.agent.findMany({
    where: { companyUuid, ...onlineAgentWhere(companyUuid, now) },
    select: { uuid: true, ownerUuid: true },
  });
  if (online.length === 0) return new Set();
  const holders = await taskHolders(companyUuid, online.map((agent) => agent.uuid), now);
  const tasks = await prisma.task.findMany({
    where: { companyUuid, projectUuid: { in: projectUuids }, status: "in_progress", OR: holders.where },
    select: { projectUuid: true, assigneeType: true, assigneeUuid: true, sessionCheckins: holders.checkins },
  });
  const workers = new Map<string, Set<string>>();
  for (const task of tasks) {
    const seen = workers.get(task.projectUuid) ?? new Set<string>();
    for (const worker of holders.of(task)) seen.add(worker);
    if (seen.size > 0) workers.set(task.projectUuid, seen);
  }
  // One batch for every project with a worker, so the query count does not grow with the projects.
  const members = await privateProjectMembers(companyUuid, [...workers.keys()]);
  const ownerOf = new Map(online.map((agent) => [agent.uuid, agent.ownerUuid]));
  const ownedByOneOf = (users: string[]) => (agent: string) => {
    const owner = ownerOf.get(agent);
    return !!owner && users.includes(owner);
  };
  return new Set([...workers].flatMap(([projectUuid, agents]) => {
    const allowed = members.get(projectUuid);
    return !allowed || [...agents].some(ownedByOneOf(allowed)) ? [projectUuid] : [];
  }));
}

/** The scope dropdown's data for `auth`: every project it can see, marked active or not. */
export async function listWorkspaceScopeOptions(auth: AuthContext, now: Date = new Date()): Promise<WorkspaceScopeOptions> {
  const { groups, ungrouped } = await listWorkspaceScopeProjects(auth);
  const active = await getActiveProjectUuids(
    auth.companyUuid,
    [...groups.flatMap((group) => group.projects), ...ungrouped].map((project) => project.uuid),
    now,
  );
  const mark = <P extends { uuid: string }>(project: P) => ({ ...project, active: active.has(project.uuid) });
  return {
    groups: groups.map((group) => ({ ...group, projects: group.projects.map(mark) })),
    ungrouped: ungrouped.map(mark),
  };
}

const RESEARCH_TRIGGER = "research_requested";
// Claimed tasks count as work; in_progress first so it is the one shown.
const WORK_STATUS_ORDER = ["in_progress", "assigned", "to_verify"];

export interface AgentActivityQuery {
  // Limit lifecycle signals to these projects ([] matches none); reports are agent-wide.
  projectUuids?: string[];
  now?: Date;
}

export interface GatheredActivity {
  activity: ResolvedActivity;
  // True when a task, idea, proposal or live turn inside the project filter names the agent.
  hasLifecycleSignal: boolean;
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
  query: AgentActivityQuery = {},
): Promise<Map<string, ResolvedActivity>> {
  const gathered = await gatherAgentActivities(companyUuid, agentUuids, query);
  return new Map([...gathered].map(([agentUuid, { activity }]) => [agentUuid, activity]));
}

/**
 * How `agentUuids` hold tasks: as the assignee, through an agent instance, or through a live session check-in.
 * The scene and the active-project list both match tasks with this, so they cannot disagree on who is working.
 */
async function taskHolders(companyUuid: string, agentUuids: string[], now: Date) {
  const instances = await prisma.agentInstance.findMany({
    where: { companyUuid, agentUuid: { in: agentUuids } },
    select: { uuid: true, agentUuid: true },
  });
  const instanceToAgent = new Map(instances.map((i) => [i.uuid, i.agentUuid]));
  const assigned = [
    { assigneeType: "agent", assigneeUuid: { in: agentUuids } },
    ...(instances.length > 0
      ? [{ assigneeType: "agent_instance", assigneeUuid: { in: [...instanceToAgent.keys()] } }]
      : []),
  ];
  const agentOf = (a: Assignee): string | null =>
    !a.assigneeUuid
      ? null
      : a.assigneeType === "agent_instance"
        ? instanceToAgent.get(a.assigneeUuid) ?? null
        : a.assigneeUuid;
  const liveCheckin = {
    checkoutAt: null,
    session: { companyUuid, agentUuid: { in: agentUuids }, ...freshSessionWhereClause(now) },
  };
  const online = new Set(agentUuids);
  return {
    // Work assigned to the agents or their instances (also the match for ideas).
    assigned,
    agentOf,
    // Task `where.OR`: assigned to them, or checked in to by one of their live sessions.
    where: [...assigned, { sessionCheckins: { some: liveCheckin } }],
    // Task `select.sessionCheckins`, read back by `of`.
    checkins: { where: liveCheckin, select: { session: { select: { agentUuid: true } } } },
    // The agents working a task: every live check-in, plus the assignee unless it is a person.
    of(task: Assignee & { sessionCheckins: { session: { agentUuid: string } }[] }): Set<string> {
      const workers = new Set(task.sessionCheckins.map((checkin) => checkin.session.agentUuid));
      const assignee = agentOf(task);
      if (assignee && online.has(assignee) && task.assigneeType !== "user") workers.add(assignee);
      return workers;
    },
  };
}

async function gatherAgentActivities(
  companyUuid: string,
  agentUuids: string[],
  { projectUuids, now = new Date() }: AgentActivityQuery = {},
): Promise<Map<string, GatheredActivity>> {
  const result = new Map<string, GatheredActivity>();
  if (agentUuids.length === 0) return result;

  const holders = await taskHolders(companyUuid, agentUuids, now);
  const project = projectUuids ? { projectUuid: { in: projectUuids } } : {};
  const inScope = projectUuids && new Set(projectUuids);

  const [tasks, ideas, proposals, turns, reported, limits] = await Promise.all([
    prisma.task.findMany({
      where: {
        companyUuid,
        ...project,
        status: { in: WORK_STATUS_ORDER },
        OR: holders.where,
      },
      select: {
        uuid: true, projectUuid: true, title: true, status: true, assigneeType: true, assigneeUuid: true,
        sessionCheckins: holders.checkins,
      },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.idea.findMany({
      where: { companyUuid, ...project, status: "elaborating", OR: holders.assigned },
      select: { uuid: true, projectUuid: true, title: true, assigneeType: true, assigneeUuid: true },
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
      select: { uuid: true, projectUuid: true, title: true, createdByUuid: true },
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
    agentTokenLimits(companyUuid, agentUuids, now),
  ]);

  const signals = new Map<string, AgentLifecycleSignals>();

  const byStatus = (t: { status: string }) => WORK_STATUS_ORDER.indexOf(t.status);
  for (const t of [...tasks].sort((a, b) => byStatus(a) - byStatus(b))) {
    const workers = holders.of(t);
    const ref: ActivityEntityRef = { type: "task", uuid: t.uuid, title: t.title, projectUuid: t.projectUuid };
    for (const worker of workers) {
      const signalsForWorker = signalsFor(signals, worker);
      push(signalsForWorker, "workingTasks", ref);
      if (t.status === "to_verify") push(signalsForWorker, "waitingOnHuman", { on: "human", kind: "review", entity: ref });
    }
  }
  for (const i of ideas) {
    const agentUuid = holders.agentOf(i);
    if (agentUuid) push(signalsFor(signals, agentUuid), "planning", { type: "idea", uuid: i.uuid, title: i.title, projectUuid: i.projectUuid });
  }
  for (const p of proposals) {
    push(signalsFor(signals, p.createdByUuid), "planning", { type: "proposal", uuid: p.uuid, title: p.title, projectUuid: p.projectUuid });
  }

  const liveTurns = turns.filter((turn) =>
    isTurnRunning({ ...turn, cliLeaseExpiresAt: turn.session.cliLeaseExpiresAt }, now)
      && (turn.trigger !== CLI_SESSION_TRIGGER || isCliLeased(turn.session, now)),
  );
  // Each agent's newest live run, read before the project filter below: a run for another project is still a run.
  const liveRunStartedAt = new Map<string, Date>();
  for (const { startedAt, session } of liveTurns) {
    const newest = liveRunStartedAt.get(session.agentUuid);
    if (startedAt && (!newest || startedAt > newest)) liveRunStartedAt.set(session.agentUuid, startedAt);
  }
  if (liveTurns.length > 0) {
    const targets = await resolveSessionProjects(companyUuid, liveTurns.map((turn) => turn.session));
    for (const turn of liveTurns) {
      const target = targets.get(turn.session.sessionId);
      if (!target || (inScope && !inScope.has(target.projectUuid))) continue;
      const kind = turn.trigger === RESEARCH_TRIGGER && target.entityType === "idea" ? "researching" : "activeWork";
      push(signalsFor(signals, turn.session.agentUuid), kind, {
        type: target.entityType,
        uuid: target.entityUuid,
        title: target.title,
        projectUuid: target.projectUuid,
      });
    }
  }

  for (const agentUuid of agentUuids) {
    result.set(agentUuid, {
      activity: resolveActivity({
        lifecycle: signals.get(agentUuid) ?? {},
        reported: reported.get(agentUuid),
        now,
        limit: limits.get(agentUuid),
        liveRunStartedAt: liveRunStartedAt.get(agentUuid),
      }),
      hasLifecycleSignal: signals.has(agentUuid),
    });
  }
  return result;
}
