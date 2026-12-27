// src/services/agent-queue.service.ts
// What one agent works on now, what it has in progress, and what comes next.

import type { Prisma } from "@/generated/prisma/client";
import { isSessionStale } from "@/lib/agent-busy-time";
import { prisma } from "@/lib/prisma";
import { parseSessionAnchor } from "@/lib/session-anchor";
import { comparePickupOrder } from "@/lib/task-pickup-order";
import { resolveTaskIdeas } from "@/services/agent-dashboard.service";
import { assigneeWithInstance, loadAssigneeInstances } from "@/services/assignee-access.service";
import { findLiveRuns } from "@/services/daemon-execution.service";
import { inputIdeaUuidsOfProposal } from "@/services/lineage.service";
import { accessibleProjectUuids } from "@/services/project-access.service";
import { SESSION_STALE_THRESHOLD_MS } from "@/services/session.service";
import { findTasksWithUnresolvedDependencies } from "@/services/task.service";
import type { AuthContext } from "@/types/auth";

export const MAX_QUEUE_GROUP_ENTRIES = 100;

export interface QueueBlocker {
  kind: string;
}

export interface QueueEntry {
  taskUuid: string;
  /** Null when the reader cannot see the task's project. */
  title: string | null;
  status: string;
  priority: string;
  projectUuid: string;
  projectName: string | null;
  ideaUuid: string | null;
  ideaTitle: string | null;
  assignedAt: string | null;
  /** Null when the task is not pinned, or the reader may not see the agent's connections. */
  pinnedTo: { host: string; cwd: string | null } | null;
  queued: boolean;
  blockers: QueueBlocker[];
}

export type NowSource = "checkin" | "run" | "idea_run";

export interface NowEntry extends QueueEntry {
  sources: NowSource[];
  assignedToAgent: boolean;
}

export interface InProgressEntry extends QueueEntry {
  /** Other agents working on the task, sorted by name. */
  workedOnBy: Array<{ uuid: string; name: string }>;
}

export interface NextUpEntry extends QueueEntry {
  /** False when an unfinished dependency keeps the task from starting. */
  ready: boolean;
}

export interface AgentQueue {
  generatedAt: string;
  agent: { uuid: string; name: string };
  now: NowEntry[];
  inProgress: InProgressEntry[];
  nextUp: NextUpEntry[];
  /** Full counts, also when a group was cut. */
  totals: { now: number; inProgress: number; nextUp: number };
  /** Tasks outside `projectUuids`; 0 without that limit. */
  leftOut: number;
}

const TASK_SELECT = {
  uuid: true,
  title: true,
  status: true,
  priority: true,
  projectUuid: true,
  project: { select: { name: true } },
  proposalUuid: true,
  ideaUuid: true,
  assigneeType: true,
  assigneeUuid: true,
  assignedAt: true,
  createdAt: true,
} satisfies Prisma.TaskSelect;

type QueueTask = Prisma.TaskGetPayload<{ select: typeof TASK_SELECT }>;

/** Open check-ins in active sessions that are not stale. */
async function findLiveCheckins(
  companyUuid: string,
  agentUuid: Prisma.StringFilter | string,
  now: Date,
  taskUuids?: string[],
) {
  const rows = await prisma.sessionTaskCheckin.findMany({
    where: {
      checkoutAt: null,
      session: { companyUuid, agentUuid, status: "active" },
      ...(taskUuids && { taskUuid: { in: taskUuids } }),
    },
    select: {
      taskUuid: true,
      session: { select: { lastActiveAt: true, agent: { select: { uuid: true, name: true } } } },
    },
  });
  return rows.filter((row) => !isSessionStale(row.session.lastActiveAt, now, SESSION_STALE_THRESHOLD_MS));
}

