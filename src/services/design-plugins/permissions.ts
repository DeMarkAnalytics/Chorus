import type { Permission } from "@/lib/authz/types";
import { ApiError } from "@/lib/api-handler";
import type { AuthContext, UserAuthContext } from "@/types/auth";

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
