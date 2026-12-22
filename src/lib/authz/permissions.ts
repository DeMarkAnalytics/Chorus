import { ROLE_PRESETS, type PresetKey } from "./presets";
import {
  ACTIONS,
  ALL_PERMISSIONS,
  RESOURCES,
  type Action,
  type Permission,
  type Resource,
} from "./types";

const PERMISSION_SET: ReadonlySet<string> = new Set(ALL_PERMISSIONS);

export function isValidPermission(value: string): value is Permission {
  return PERMISSION_SET.has(value);
}

// Developer, PM and admin predate design. Persist their design defaults only when a
// role is assigned, so resolving an existing key never opts its agent in.
export function assignedPermissions(
  roles: readonly string[],
  custom: readonly string[] = [],
): string[] {
  const grants = new Set(custom);
  for (const role of roles) {
    if (role === "admin" || role === "admin_agent") grants.add("design:admin");
    if (["pm", "pm_agent", "developer", "developer_agent"].includes(role)) grants.add("design:read");
  }
  return [...grants];
}

// A roles-only reassignment replaces prior design grants, including on
// downgrade. Keep unrelated custom grants unless a replacement was supplied.
export function reassignedPermissions(
  roles: readonly string[],
  custom: readonly string[] | undefined,
  previous: readonly string[],
): string[] {
  return assignedPermissions(roles, custom ?? previous.filter(p => !p.startsWith("design:")));
}

export function computeEffectivePermissions(
  roles: readonly string[] | null | undefined,
  customPermissions: readonly string[] | null | undefined,
): Set<Permission> {
  const result = new Set<Permission>();

  if (roles) {
    for (const role of roles) {
      const normalized = role.endsWith("_agent") ? role : `${role}_agent`;
      const preset = ROLE_PRESETS[normalized as PresetKey];
      if (preset) {
        for (const p of preset) {
          if (p.startsWith("design:") && normalized !== "designer_agent") continue;
          result.add(p);
        }
      }
    }
  }

  if (customPermissions) {
    for (const p of customPermissions) {
      if (isValidPermission(p)) result.add(p);
    }
  }

  // Only design grants are hierarchical. Other resources use independent bits.
  if (result.has("design:admin")) result.add("design:write");
  if (result.has("design:write")) result.add("design:read");
  return result;
}

/**
 * Aggregate a flat permission set into `{ resource: [action, ...] }` shape.
 * Resources with no granted actions are omitted. Used for compact check-in
 * output where a nested object saves tokens vs. repeating each resource prefix
 * in a flat array.
 */
export function groupPermissionsByResource(
  permissions: Iterable<Permission | string>,
): Partial<Record<Resource, Action[]>> {
  const grouped: Partial<Record<Resource, Action[]>> = {};
  for (const p of permissions) {
    if (!isValidPermission(p)) continue;
    const [resource, action] = p.split(":") as [Resource, Action];
    (grouped[resource] ??= []).push(action);
  }
  // Sort actions in canonical order (read, write, admin) for stable output.
  for (const resource of RESOURCES) {
    const actions = grouped[resource];
    if (actions) actions.sort((a, b) => ACTIONS.indexOf(a) - ACTIONS.indexOf(b));
  }
  return grouped;
}

// Workspace administrators own design configuration. Project access remains
// independently scoped and never confers company-wide credential access.
export function humanDesignPermissions(user: { workspaceAdmin?: boolean; designer?: boolean }) {
  if (user.workspaceAdmin) return computeEffectivePermissions([], ["design:admin"]);
  if (user.designer) return computeEffectivePermissions(["designer_agent"], []);
  return computeEffectivePermissions([], ["design:read"]);
}
