// src/services/dependency-blockers.service.ts
// The unfinished tasks that keep the tasks of a queue from starting, and the tasks to clear first.

import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { HIDDEN_TASK_LINK, type HiddenTaskLink } from "@/lib/task-links";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import { assigneeForViewer, loadAssigneeInstances } from "@/services/assignee-access.service";
import { FINISHED_TASK_STATUSES } from "@/services/task-completion";
import type { AuthContext } from "@/types/auth";

export type BlockerState = "in_progress" | "waits_for_review" | "ready" | "waiting";

export interface BlockingTask {
  uuid: string;
  projectUuid: string;
  title: string;
  state: BlockerState;
  /** Null when nobody has the task. */
  assignee: { type: string; uuid: string; name: string; avatarSeed?: string | null } | null;
}

export type DependencyBlocker =
  /** `clearFirst` is empty unless the state is `waiting`. */
  | { kind: "dependency"; task: BlockingTask; clearFirst: (BlockingTask | HiddenTaskLink)[] }
  /** One entry for every blocking task the viewer cannot see. */
  | { kind: "dependency"; task: HiddenTaskLink };

/** A dependency in the loaded graph: the UUID of a task the viewer can see, or a hidden link. */
export type GraphLink = string | HiddenTaskLink;

/** The unfinished part of a dependency graph. */
export interface DependencyGraph {
  /** The status of each task the viewer can see. */
  statuses: ReadonlyMap<string, string>;
  /** The unfinished dependencies of each task that has any, in the order they were added. Hidden ones count as one. */
  dependencies: ReadonlyMap<string, readonly GraphLink[]>;
}

/** A task that hasn't started can only move when its own dependencies are finished. */
const NOT_STARTED_STATUSES = ["open", "assigned"];

export function blockerState(graph: DependencyGraph, taskUuid: string): BlockerState {
  const status = graph.statuses.get(taskUuid);
  if (status === "in_progress") return "in_progress";
  if (status === "to_verify") return "waits_for_review";
  return graph.dependencies.has(taskUuid) ? "waiting" : "ready";
}

/**
 * The tasks to clear before a waiting task can move: on each path along its dependencies, the first task
 * that is not waiting itself. Depth first, in the order of the dependencies, each task once, and one hidden
 * link when any path ends at a hidden task. Empty for a task that is not waiting, and for a loop with no
 * way out.
 */
export function tasksToClearFirst(graph: DependencyGraph, taskUuid: string): GraphLink[] {
  if (blockerState(graph, taskUuid) !== "waiting") return [];
  const found: GraphLink[] = [];
  const seen = new Set([taskUuid]);
  let endsHidden = false;
  // The next dependency to look at is at the end.
  const pending = [...graph.dependencies.get(taskUuid)!].reverse();
  for (let link = pending.pop(); link !== undefined; link = pending.pop()) {
    if (typeof link !== "string") {
      if (!endsHidden) found.push(HIDDEN_TASK_LINK);
      endsHidden = true;
    } else if (!seen.has(link)) {
      seen.add(link);
      if (blockerState(graph, link) === "waiting") pending.push(...[...graph.dependencies.get(link)!].reverse());
      else found.push(link);
    }
  }
  return found;
}

const STORED_TASK_SELECT = {
  uuid: true,
  companyUuid: true,
  projectUuid: true,
  title: true,
  status: true,
  assigneeType: true,
  assigneeUuid: true,
} satisfies Prisma.TaskSelect;

type StoredTask = Prisma.TaskGetPayload<{ select: typeof STORED_TASK_SELECT }>;

/**
 * The dependencies that keep the company's tasks among `taskUuids` from starting. The start check doesn't
 * look at the company of the blocking task, so this doesn't either.
 */
const unfinishedDependenciesOf = (companyUuid: string, taskUuids: string[]) => ({
  taskUuid: { in: taskUuids },
  task: { companyUuid },
  dependsOn: { status: { notIn: FINISHED_TASK_STATUSES } },
}) satisfies Prisma.TaskDependencyWhereInput;

/**
 * Loads the unfinished dependencies below `taskUuids`, one query per level. Only tasks that the viewer can
 * see and that haven't started are followed: a hidden task ends the chain, and a task in progress or in
 * review can already move. A task of another company is hidden too. Chorus refuses such a dependency, so
 * only damaged data has one. The set of tasks that were read keeps a loop finite.
 */
