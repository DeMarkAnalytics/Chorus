"use server";

import { getServerAuthContext } from "@/lib/auth-server";
import logger from "@/lib/logger";
import { getWorkspaceAgents, type WorkspaceAgent } from "@/services/agent-activity.service";
import { ProjectAccessDeniedError, ProjectNotFoundError } from "@/services/project-access.service";
import { GroupNotFoundError } from "@/services/project-group-access.service";
import {
  isWorkspaceScope,
  listWorkspaceScopeOptions,
  type WorkspaceScope,
  type WorkspaceScopeOptions,
} from "@/services/workspace-scope.service";

export async function getWorkspaceAgentsAction(scope: WorkspaceScope): Promise<{
  success: boolean;
  data?: WorkspaceAgent[];
  error?: string;
  accessDenied?: boolean;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized", accessDenied: true };
  }
  if (!isWorkspaceScope(scope)) return { success: false, error: "Invalid scope" };
  // Rebuild from the validated fields so extra caller properties never reach the service.
  const clean: WorkspaceScope =
    scope.kind === "all" ? { kind: "all" }
    : scope.kind === "group" ? { kind: "group", groupUuid: scope.groupUuid }
    : { kind: "project", projectUuid: scope.projectUuid };

  try {
    return { success: true, data: await getWorkspaceAgents(auth.companyUuid, clean, { auth }) };
  } catch (error) {
    if (
      error instanceof ProjectNotFoundError
      || error instanceof ProjectAccessDeniedError
      || error instanceof GroupNotFoundError
    ) {
      return { success: false, error: error.message, accessDenied: true };
    }
    logger.error({ err: error }, "Failed to fetch workspace agents");
    return { success: false, error: "Failed to fetch workspace agents" };
  }
}

export async function getWorkspaceScopeOptionsAction(): Promise<{
  success: boolean;
  data?: WorkspaceScopeOptions;
  error?: string;
}> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  try {
    return { success: true, data: await listWorkspaceScopeOptions(auth) };
  } catch (error) {
    logger.error({ err: error }, "Failed to list workspace scope options");
    return { success: false, error: "Failed to list workspace scope options" };
  }
}
