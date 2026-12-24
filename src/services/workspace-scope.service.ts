// Workspace scope (all / group / project) resolved to the projects the viewer can see.

import { z } from "zod";
import { prisma } from "@/lib/prisma";
import type { AuthContext } from "@/types/auth";
import { accessibleProjectWhere, requireProjectAccess } from "@/services/project-access.service";
import { GroupNotFoundError, getGroupAccess } from "@/services/project-group-access.service";

export const workspaceScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }),
  z.object({ kind: z.literal("group"), groupUuid: z.string().min(1) }),
  z.object({ kind: z.literal("project"), projectUuid: z.string().min(1) }),
]);

export type WorkspaceScope = z.infer<typeof workspaceScopeSchema>;

/** A group or project as the scope dropdown names it. */
export type ScopeEntry = { uuid: string; name: string };

/** The projects a viewer can see, by group. */
export interface WorkspaceScopeProjects<P extends ScopeEntry = ScopeEntry> {
  groups: { uuid: string; name: string; projects: P[] }[];
  ungrouped: P[];
}

/**
 * What the scope dropdown is built from: every visible project, marked `active` when an online agent has a task
 * in progress there. The dropdown lists the active ones; the rest name a viewed scope and route a group's events.
 */
export type WorkspaceScopeOptions = WorkspaceScopeProjects<ScopeEntry & { active: boolean }>;

/** The scope with unknown keys stripped, or null when `value` is not a scope. */
export function parseWorkspaceScope(value: unknown): WorkspaceScope | null {
  const parsed = workspaceScopeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Project UUIDs in `scope` that `auth` can see. Throws when the project or group itself is not visible. */
export async function resolveWorkspaceScopeProjects(auth: AuthContext, scope: WorkspaceScope): Promise<string[]> {
  if (scope.kind === "project") {
    await requireProjectAccess(auth, scope.projectUuid, "viewer");
    return [scope.projectUuid];
  }
  const [group, projects] = await Promise.all([
    scope.kind === "group" ? getGroupAccess(auth, scope.groupUuid) : null,
    accessibleProjectWhere(auth).then((where) => prisma.project.findMany({
      where: scope.kind === "group" ? { ...where, groupUuid: scope.groupUuid } : where,
      select: { uuid: true },
    })),
  ]);
  if (group && !group.group) throw new GroupNotFoundError();
  return projects.map((p) => p.uuid);
}

/** Visible groups that hold a visible project, plus visible ungrouped projects. */
export async function listWorkspaceScopeProjects(auth: AuthContext): Promise<WorkspaceScopeProjects> {
  const projects = await prisma.project.findMany({
    where: await accessibleProjectWhere(auth),
    select: { uuid: true, name: true, group: { select: { uuid: true, name: true } } },
    orderBy: { name: "asc" },
  });
  const groups = new Map<string, WorkspaceScopeProjects["groups"][number]>();
  const ungrouped: WorkspaceScopeProjects["ungrouped"] = [];
  for (const { uuid, name, group } of projects) {
    if (!group) ungrouped.push({ uuid, name });
    else (groups.get(group.uuid) ?? groups.set(group.uuid, { ...group, projects: [] }).get(group.uuid)!)
      .projects.push({ uuid, name });
  }
  return { groups: [...groups.values()].sort((a, b) => a.name.localeCompare(b.name)), ungrouped };
}
