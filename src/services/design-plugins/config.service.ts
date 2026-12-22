import { ApiError } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import type { AuthContext } from "@/types/auth";
import { requireDesignPermission } from "./permissions";
import { getDesignProvider } from "./registry";

export interface DesignPluginConfigDto {
  providerId: string;
  enabled: boolean;
  config: Record<string, unknown>;
  updatedAt: string | null;
}

function asConfig(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function toDto(providerId: string, row: { enabled: boolean; config: unknown; updatedAt: Date } | null): DesignPluginConfigDto {
  return {
    providerId,
    enabled: row?.enabled ?? false,
    config: asConfig(row?.config),
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

export function requireProvider(providerId: string) {
  const provider = getDesignProvider(providerId);
  if (!provider) throw new ApiError("NOT_FOUND", "Unknown design provider", 404);
  return provider;
}

// Internal read for any actor of the company; callers decide whether the config may be shown.
export async function getProviderConfig(companyUuid: string, providerId: string): Promise<DesignPluginConfigDto> {
  const row = await prisma.designPluginConfig.findUnique({ where: { companyUuid_providerId: { companyUuid, providerId } } });
  return toDto(providerId, row);
}

export async function listProviderConfigs(companyUuid: string): Promise<Map<string, DesignPluginConfigDto>> {
  const rows = await prisma.designPluginConfig.findMany({ where: { companyUuid } });
  return new Map(rows.map((row) => [row.providerId, toDto(row.providerId, row)]));
}

export async function isProviderEnabled(companyUuid: string, providerId: string): Promise<boolean> {
  if (!getDesignProvider(providerId)) return false;
  return (await getProviderConfig(companyUuid, providerId)).enabled;
}

export async function getConfigForAdmin(auth: AuthContext, providerId: string): Promise<DesignPluginConfigDto> {
  requireDesignPermission(auth, "admin");
  requireProvider(providerId);
  return getProviderConfig(auth.companyUuid, providerId);
}

// The provider validates (and normalises) the config before it is stored; a config-only save keeps `enabled`.
export async function updateProviderConfig(
  auth: AuthContext,
  providerId: string,
  input: { enabled?: unknown; config?: unknown },
): Promise<DesignPluginConfigDto> {
  requireDesignPermission(auth, "admin");
  const provider = requireProvider(providerId);
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
    throw new ApiError("VALIDATION_ERROR", "enabled must be a boolean", 422);
  }
  if (input.enabled === undefined && input.config === undefined) {
    throw new ApiError("VALIDATION_ERROR", "Provide enabled and/or config", 422);
  }

  const { companyUuid } = auth;
  // An enabled-only save never reads or rewrites config, so a toggle cannot clobber a concurrent config edit.
  let config: object | undefined;
  if (input.config !== undefined) {
    const validation = provider.validateConfig(input.config);
    if (!validation.ok) throw new ApiError("VALIDATION_ERROR", validation.error, 422);
    config = validation.config;
  } else if (!(await getProviderConfig(companyUuid, providerId)).updatedAt) {
    const validation = provider.validateConfig({});
    if (!validation.ok) throw new ApiError("VALIDATION_ERROR", validation.error, 422);
    config = validation.config;
  }

  const data = {
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    ...(config === undefined ? {} : { config }),
    updatedByUuid: auth.actorUuid,
  };
  const row = await prisma.designPluginConfig.upsert({
    where: { companyUuid_providerId: { companyUuid, providerId } },
    create: { companyUuid, providerId, enabled: false, config: {}, ...data },
    update: data,
  });
  return toDto(providerId, row);
}
