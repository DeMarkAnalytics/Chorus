// Decides which linked tasks a viewer may see. Everything that returns a task's dependencies or blockers goes through here.

import { prisma } from "@/lib/prisma";
import { HIDDEN_TASK_LINK, type HiddenTaskLink } from "@/lib/task-links";
import { filterRowsByProjectAccess } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";

/**
 * Tells whether a task in `ownProjectUuid` may show a linked task in `linkedProjectUuid`.
 * The caller has already checked access to the task's own project, so only other projects are looked up.
 * Without a viewer, every link to another project is hidden.
 */
export type LinkVisibility = (ownProjectUuid: string | undefined, linkedProjectUuid: string) => boolean;

export async function resolveLinkVisibility(
  viewer: AuthContext | null,
  links: Iterable<{ ownProjectUuid: string | undefined; linkedProjectUuid: string }>,
): Promise<LinkVisibility> {
  const others = new Set<string>();
  for (const { ownProjectUuid, linkedProjectUuid } of links) {
    if (linkedProjectUuid !== ownProjectUuid) others.add(linkedProjectUuid);
  }
  const visible = new Set(viewer && others.size > 0
    ? await filterRowsByProjectAccess(viewer, [...others], (projectUuid) => projectUuid)
    : []);
  return (own, linked) => linked === own || visible.has(linked);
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
  const visible = new Set((await filterRowsByProjectAccess(viewer, tasks, (task) => task.projectUuid)).map((task) => task.uuid));

  return activities.map((activity) => {
    const entry = stored.get(activity);
    if (!entry) return activity;
    const blockers = entry.blockers.map((blocker): unknown | HiddenTaskLink => {
      const uuid = blockerUuid(blocker);
      return uuid && visible.has(uuid) ? blocker : HIDDEN_TASK_LINK;
    });
    const value = { ...entry.value, blockers };
    return { ...activity, value: typeof activity.value === "string" ? JSON.stringify(value) : value };
  });
}
