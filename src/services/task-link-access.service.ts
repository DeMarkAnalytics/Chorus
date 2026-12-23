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

function parseStoredValue(value: unknown): StoredValue | null {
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

function blockerUuid(blocker: unknown): string | null {
  const uuid = blocker && typeof blocker === "object" && "uuid" in blocker ? blocker.uuid : null;
  return typeof uuid === "string" ? uuid : null;
}

/**
 * A forced status change stores the blockers it skipped. Shows this viewer only the ones they can access now,
 * and hides the rest, including deleted ones. Other activities are unchanged.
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

  const uuids = new Set([...stored.values()].flatMap(({ blockers }) => blockers.flatMap((b) => blockerUuid(b) ?? [])));
  const tasks = uuids.size > 0
    ? await prisma.task.findMany({
        where: { companyUuid: viewer.companyUuid, uuid: { in: [...uuids] } },
        select: { uuid: true, projectUuid: true },
      })
    : [];
  const projects = await visibleLinkProjects(viewer, ownProjects, tasks.map((task) => task.projectUuid));
  const visible = new Set(tasks.filter((task) => projects.has(task.projectUuid)).map((task) => task.uuid));

  return activities.map((activity) => {
    const entry = stored.get(activity);
    if (!entry) return activity;
    const blockers = entry.blockers.map((blocker) => {
      const uuid = blockerUuid(blocker);
      return uuid && visible.has(uuid) ? blocker : HIDDEN_TASK_LINK;
    });
    const value = { ...entry.value, blockers };
    return { ...activity, value: typeof activity.value === "string" ? JSON.stringify(value) : value };
  });
}
