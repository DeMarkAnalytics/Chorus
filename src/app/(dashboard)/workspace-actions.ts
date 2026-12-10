"use server";

import { getServerAuthContext } from "@/lib/auth-server";
import logger from "@/lib/logger";
import { getWorkspaceAgents, type WorkspaceAgent } from "@/services/agent-activity.service";
import { ProjectAccessDeniedError, ProjectNotFoundError } from "@/services/project-access.service";
import { GroupNotFoundError } from "@/services/project-group-access.service";
import {
  listWorkspaceScopeOptions,
  parseWorkspaceScope,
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
  const parsed = parseWorkspaceScope(scope);
  if (!parsed) return { success: false, error: "Invalid scope" };

  try {
    return { success: true, data: await getWorkspaceAgents(auth.companyUuid, parsed, { auth }) };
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