async function loadGraph(companyUuid: string, taskUuids: string[], visibleProjects: ReadonlySet<string>) {
  const tasks = new Map<string, StoredTask>();
  const dependencies = new Map<string, GraphLink[]>();
  const read = new Set(taskUuids);
  let level = taskUuids;
  while (level.length > 0) {
    const rows = await prisma.taskDependency.findMany({
      where: unfinishedDependenciesOf(companyUuid, level),
      orderBy: { id: "asc" },
      select: { taskUuid: true, dependsOn: { select: STORED_TASK_SELECT } },
    });
    level = [];
    for (const { taskUuid, dependsOn } of rows) {
      const links = dependencies.get(taskUuid) ?? [];
      dependencies.set(taskUuid, links);
      if (dependsOn.companyUuid !== companyUuid || !visibleProjects.has(dependsOn.projectUuid)) {
        if (!links.includes(HIDDEN_TASK_LINK)) links.push(HIDDEN_TASK_LINK);
        continue;
      }
      links.push(dependsOn.uuid);
      tasks.set(dependsOn.uuid, dependsOn);
      if (NOT_STARTED_STATUSES.includes(dependsOn.status) && !read.has(dependsOn.uuid)) {
        read.add(dependsOn.uuid);
        level.push(dependsOn.uuid);
      }
    }
  }
  return { tasks, dependencies };
}

/**
 * The unfinished dependencies of each task, as `viewer` may see them. A task without any is not in the map.
 * `visibleProjects` holds the projects whose tasks the viewer can see. A task outside them gets one hidden
 * blocker at most, and nothing about the tasks it waits for.
 */
export async function getDependencyBlockers(
  viewer: AuthContext,
  tasks: { uuid: string; projectUuid: string }[],
  visibleProjects: ReadonlySet<string>,
): Promise<Map<string, DependencyBlocker[]>> {
  const { companyUuid } = viewer;
  const uuidsWhere = (visible: boolean) =>
    tasks.filter((task) => visibleProjects.has(task.projectUuid) === visible).map((task) => task.uuid);
  const [visibleTasks, hiddenTasks] = [uuidsWhere(true), uuidsWhere(false)];
  const [{ tasks: stored, dependencies }, hiddenBlocked] = await Promise.all([
    loadGraph(companyUuid, visibleTasks, visibleProjects),
    hiddenTasks.length === 0 ? [] : prisma.taskDependency.findMany({
      where: unfinishedDependenciesOf(companyUuid, hiddenTasks),
      select: { taskUuid: true },
    }),
  ]);
  const graph: DependencyGraph = {
    statuses: new Map([...stored].map(([uuid, task]) => [uuid, task.status])),
    dependencies,
  };

  // Many tasks of a queue can wait for the same task.
  const clearFirstOf = new Map<string, GraphLink[]>();
  const direct = visibleTasks.flatMap((taskUuid) => dependencies.get(taskUuid) ?? []);
  for (const link of direct) {
    if (typeof link === "string" && !clearFirstOf.has(link)) clearFirstOf.set(link, tasksToClearFirst(graph, link));
  }
  const shown = [...new Set([...direct, ...[...clearFirstOf.values()].flat()])]
    .flatMap((link) => (typeof link === "string" ? [stored.get(link)!] : []));
  const [owners, instances] = await Promise.all([
    batchResolveActorIdentities(
      companyUuid,
      shown.flatMap((task) => (task.assigneeType && task.assigneeUuid ? [{ type: task.assigneeType, uuid: task.assigneeUuid }] : [])),
    ),
    loadAssigneeInstances(companyUuid, viewer, shown),
  ]);

  const describe = (link: GraphLink): BlockingTask | HiddenTaskLink => {
    if (typeof link !== "string") return HIDDEN_TASK_LINK;
    const task = stored.get(link)!;
    const owner = owners.get(`${task.assigneeType}:${task.assigneeUuid}`);
    return {
      uuid: task.uuid,
      projectUuid: task.projectUuid,
      title: task.title,
      state: blockerState(graph, task.uuid),
      assignee: owner ? assigneeForViewer(owner, instances) : null,
    };
  };

  const blockers = new Map<string, DependencyBlocker[]>();
  for (const { taskUuid } of hiddenBlocked) blockers.set(taskUuid, [{ kind: "dependency", task: HIDDEN_TASK_LINK }]);
  for (const taskUuid of visibleTasks) {
    const links = dependencies.get(taskUuid);
    if (!links) continue;
    blockers.set(taskUuid, links.map((link): DependencyBlocker => {
      const blocking = describe(link);
      return "uuid" in blocking
        ? { kind: "dependency", task: blocking, clearFirst: clearFirstOf.get(blocking.uuid)!.map(describe) }
        : { kind: "dependency", task: blocking };
    }));
  }
  return blockers;
}
