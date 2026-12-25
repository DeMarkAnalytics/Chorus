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
import { ApiError } from "@/lib/api-handler";
import {
  DESIGNER_NOT_ELIGIBLE,
  DESIGN_PLUGIN_DISABLED,
  resolveProjectDesignUpdate,
} from "@/services/design-plugins/project-design.service";
import { resolveProjectFeatureBranchUpdate } from "@/services/idea-feature-branch.service";
import logger from "@/lib/logger";
import { areIds, INVALID_ARGS, isDirectoryDraft, isIdList } from "@/lib/action-args";
import {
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

function areAgentCwdIds(agentCwds: ProjectAgentCwdMutations): boolean {
  return (
    Array.isArray(agentCwds?.upserts) &&
    agentCwds.upserts.every(isDirectoryDraft) &&
    isIdList(agentCwds.clears)
  );
}

export async function updateProjectAction(
  projectUuid: string,
  data: {
    name?: string;
    description?: string | null;
    doneVisibleDays?: number;
    requireDesign?: boolean;
    designerAgentUuid?: string | null;
    featureBranchPerIdea?: boolean;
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
  if (!areIds(projectUuid) || !areAgentCwdIds(data?.agentCwds)) {
    return { success: false, error: { code: "VALIDATION_ERROR", message: INVALID_ARGS.error } };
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
    const design = await resolveProjectDesignUpdate(auth, projectUuid, {
      requireDesign: data.requireDesign,
      designerAgentUuid: data.designerAgentUuid,
    });
    const updated = await updateProjectWithAgentCwds({
      name: data.name,
      description: data.description,
      doneVisibleDays: data.doneVisibleDays,
      design,
      ...resolveProjectFeatureBranchUpdate(auth, data),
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
    if (error instanceof ApiError) {
      const reason = (error.details as { reason?: unknown } | undefined)?.reason;
      if (reason === DESIGN_PLUGIN_DISABLED || reason === DESIGNER_NOT_ELIGIBLE) {
        return { success: false, error: { code: reason, message: error.message } };
      }
    }
    logger.error({ err: error }, "Failed to update project");
    return {
      success: false,
      error: { code: "INTERNAL_ERROR", message: "Failed to update project" },
    };
  }
}
