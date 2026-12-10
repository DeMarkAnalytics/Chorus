// Client-safe helpers for the workspace scope (the service itself is server-only).

import type { WorkspaceScope, WorkspaceScopeOptions } from "@/services/workspace-scope.service";

type ScopeProject = { uuid: string; name: string };

const ALL_SCOPE: WorkspaceScope = { kind: "all" };

/** The scope the view opens on: the current project when there is one, otherwise all projects. */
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

/** The group or project name, or undefined for `all` and while the option list is missing it. */
export function scopeName(scope: WorkspaceScope, options: WorkspaceScopeOptions | null): string | undefined {
  if (!options || scope.kind === "all") return undefined;
  if (scope.kind === "group") return options.groups.find((g) => g.uuid === scope.groupUuid)?.name;
  return allProjects(options).find((p) => p.uuid === scope.projectUuid)?.name;
}

/** Project UUIDs whose events can change the scope's roster; null means every project. */
export function scopeProjects(scope: WorkspaceScope, options: WorkspaceScopeOptions | null): Set<string> | null {
  if (scope.kind === "all") return null;
  if (scope.kind === "project") return new Set([scope.projectUuid]);
  const group = options?.groups.find((g) => g.uuid === scope.groupUuid);
  return group ? new Set(group.projects.map((p) => p.uuid)) : null;
}