/** The in-progress tasks that belong to an idea in `ideaUuids`, through any input idea of their proposal. */
async function findTasksOfIdeas(
  companyUuid: string,
  tasks: QueueTask[],
  ideaUuids: Set<string>,
): Promise<Set<string>> {
  if (ideaUuids.size === 0) return new Set();
  const inProgress = tasks.filter((task) => task.status === "in_progress");
  const proposalUuids = [...new Set(inProgress.flatMap((t) => (!t.ideaUuid && t.proposalUuid ? [t.proposalUuid] : [])))];
  const proposals = proposalUuids.length === 0 ? [] : await prisma.proposal.findMany({
    where: { companyUuid, uuid: { in: proposalUuids } },
    select: { uuid: true, inputType: true, inputUuids: true },
  });
  const ideasOfProposal = new Map(proposals.map((p) => [p.uuid, inputIdeaUuidsOfProposal(p)]));
  const ideasOf = (task: QueueTask) =>
    task.ideaUuid ? [task.ideaUuid] : (task.proposalUuid && ideasOfProposal.get(task.proposalUuid)) || [];
  return new Set(inProgress.filter((task) => ideasOf(task).some((uuid) => ideaUuids.has(uuid))).map((task) => task.uuid));
}

/** Other agents with a live check-in or a running run on each task, sorted by name. */
async function findOtherWorkers(companyUuid: string, agentUuid: string, taskUuids: string[], now: Date) {
  const workers = new Map<string, Array<{ uuid: string; name: string }>>();
  if (taskUuids.length === 0) return workers;
  const [checkins, runs] = await Promise.all([
    findLiveCheckins(companyUuid, { not: agentUuid }, now, taskUuids),
    findLiveRuns(
      companyUuid,
      { agentUuid: { not: agentUuid }, status: "running", entityType: "task", entityUuid: { in: taskUuids } },
      now,
    ),
  ]);
  const found = [
    ...checkins.map((row) => ({ taskUuid: row.taskUuid, agent: row.session.agent })),
    ...runs.map((row) => ({ taskUuid: row.entityUuid, agent: row.agent })),
  ];
  for (const { taskUuid, agent } of found) {
    const list = workers.get(taskUuid) ?? [];
    if (!list.some((worker) => worker.uuid === agent.uuid)) list.push(agent);
    workers.set(taskUuid, list);
  }
  for (const list of workers.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name) || a.uuid.localeCompare(b.uuid));
  }
  return workers;
}

/**
 * The queue of one agent, or null when the viewer's company has no such agent. The caller decides
 * who may read which agent; titles, ideas and places are hidden here by what the viewer may see.
 */
