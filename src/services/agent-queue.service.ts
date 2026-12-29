// src/services/agent-queue.service.ts
// What one agent works on now, what it has in progress, and what comes next.

import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { isAgent } from "@/lib/auth";
import { parseSessionAnchor } from "@/lib/session-anchor";
import { comparePickupOrder } from "@/lib/task-pickup-order";
import { resolveTaskIdeas, taskIdeaUuids } from "@/services/agent-dashboard.service";
import { assigneeWithInstance, loadAssigneeInstances } from "@/services/assignee-access.service";
import { findLiveRuns } from "@/services/daemon-execution.service";
import { getDependencyBlockers, type DependencyBlocker } from "@/services/dependency-blockers.service";
import { getHumanGates, getTaskReviewers, heldTaskUuids, type HumanGate, type VerificationTask } from "@/services/human-gates.service";
import { getManualBlockers, type ManualBlocker } from "@/services/manual-blockers.service";
import { accessibleProjectUuids, editableProjectsByAgent } from "@/services/project-access.service";
import { freshSessionWhereClause } from "@/services/session.service";
import { taskBlockSelect } from "@/services/task-block-fields";
import type { AuthContext } from "@/types/auth";
import { QUESTION_TARGET_TYPES } from "@/types/question-round";

export const MAX_QUEUE_GROUP_ENTRIES = 100;

/** What keeps a task waiting. Each kind of blocker comes from its own module and joins this union. */
export type QueueBlocker = DependencyBlocker | ManualBlocker | HumanGate;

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
  /** The task's own pin. Null when it has none, or the reader may not see the agent's connections. */
  pinnedTo: { host: string; cwd: string | null } | null;
  queued: boolean;
  /** Dependencies only under Next up. Manual flags and human waits in every group. */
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
  /** False when a blocker holds the start or the agent cannot edit the task’s project. */
  ready: boolean;
}

export interface AgentQueue {
  generatedAt: string;
  agent: { uuid: string; name: string };
  now: NowEntry[];
  inProgress: InProgressEntry[];
  nextUp: NextUpEntry[];
  /** Standalone human waits, oldest first. */
  waiting: HumanGate[];
  /** Standalone waits outside the connection’s default projects. */
  waitingLeftOut: number;
  /** Full counts within scope, also when a group was cut. */
  totals: { now: number; inProgress: number; nextUp: number; waiting: number };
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
  ...taskBlockSelect,
} satisfies Prisma.TaskSelect;

type QueueTask = Prisma.TaskGetPayload<{ select: typeof TASK_SELECT }>;

/** Open check-ins in sessions that are active and not stale. */
function findLiveCheckins(companyUuid: string, agentUuid: Prisma.StringFilter | string | undefined, now: Date, taskUuids?: string[]) {
  return prisma.sessionTaskCheckin.findMany({
    where: {
      checkoutAt: null,
      session: { companyUuid, agentUuid, ...freshSessionWhereClause(now) },
      ...(taskUuids && { taskUuid: { in: taskUuids } }),
    },
    select: { taskUuid: true, session: { select: { agent: { select: { uuid: true, name: true } } } } },
  });
}

type TaskWithIdea = Parameters<typeof taskIdeaUuids>[1][number] & { status: string };
type LiveRun = Awaited<ReturnType<typeof findLiveRuns>>[number];

/** Running idea sessions count for in-progress tasks belonging to the same agent and idea. */
function runningIdeasOf(runs: LiveRun[]) {
  const ideas = new Map<string, Set<string>>();
  for (const run of runs) {
    if (run.status !== "running" || run.entityType !== "idea" || parseSessionAnchor(run.sessionId).kind === "review") continue;
    const agentIdeas = ideas.get(run.agent.uuid) ?? new Set<string>();
    agentIdeas.add(run.entityUuid);
    ideas.set(run.agent.uuid, agentIdeas);
  }
  return ideas;
}

