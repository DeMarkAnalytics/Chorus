import { ApiError } from "@/lib/api-handler";
import { AGENT_OWNER_ACCESS, computeAgentPermissions } from "@/lib/authz/permissions";
import type { Permission } from "@/lib/authz/types";
import { prisma } from "@/lib/prisma";
import { editableProjectsByAgent } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";
import { listProviderConfigs } from "./config.service";
import { listDesignProviders } from "./registry";

// document:write is what lets an agent capture a frame on a proposal (refreshLink).
const DESIGNER_PERMISSIONS: Permission[] = ["design:write", "task:write", "document:write"];

export interface DesignerAgent { uuid: string; name: string }
export interface ProjectDesignSettings { requireDesign: boolean; designerAgent: DesignerAgent | null }

/** Null when the project does not exist. A designer that was deleted reads as null. */
export async function getProjectDesignSettings(companyUuid: string, projectUuid: string): Promise<ProjectDesignSettings | null> {
  const project = await prisma.project.findFirst({
    where: { uuid: projectUuid, companyUuid },
    select: { requireDesign: true, designerAgentUuid: true },
  });
  if (!project) return null;
  const designerAgent = project.designerAgentUuid
    ? await prisma.agent.findFirst({ where: { uuid: project.designerAgentUuid, companyUuid }, select: { uuid: true, name: true } })
    : null;
  return { requireDesign: project.requireDesign, designerAgent };
}

/** Agents that can do a design task and could be given one in this project, by name. */
export async function listDesignerCandidates(companyUuid: string, projectUuid: string): Promise<DesignerAgent[]> {
  const agents = await prisma.agent.findMany({
    where: { companyUuid, builtInKind: null },
    orderBy: { name: "asc" },
    select: { uuid: true, name: true, roles: true, permissions: true, owner: AGENT_OWNER_ACCESS },
  });
  const able = agents.filter((agent) => {
    const granted = computeAgentPermissions(agent);
    return DESIGNER_PERMISSIONS.every((permission) => granted.has(permission));
  });
  // The same rule as assigning a task (assertAssigneeProjectAccess).
  const editable = await editableProjectsByAgent(companyUuid, able.map(({ uuid }) => ({ agentUuid: uuid, projectUuid })));
  return able
    .filter(({ uuid }) => editable.has(uuid))
    .map(({ uuid, name }) => ({ uuid, name }));
}

export interface ProjectDesignOptions extends ProjectDesignSettings {
  designerCandidates: DesignerAgent[];
  designPluginEnabled: boolean;
}

/**
 * What the project settings form needs to offer the design fields. Null when the project does not exist.
 * The list of agents is for the people who fill the form in: any other caller gets none, as with the other agent lists.
 */
export async function getProjectDesignOptions(auth: AuthContext, projectUuid: string): Promise<ProjectDesignOptions | null> {
  const { companyUuid } = auth;
  const [settings, designerCandidates, designPluginEnabled] = await Promise.all([
    getProjectDesignSettings(companyUuid, projectUuid),
    auth.type === "user" ? listDesignerCandidates(companyUuid, projectUuid) : [],
    hasEnabledDesignProvider(companyUuid),
  ]);
  return settings && { ...settings, designerCandidates, designPluginEnabled };
}

// `details.reason` of the two refusals a settings form tells apart.
export const DESIGN_PLUGIN_DISABLED = "design_plugin_disabled";
export const DESIGNER_NOT_ELIGIBLE = "designer_not_eligible";
export type ProjectDesignRefusal = typeof DESIGN_PLUGIN_DISABLED | typeof DESIGNER_NOT_ELIGIBLE;

export async function hasEnabledDesignProvider(companyUuid: string): Promise<boolean> {
  const configs = await listProviderConfigs(companyUuid);
  return listDesignProviders().some((provider) => configs.get(provider.id)?.enabled);
}

/** Checks a change to the design fields and returns the data to store. Callers check `manage_project` first. */
export async function resolveProjectDesignUpdate(
  auth: AuthContext,
  projectUuid: string,
  input: { requireDesign?: unknown; designerAgentUuid?: unknown },
): Promise<{ requireDesign?: boolean; designerAgentUuid?: string | null }> {
  const { requireDesign, designerAgentUuid } = input;
  if (requireDesign === undefined && designerAgentUuid === undefined) return {};
  if (auth.type !== "user") throw new ApiError("FORBIDDEN", "Only people can change a project's design settings", 403);
  if (requireDesign !== undefined && typeof requireDesign !== "boolean") {
    throw new ApiError("VALIDATION_ERROR", "requireDesign must be a boolean", 422);
  }
  // An empty string would skip the designer check below and be stored; null is the way to clear the designer.
  if (designerAgentUuid !== undefined && designerAgentUuid !== null && (typeof designerAgentUuid !== "string" || !designerAgentUuid)) {
    throw new ApiError("VALIDATION_ERROR", "designerAgentUuid must be an agent UUID or null", 422);
  }

  const current = await getProjectDesignSettings(auth.companyUuid, projectUuid);
  if (requireDesign && !current?.requireDesign && !(await hasEnabledDesignProvider(auth.companyUuid))) {
    throw new ApiError("VALIDATION_ERROR", "Enable a design plugin before requiring designs", 422, { reason: DESIGN_PLUGIN_DISABLED });
  }
  // An unchanged designer is not re-checked, so other settings can still be saved after it loses a permission or its access.
  if (designerAgentUuid && designerAgentUuid !== current?.designerAgent?.uuid
    && !(await listDesignerCandidates(auth.companyUuid, projectUuid)).some((agent) => agent.uuid === designerAgentUuid)) {
    throw new ApiError("VALIDATION_ERROR", `The designer must be an agent with ${DESIGNER_PERMISSIONS.join(", ")} and editor access to this project`, 422, { reason: DESIGNER_NOT_ELIGIBLE });
  }
  return {
    ...(requireDesign !== undefined && { requireDesign }),
    ...(designerAgentUuid !== undefined && { designerAgentUuid }),
  };
}
