// Decides which linked tasks a viewer may see. Everything that returns a task's dependencies or blockers goes through here.

import { prisma } from "@/lib/prisma";
import { HIDDEN_TASK_LINK } from "@/lib/task-links";
import { filterRowsByProjectAccess } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";

/**
 * The projects whose tasks may be shown as links. The caller has already checked access to `ownProjects`,
 * so only the others are looked up. Without a viewer, every link to another project is hidden.
 */
export async function visibleLinkProjects(
  viewer: AuthContext | null,
  ownProjects: Iterable<string | undefined>,
  linkedProjects: Iterable<string>,
): Promise<Set<string | undefined>> {
  const visible = new Set(ownProjects);
  const others = [...new Set(linkedProjects)].filter((projectUuid) => !visible.has(projectUuid));
  if (viewer && others.length > 0) {
    for (const projectUuid of await filterRowsByProjectAccess(viewer, others, (other) => other)) visible.add(projectUuid);
  }
  return visible;
}

type StoredValue = { blockers?: unknown };

/** An activity value as an object. Some writers store it as a JSON string. */
export function parseStoredValue(value: unknown): StoredValue | null {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
}

type StoredEntry = { uuid: string; projectUuid?: unknown };

function isStoredEntry(blocker: unknown): blocker is StoredEntry {
  return !!blocker && typeof blocker === "object" && "uuid" in blocker && typeof blocker.uuid === "string";
}

/** A stored blocker has its project for the access check only. Answers leave it out. */
export function withoutProject<T extends { projectUuid?: unknown }>(blocker: T): Omit<T, "projectUuid"> {
  const { projectUuid: _projectUuid, ...rest } = blocker;
  return rest;
}

/**
 * A forced status change stores the blockers it skipped. Shows this viewer only the ones they can access now.
 * A deleted blocker counts as in the project stored with it, and is hidden if none was stored.
 */
export async function hideStoredBlockers<T extends { action: string; value: unknown }>(
  viewer: AuthContext,
  ownProjects: string[],
  activities: T[],
): Promise<T[]> {
  const stored = new Map<T, { value: StoredValue; blockers: unknown[] }>();
  for (const activity of activities) {
    if (activity.action !== "force_status_change") continue;
    const value = parseStoredValue(activity.value);
    if (value && Array.isArray(value.blockers) && value.blockers.length > 0) {
      stored.set(activity, { value, blockers: value.blockers });
    }
  }
  if (stored.size === 0) return activities;

  const entries = [...stored.values()].flatMap(({ blockers }) => blockers.filter(isStoredEntry));
  const tasks = entries.length > 0
    ? await prisma.task.findMany({
        where: { companyUuid: viewer.companyUuid, uuid: { in: [...new Set(entries.map((entry) => entry.uuid))] } },
        select: { uuid: true, projectUuid: true },
      })
    : [];
  const currentProject = new Map(tasks.map((task) => [task.uuid, task.projectUuid]));
  const projectOf = ({ uuid, projectUuid }: StoredEntry) =>
    currentProject.get(uuid) ?? (typeof projectUuid === "string" ? projectUuid : "");
  const visible = await visibleLinkProjects(viewer, ownProjects, entries.map(projectOf));

  return activities.map((activity) => {
    const entry = stored.get(activity);
    if (!entry) return activity;
    const blockers = entry.blockers.map((blocker) =>
      isStoredEntry(blocker) && visible.has(projectOf(blocker)) ? withoutProject(blocker) : HIDDEN_TASK_LINK);
    const value = { ...entry.value, blockers };
    return { ...activity, value: typeof activity.value === "string" ? JSON.stringify(value) : value };
  });
}