export async function getAgentQueue(
  viewer: AuthContext,
  agentUuid: string,
  options: { projectUuids?: string[]; now?: Date } = {},
): Promise<AgentQueue | null> {
  const { companyUuid } = viewer;
  const now = options.now ?? new Date();
  const agent = await prisma.agent.findFirst({
    where: { companyUuid, uuid: agentUuid },
    select: { uuid: true, name: true, agentInstances: { where: { companyUuid }, select: { uuid: true } } },
  });
  if (!agent) return null;

  const instanceUuids = agent.agentInstances.map((instance) => instance.uuid);
  const [assigned, checkins, runs] = await Promise.all([
    prisma.task.findMany({
      where: {
        companyUuid,
        status: { in: ["open", "assigned", "in_progress"] },
        OR: [
          { assigneeType: "agent", assigneeUuid: agent.uuid },
          { assigneeType: "agent_instance", assigneeUuid: { in: instanceUuids } },
        ],
      },
      select: TASK_SELECT,
    }),
    findLiveCheckins(companyUuid, agent.uuid, now),
    findLiveRuns(companyUuid, { agentUuid: agent.uuid }, now),
  ]);

  const runEntities = (status: string, entityType: string) =>
    runs.filter((run) => run.status === status && run.entityType === entityType);
  const checkedIn = new Set(checkins.map((row) => row.taskUuid));
  const running = new Set(runEntities("running", "task").map((run) => run.entityUuid));
  const queued = new Set(runEntities("queued", "task").map((run) => run.entityUuid));
  const runningIdeas = new Set(
    runEntities("running", "idea")
      .filter((run) => parseSessionAnchor(run.sessionId).kind !== "review")
      .map((run) => run.entityUuid),
  );

  const known = new Set(assigned.map((task) => task.uuid));
  const otherUuids = [...new Set([...checkedIn, ...running])].filter((uuid) => !known.has(uuid));
  const [others, ideaRunTasks] = await Promise.all([
    otherUuids.length === 0 ? [] : prisma.task.findMany({
      where: { companyUuid, uuid: { in: otherUuids } },
      select: TASK_SELECT,
    }),
    findTasksOfIdeas(companyUuid, assigned, runningIdeas),
  ]);

  const all = [...assigned, ...others];
  const inScope = options.projectUuids
    ? all.filter((task) => options.projectUuids!.includes(task.projectUuid))
    : all;

  const sourcesOf = (task: QueueTask): NowSource[] => [
    ...(checkedIn.has(task.uuid) ? ["checkin" as const] : []),
    ...(running.has(task.uuid) ? ["run" as const] : []),
    ...(ideaRunTasks.has(task.uuid) ? ["idea_run" as const] : []),
  ];
  const sorted = inScope
    .map((task) => ({ ...task, queued: queued.has(task.uuid), sources: sourcesOf(task) }))
    .sort(comparePickupOrder);
  const active = sorted.filter((task) => task.sources.length > 0);
  const waiting = sorted.filter((task) => task.sources.length === 0);
  const inProgress = waiting.filter((task) => task.status === "in_progress");
  const nextUp = waiting.filter((task) => task.status !== "in_progress");

  const shown = {
    now: active.slice(0, MAX_QUEUE_GROUP_ENTRIES),
    inProgress: inProgress.slice(0, MAX_QUEUE_GROUP_ENTRIES),
    nextUp: nextUp.slice(0, MAX_QUEUE_GROUP_ENTRIES),
  };
  const shownTasks = [...shown.now, ...shown.inProgress, ...shown.nextUp];
  const uuidsOf = (tasks: QueueTask[]) => tasks.map((task) => task.uuid);
  const [ideas, visibleProjects, instances, blocked, workers] = await Promise.all([
    resolveTaskIdeas(companyUuid, shownTasks),
    accessibleProjectUuids(viewer).then((uuids) => new Set(uuids)),
    loadAssigneeInstances(companyUuid, viewer, shownTasks),
    findTasksWithUnresolvedDependencies(companyUuid, uuidsOf(shown.nextUp)),
    findOtherWorkers(companyUuid, agent.uuid, uuidsOf(shown.inProgress), now),
  ]);

  const entryOf = (task: (typeof sorted)[number]): QueueEntry => {
    const visible = visibleProjects.has(task.projectUuid);
    const idea = ideas.get(task.uuid);
    const shownIdea = visible && idea && visibleProjects.has(idea.projectUuid) ? idea : null;
    const pinned = task.assigneeType && task.assigneeUuid
      ? assigneeWithInstance({ type: task.assigneeType, uuid: task.assigneeUuid }, instances)?.instance
      : undefined;
    return {
      taskUuid: task.uuid,
      title: visible ? task.title : null,
      status: task.status,
      priority: task.priority,
      projectUuid: task.projectUuid,
      projectName: visible ? task.project.name : null,
      ideaUuid: shownIdea?.uuid ?? null,
      ideaTitle: shownIdea?.title ?? null,
      assignedAt: task.assignedAt?.toISOString() ?? null,
      pinnedTo: pinned ? { host: pinned.host, cwd: pinned.cwd } : null,
      queued: task.queued,
      blockers: [],
    };
  };
  const isAssignedToAgent = (task: QueueTask) =>
    (task.assigneeType === "agent" && task.assigneeUuid === agent.uuid) ||
    (task.assigneeType === "agent_instance" && instanceUuids.includes(task.assigneeUuid ?? ""));

  return {
    generatedAt: now.toISOString(),
    agent: { uuid: agent.uuid, name: agent.name },
    now: shown.now.map((task) => ({
      ...entryOf(task),
      sources: task.sources,
      assignedToAgent: isAssignedToAgent(task),
    })),
    inProgress: shown.inProgress.map((task) => ({ ...entryOf(task), workedOnBy: workers.get(task.uuid) ?? [] })),
    nextUp: shown.nextUp.map((task) => ({ ...entryOf(task), ready: !blocked.has(task.uuid) })),
    totals: { now: active.length, inProgress: inProgress.length, nextUp: nextUp.length },
    leftOut: all.length - inScope.length,
  };
}
