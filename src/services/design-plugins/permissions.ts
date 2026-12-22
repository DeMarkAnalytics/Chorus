import { computeEffectivePermissions, humanDesignPermissions } from "@/lib/authz/permissions";
import type { Permission } from "@/lib/authz/types";
import { ApiError } from "@/lib/api-handler";
import type { AgentAuthContext, AuthContext, UserAuthContext } from "@/types/auth";

export const DESIGN_PERMISSIONS: { read: Permission; write: Permission; admin: Permission } = {
  read: "design:read",
  write: "design:write",
  admin: "design:admin",
};

// Company-wide actions: only a user context with workspaceAdmin passes; agents and project admins get 403.
export function isWorkspaceAdmin(auth: AuthContext): auth is UserAuthContext & { workspaceAdmin: true } {
  return auth.type === "user" && (auth as UserAuthContext).workspaceAdmin === true;
}

export function requireWorkspaceAdmin(auth: AuthContext, details?: unknown): asserts auth is UserAuthContext & { workspaceAdmin: true } {
  if (!isWorkspaceAdmin(auth)) {
    throw new ApiError("FORBIDDEN", "Workspace admin access required", 403, details);
  }
}

// Project access is checked separately. Humans hold design:<kind> through humanDesignPermissions; agents need the mapped permission.
export function hasDesignPermission(auth: AuthContext, kind: keyof typeof DESIGN_PERMISSIONS): boolean {
  if (auth.type === "user") return humanDesignPermissions(auth as UserAuthContext).has(DESIGN_PERMISSIONS[kind]);
  return auth.type === "agent" && computeEffectivePermissions([], (auth as AgentAuthContext).permissions).has(DESIGN_PERMISSIONS[kind]);
}

export function requireDesignPermission(auth: AuthContext, kind: keyof typeof DESIGN_PERMISSIONS): void {
  if (hasDesignPermission(auth, kind)) return;
  const message = auth.type === "user" || auth.type === "agent"
    ? `Missing permission: ${DESIGN_PERMISSIONS[kind]}`
    : "Only users and agents can use design links";
  throw new ApiError("FORBIDDEN", message, 403);
}

// UI gate for the Designs panel's write actions: the service-side permission plus the project's editor level.
export function canWriteDesign(auth: AuthContext, canEditProject: boolean): boolean {
  return canEditProject && hasDesignPermission(auth, "write");
}