async function findTasksOfIdeas(
  companyUuid: string, tasks: TaskWithIdea[], runningIdeas: ReadonlyMap<string, Set<string>>,
  ownerOf: (task: TaskWithIdea) => string | undefined,
): Promise<Set<string>> {
  const candidates = tasks.filter((task) => task.status === "in_progress" && runningIdeas.has(ownerOf(task) ?? ""));
  const ideasOf = await taskIdeaUuids(companyUuid, candidates);
  return new Set(candidates.filter((task) => {
    const active = runningIdeas.get(ownerOf(task) ?? "");
    return ideasOf.get(task.uuid)?.some((uuid) => active?.has(uuid));
  }).map((task) => task.uuid));
}

/** Agents with a live check-in or a running run on each task, sorted by name. */
export async function findTaskWorkers(companyUuid: string, taskUuids: string[], now: Date, excludeAgent?: string) {
  const agentFilter = excludeAgent ? { not: excludeAgent } : undefined;
  const workers = new Map<string, Array<{ uuid: string; name: string }>>();
  if (taskUuids.length === 0) return workers;
  const [checkins, runs] = await Promise.all([
    findLiveCheckins(companyUuid, agentFilter, now, taskUuids),
    findLiveRuns(
      companyUuid,
      { agentUuid: agentFilter, status: "running", entityType: "task", entityUuid: { in: taskUuids } },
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

/** Tasks actively worked on through the owning agent's idea conversation. */
export async function findOwnerIdeaRunTasks(
  companyUuid: string, tasks: TaskWithIdea[], owners: ReadonlyMap<string, string>, now: Date,
) {
  const agents = [...new Set(tasks.flatMap((task) => {
    const owner = owners.get(task.uuid);
    return task.status === "in_progress" && owner ? [owner] : [];
  }))];
  if (agents.length === 0) return new Set<string>();
  const runs = await findLiveRuns(companyUuid, { status: "running", entityType: "idea", agentUuid: { in: agents } }, now);
  return findTasksOfIdeas(companyUuid, tasks, runningIdeasOf(runs), (task) => owners.get(task.uuid));
}

/**
 * The queue of one agent, or null for a built-in agent or one the viewer's company doesn't have. The caller decides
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
    where: { companyUuid, uuid: agentUuid, builtInKind: null },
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
  const known = new Set(assigned.map((task) => task.uuid));
  const otherUuids = [...new Set([...checkedIn, ...running])].filter((uuid) => !known.has(uuid));
  const [others, ideaRunTasks] = await Promise.all([
    otherUuids.length === 0 ? [] : prisma.task.findMany({
      where: { companyUuid, uuid: { in: otherUuids } },
      select: TASK_SELECT,
    }),
    findTasksOfIdeas(companyUuid, assigned, runningIdeasOf(runs), () => agent.uuid),
  ]);

  const all = [...assigned, ...others];
  const { projectUuids } = options;
  const inScope = projectUuids ? all.filter((task) => projectUuids.includes(task.projectUuid)) : all;

  const sourcesOf = (task: QueueTask): NowSource[] => [
    ...(checkedIn.has(task.uuid) ? ["checkin" as const] : []),
    ...(running.has(task.uuid) ? ["run" as const] : []),
    ...(ideaRunTasks.has(task.uuid) ? ["idea_run" as const] : []),
  ];
  const sorted = inScope
    .map((task) => ({ ...task, queued: queued.has(task.uuid), sources: sourcesOf(task) }))
    .sort(comparePickupOrder);
  const active = sorted.filter((task) => task.sources.length > 0);
  const inactive = sorted.filter((task) => task.sources.length === 0);
  const inProgress = inactive.filter((task) => task.status === "in_progress");
  const nextUp = inactive.filter((task) => task.status !== "in_progress");

  const shown = {
    now: active.slice(0, MAX_QUEUE_GROUP_ENTRIES),
    inProgress: inProgress.slice(0, MAX_QUEUE_GROUP_ENTRIES),
    nextUp: nextUp.slice(0, MAX_QUEUE_GROUP_ENTRIES),
  };
  const shownTasks = [...shown.now, ...shown.inProgress, ...shown.nextUp];
  const uuidsOf = (tasks: QueueTask[]) => tasks.map((task) => task.uuid);
  const visibleProjectsRead = accessibleProjectUuids(viewer).then((uuids) => new Set(uuids));
  const visibleItemTypes = isAgent(viewer)
    ? new Set(QUESTION_TARGET_TYPES.filter((type) => viewer.permissions?.includes(`${type}:read`)))
    : undefined;
  const dependencyReviews = Promise.withResolvers<VerificationTask[]>();
  const standaloneReviews = Promise.withResolvers<VerificationTask[]>();
  // Route the union once. A read that exits before requesting reviewers contributes an empty batch.
  const queueReviewers = Promise.all([dependencyReviews.promise, standaloneReviews.promise]).then(async ([dependencies, standalone]) => {
    const tasks = [...new Map([...dependencies, ...standalone].map((task) => [task.uuid, task])).values()];
    return tasks.length ? getTaskReviewers(companyUuid, tasks, await visibleProjectsRead) : new Map();
  });
  const [ideas, visibleProjects, instances, dependencyBlockers, manualBlockers, humanGates, hiddenHolds, editable, workers] = await Promise.all([
    resolveTaskIdeas(companyUuid, shownTasks),
    visibleProjectsRead,
    loadAssigneeInstances(companyUuid, viewer, shownTasks),
    visibleProjectsRead.then((visible) => getDependencyBlockers(viewer, shown.nextUp, visible, (tasks) => {
      dependencyReviews.resolve(tasks);
      return queueReviewers;
    })).finally(() => dependencyReviews.resolve([])),
    visibleProjectsRead.then((visible) => getManualBlockers(companyUuid, shownTasks, visible)),
    visibleProjectsRead.then((visibleProjects) =>
      getHumanGates(companyUuid, agent.uuid, inScope, {
        visibleProjects, visibleItemTypes, projectUuids,
        loadReviewers: (tasks) => {
          standaloneReviews.resolve(tasks);
          return queueReviewers;
        },
      }),
    ).finally(() => standaloneReviews.resolve([])),
    // A separate lookup is only needed when the visible gates cannot supply readiness.
    visibleProjectsRead.then((visible) => heldTaskUuids(companyUuid, uuidsOf(
      shown.nextUp.filter((task) => visibleItemTypes?.has("task") === false || !visible.has(task.projectUuid)),
    ))),
    editableProjectsByAgent(companyUuid, shown.nextUp.map((task) => ({ agentUuid: agent.uuid, projectUuid: task.projectUuid }))),
    findTaskWorkers(companyUuid, uuidsOf(shown.inProgress), now, agent.uuid),
  ]);
  // A new kind of blocker adds its read above and its map here.
  const blockerSources: ReadonlyMap<string, QueueBlocker[]>[] = [dependencyBlockers, manualBlockers, humanGates.byTask];
  const mayStart = editable.get(agent.uuid) ?? new Set<string>();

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
      blockers: blockerSources.flatMap((source) => source.get(task.uuid) ?? []),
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
    nextUp: shown.nextUp.map((task) => {
      const entry = entryOf(task);
      const held = hiddenHolds.has(task.uuid) || humanGates.byTask.get(task.uuid)?.some((gate) => gate.holdsStart);
      return { ...entry, ready: !dependencyBlockers.has(task.uuid) && !manualBlockers.has(task.uuid) &&
        !held && mayStart.has(task.projectUuid) };
    }),
    waiting: humanGates.waiting.slice(0, MAX_QUEUE_GROUP_ENTRIES),
    waitingLeftOut: humanGates.waitingLeftOut,
    totals: { now: active.length, inProgress: inProgress.length, nextUp: nextUp.length, waiting: humanGates.waiting.length },
    leftOut: all.length - inScope.length,
  };
}
