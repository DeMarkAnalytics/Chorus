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

// Project access is checked separately. Humans hold design:<kind> through humanDesignPermissions; agents need the mapped permission.
export function hasDesignPermission(auth: AuthContext, kind: keyof typeof DESIGN_PERMISSIONS): boolean {
  if (auth.type === "user") return humanDesignPermissions(auth as UserAuthContext).has(`design:${kind}`);
  return auth.type === "agent" && (auth as AgentAuthContext).permissions.includes(DESIGN_PERMISSIONS[kind]);
}

export function requireDesignPermission(auth: AuthContext, kind: keyof typeof DESIGN_PERMISSIONS): void {
  if (hasDesignPermission(auth, kind)) return;
  const message = auth.type === "user" ? `Missing permission: design:${kind}`
    : auth.type === "agent" ? `Missing permission: ${DESIGN_PERMISSIONS[kind]}`
    : "Only users and agents can use design links";
  throw new ApiError("FORBIDDEN", message, 403);
}

// UI gate for the Designs panel's write actions: the service-side permission plus the project's editor level.
export function canWriteDesign(auth: AuthContext, canEditProject: boolean): boolean {
  return canEditProject && hasDesignPermission(auth, "write");
}
