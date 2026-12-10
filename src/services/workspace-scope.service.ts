// Workspace scope (all / group / project) resolved to the projects the viewer can see.

import { prisma } from "@/lib/prisma";
import type { AuthContext } from "@/types/auth";
import { accessibleProjectWhere, requireProjectAccess } from "@/services/project-access.service";
import { GroupNotFoundError, getGroupAccess } from "@/services/project-group-access.service";

export type WorkspaceScope =
  | { kind: "all" }
  | { kind: "group"; groupUuid: string }
  | { kind: "project"; projectUuid: string };

export interface WorkspaceScopeOptions {
  groups: { uuid: string; name: string; projects: { uuid: string; name: string }[] }[];
  ungrouped: { uuid: string; name: string }[];
}

export function isWorkspaceScope(value: unknown): value is WorkspaceScope {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.kind === "all") return true;
  if (v.kind === "group") return typeof v.groupUuid === "string" && v.groupUuid !== "";
  if (v.kind === "project") return typeof v.projectUuid === "string" && v.projectUuid !== "";
  return false;
}

/** Project UUIDs in `scope` that `auth` can see. Throws when the project or group itself is not visible. */
export async function resolveWorkspaceScopeProjects(auth: AuthContext, scope: WorkspaceScope): Promise<string[]> {
  if (scope.kind === "project") {
    await requireProjectAccess(auth, scope.projectUuid, "viewer");
    return [scope.projectUuid];
  }
  if (scope.kind === "group" && !(await getGroupAccess(auth, scope.groupUuid)).group) {
    throw new GroupNotFoundError();
  }
  const projects = await prisma.project.findMany({
    where: { ...(await accessibleProjectWhere(auth)), ...(scope.kind === "group" ? { groupUuid: scope.groupUuid } : {}) },
    select: { uuid: true },
  });
  return projects.map((p) => p.uuid);
}

/** Dropdown entries: visible groups that hold a visible project, plus visible ungrouped projects. */
export async function listWorkspaceScopeOptions(auth: AuthContext): Promise<WorkspaceScopeOptions> {
  const projects = await prisma.project.findMany({
    where: await accessibleProjectWhere(auth),
    select: { uuid: true, name: true, groupUuid: true },
    orderBy: { name: "asc" },
  });
  const groupUuids = [...new Set(projects.flatMap((p) => (p.groupUuid ? [p.groupUuid] : [])))];
  const groups = groupUuids.length
    ? await prisma.projectGroup.findMany({
        where: { companyUuid: auth.companyUuid, uuid: { in: groupUuids } },
        select: { uuid: true, name: true },
        orderBy: { name: "asc" },
      })
    : [];
  return {
    groups: groups.map((g) => ({
      uuid: g.uuid,
      name: g.name,
      projects: projects.filter((p) => p.groupUuid === g.uuid).map(({ uuid, name }) => ({ uuid, name })),
    })),
    ungrouped: projects.filter((p) => !p.groupUuid).map(({ uuid, name }) => ({ uuid, name })),
  };
}
