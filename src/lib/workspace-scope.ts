// Client-safe helpers for the workspace scope (the service itself is server-only).

import type { ScopeEntry, WorkspaceScope, WorkspaceScopeOptions } from "@/services/workspace-scope.service";

type ScopeProject = WorkspaceScopeOptions["ungrouped"][number];

const ALL_SCOPE: WorkspaceScope = { kind: "all" };

/** The scope the view opens on: the current project when there is one (see `openingScope`), otherwise all projects. */
export function defaultWorkspaceScope(currentProjectUuid: string | null): WorkspaceScope {
  return currentProjectUuid ? { kind: "project", projectUuid: currentProjectUuid } : ALL_SCOPE;
}

/** Select value for a scope: "all", "group:<uuid>" or "project:<uuid>". */
export function scopeKey(scope: WorkspaceScope): string {
  if (scope.kind === "all") return "all";
  return scope.kind === "group" ? `group:${scope.groupUuid}` : `project:${scope.projectUuid}`;
}

export function scopeFromKey(key: string): WorkspaceScope {
  const split = key.indexOf(":");
  if (split < 0) return ALL_SCOPE;
  const kind = key.slice(0, split);
  const uuid = key.slice(split + 1);
  if (kind === "group") return { kind, groupUuid: uuid };
  if (kind === "project") return { kind, projectUuid: uuid };
  return ALL_SCOPE;
}

/** Every visible project, by name. */
export function allProjects(options: WorkspaceScopeOptions): ScopeProject[] {
  return [...options.groups.flatMap((g) => g.projects), ...options.ungrouped]
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The scope a view opened from a project page starts on: that project while an online agent has a task in progress
 * there, otherwise all projects. Without a list to go by (`null`), the project.
 */
export function openingScope(projectUuid: string, options: WorkspaceScopeOptions | null): WorkspaceScope {
  const active = !options || allProjects(options).some((p) => p.uuid === projectUuid && p.active);
  return active ? { kind: "project", projectUuid } : ALL_SCOPE;
}

/**
 * What the scope dropdown lists under "All projects": the projects where agents are working, by name, and the groups
 * that hold one. The viewed scope is listed too, so it keeps its name and place when work there stops; it leaves
 * the list once another scope is viewed.
 */
export function pickerEntries(
  options: WorkspaceScopeOptions | null,
  viewed: WorkspaceScope | null,
): { groups: ScopeEntry[]; projects: ScopeEntry[] } {
  if (!options) return { groups: [], projects: [] };
  const viewedGroup = viewed?.kind === "group" ? viewed.groupUuid : null;
  const viewedProject = viewed?.kind === "project" ? viewed.projectUuid : null;
  return {
    groups: options.groups
      .filter((g) => g.uuid === viewedGroup || g.projects.some((p) => p.active))
      .map(({ uuid, name }) => ({ uuid, name })),
    projects: allProjects(options)
      .filter((p) => p.active || p.uuid === viewedProject)
      .map(({ uuid, name }) => ({ uuid, name })),
  };
}

/** The group or project name, or undefined for `all`, for no scope, and while the option list is missing it. */
export function scopeName(scope: WorkspaceScope | null, options: WorkspaceScopeOptions | null): string | undefined {
  if (!options || !scope || scope.kind === "all") return undefined;
  if (scope.kind === "group") return options.groups.find((g) => g.uuid === scope.groupUuid)?.name;
  return allProjects(options).find((p) => p.uuid === scope.projectUuid)?.name;
}

/**
 * Project UUIDs whose events can change the scope's roster; null means every project. No scope (`null`, a view that
 * has not settled on one yet) has no roster, so no project.
 */
export function scopeProjects(scope: WorkspaceScope | null, options: WorkspaceScopeOptions | null): Set<string> | null {
  if (!scope) return new Set();
  if (scope.kind === "all") return null;
  if (scope.kind === "project") return new Set([scope.projectUuid]);
  const group = options?.groups.find((g) => g.uuid === scope.groupUuid);
  return group ? new Set(group.projects.map((p) => p.uuid)) : null;
}
