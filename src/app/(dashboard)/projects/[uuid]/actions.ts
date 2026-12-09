"use server";

import { redirect } from "next/navigation";
import { getServerAuthContext } from "@/lib/auth-server";
import { deleteProject } from "@/services/project.service";
import {
  CwdServiceError,
  type ProjectAgentCwdMutations,
  updateProjectWithAgentCwds,
} from "@/services/project-agent-cwd.service";
import { revalidatePath } from "next/cache";
import { getProjectWorkspaceAgents, type WorkspaceAgent } from "@/services/agent-activity.service";
import logger from "@/lib/logger";
import {
  denyUnlessProjectAccess,
  denyUnlessProjectOperation,
} from "@/lib/project-access-action";

export async function deleteProjectAction(projectUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessProjectOperation(auth, projectUuid, "manage_project");
  if (denied) return denied;

  try {
    const deleted = await deleteProject(auth.companyUuid, projectUuid, auth);
    if (!deleted) {
      return { success: false, error: "Project not found" };
    }
  } catch (error) {
    logger.error({ err: error }, "Failed to delete project");
    return { success: false, error: "Failed to delete project" };
  }

  redirect("/projects");
}

export async function updateProjectAction(
  projectUuid: string,
  data: {
    name?: string;
    description?: string | null;
    agentCwds: ProjectAgentCwdMutations;
  },
): Promise<
  | { success: true; data: Awaited<ReturnType<typeof updateProjectWithAgentCwds>> }
  | { success: false; error: { code: string; message: string; agentUuid?: string } }
> {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: { code: "UNAUTHORIZED", message: "Unauthorized" } };
  }
  const denied = await denyUnlessProjectOperation(auth, projectUuid, "manage_project");
  if (denied) {
    return {
      success: false,
      error: {
        code: denied.error.endsWith("not found") ? "NOT_FOUND" : "FORBIDDEN",
        message: denied.error,
      },
    };
  }

  try {
    const updated = await updateProjectWithAgentCwds({
      name: data.name,
      description: data.description,
      agentCwds: data.agentCwds,
      companyUuid: auth.companyUuid,
      userUuid: auth.actorUuid,
      projectUuid,
      auth,
    });
    revalidatePath(`/projects/${projectUuid}/dashboard`);
    return { success: true, data: updated };
  } catch (error) {
    if (error instanceof CwdServiceError) {
      return {
        success: false,
        error: {
          code: error.code,
          message: error.message,
          ...(error.agentUuid ? { agentUuid: error.agentUuid } : {}),
        },
      };
    }
    logger.error({ err: error }, "Failed to update project");
    return {
      success: false,
      error: { code: "INTERNAL_ERROR", message: "Failed to update project" },
    };
  }
}

export async function getProjectWorkspaceAgentsAction(projectUuid: string): Promise<{
  success: boolean;
  data?: WorkspaceAgent[];
  error?: string;
  accessDenied?: boolean;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized", accessDenied: true };
  }
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return { ...denied, accessDenied: true };

  try {
    const agents = await getProjectWorkspaceAgents(auth.companyUuid, projectUuid, { viewerUuid: auth.actorUuid });
    return { success: true, data: agents };
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch workspace agents");
    return { success: false, error: "Failed to fetch workspace agents" };
  }
}
