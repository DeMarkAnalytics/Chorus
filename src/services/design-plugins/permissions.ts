import { humanDesignPermissions } from "@/lib/authz/permissions";
import type { Permission } from "@/lib/authz/types";
import { ApiError } from "@/lib/api-handler";
import type { AgentAuthContext, AuthContext, UserAuthContext } from "@/types/auth";

// Interim values until the design:* permission lands (the only place that changes).
export const DESIGN_PERMISSIONS: { read: Permission; write: Permission } = {
  read: "document:read",
  write: "document:write",
};

// Company-wide actions: only a user context with workspaceAdmin passes; agents and project admins get 403.
export function isWorkspaceAdmin(auth: AuthContext): auth is UserAuthContext & { workspaceAdmin: true } {
  return auth.type === "user" && (auth as UserAuthContext).workspaceAdmin === true;
}

export function requireWorkspaceAdmin(auth: AuthContext): asserts auth is UserAuthContext & { workspaceAdmin: true } {
  if (!isWorkspaceAdmin(auth)) {
    throw new ApiError("FORBIDDEN", "Workspace admin access required", 403);
  }
}

// Project access is checked separately.
export function requireDesignPermission(auth: AuthContext, kind: keyof typeof DESIGN_PERMISSIONS): void {
  const permission = DESIGN_PERMISSIONS[kind];
  if (auth.type === "user") {
    if (humanDesignPermissions(auth as UserAuthContext).has(`design:${kind}`)) return;
    throw new ApiError("FORBIDDEN", `Missing permission: design:${kind}`, 403);
  }
  if (auth.type === "agent" && (auth as AgentAuthContext).permissions.includes(permission)) return;
  throw new ApiError("FORBIDDEN", auth.type === "agent" ? `Missing permission: ${permission}` : "Only users and agents can use design links", 403);
}

// UI gate for the Designs panel's write actions; mirrors requireDesignPermission plus the project's editor level.
export function canWriteDesign(auth: AuthContext, canEditProject: boolean): boolean {
  if (!canEditProject) return false;
  if (auth.type === "user") return true;
  return auth.type === "agent" && (auth as AgentAuthContext).permissions.includes(DESIGN_PERMISSIONS.write);
}
