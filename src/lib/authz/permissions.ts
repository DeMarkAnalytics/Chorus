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

// Older agents can store a role's short name, such as `developer`.
export function presetForRole(role: string): PresetKey | undefined {
  const key = role.endsWith("_agent") ? role : `${role}_agent`;
  return key in ROLE_PRESETS ? (key as PresetKey) : undefined;
}

// PM and admin predate design, so an existing agent gets their design defaults only
// when the role is assigned again. Developer always resolves design:read.
const DESIGN_ONLY_WHEN_STORED: ReadonlySet<PresetKey> = new Set(["pm_agent", "admin_agent"]);

// Design grants to store when a role is assigned.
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

// What the roles and stored grants add up to. Use computeAgentPermissions for an agent's design access.
export function computeEffectivePermissions(
  roles: readonly string[] | null | undefined,
  customPermissions: readonly string[] | null | undefined,
): Set<Permission> {
  const result = new Set<Permission>();

  if (roles) {
    for (const role of roles) {
      const preset = presetForRole(role);
      if (preset) {
        for (const p of ROLE_PRESETS[preset]) {
          if (p.startsWith("design:") && DESIGN_ONLY_WHEN_STORED.has(preset)) continue;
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

/** Keeps the design permissions that are also in `allowed`, and every other permission. */
export function limitDesignPermissions(
  permissions: Iterable<Permission>,
  allowed: Iterable<Permission>,
): Set<Permission> {
  const design = new Set(allowed);
  return new Set([...permissions].filter((p) => !p.startsWith("design:") || design.has(p)));
}

export interface AgentOwnerAccess { authType: string; workspaceAdmin: boolean; designer: boolean }

// Prisma selection of the owner fields that computeAgentPermissions needs.
export const AGENT_OWNER_ACCESS = { select: { authType: true, workspaceAdmin: true, designer: true } } as const;

/** What an agent may do: its own permissions, with design access limited to what its owner has. */
export function computeAgentPermissions(agent: {
  roles: readonly string[] | null | undefined;
  permissions: readonly string[] | null | undefined;
  owner: AgentOwnerAccess | null;
}): Set<Permission> {
  const { owner } = agent;
  // Only local accounts can be workspace admins. Without an owner, designs are read-only.
  const allowed = humanDesignPermissions({
    workspaceAdmin: owner?.authType === "local" && owner.workspaceAdmin,
    designer: owner?.designer,
  });
  return limitDesignPermissions(computeEffectivePermissions(agent.roles, agent.permissions), allowed);
}
