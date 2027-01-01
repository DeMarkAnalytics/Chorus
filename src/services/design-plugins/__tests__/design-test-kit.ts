import { computeEffectivePermissions } from "@/lib/authz/permissions";
import { vi } from "vitest";
import { ApiError } from "@/lib/api-handler";
import { memoryPrisma, resetMemoryPrisma } from "./memory-prisma";
import { getDesignProvider, initDesignProviders, registerDesignProvider, resetDesignProvidersForTests } from "../registry";
import { createFakeProvider, type FakeDesignProvider } from "../providers/fake";
import type { DesignProvider } from "../provider";

export const COMPANY = "company-1";
export const PROJECT = "proj-1";
export const user = { type: "user", designer: true, companyUuid: COMPANY, actorUuid: "user-1" } as const;
export const otherUser = { type: "user", designer: true, companyUuid: COMPANY, actorUuid: "user-2" } as const;
export const agent = { type: "agent", companyUuid: COMPANY, actorUuid: "agent-1", roles: ["designer_agent"], permissions: [...computeEffectivePermissions(["designer_agent"], [])], agentName: "A" } as const;
export const readOnlyAgent = { ...agent, actorUuid: "agent-2", permissions: ["design:read"] } as const;
export const superAdmin = { type: "super_admin", companyUuid: COMPANY, actorUuid: "root" } as const;

// What the mocked project-access.service knows: entity -> project, projects the caller cannot see, view-only projects.
export const access = {
  entities: new Map<string, string>(),
  hidden: new Set<string>(),
  viewOnly: new Set<string>(),
};

function check(projectUuid: string | undefined, level: string) {
  if (!projectUuid || access.hidden.has(projectUuid)) throw new ApiError("NOT_FOUND", "Project not found", 404);
  if (level === "editor" && access.viewOnly.has(projectUuid)) throw new ApiError("FORBIDDEN", "Insufficient project access", 403);
  return projectUuid;
}

export const accessMock = {
  requireEntityAccess: vi.fn(async (_auth: unknown, type: string, uuid: string, level: string) => ({ projectUuid: check(access.entities.get(`${type}:${uuid}`), level), accessLevel: level })),
  requireProjectAccess: vi.fn(async (_auth: unknown, projectUuid: string, level: string) => ({ uuid: check(projectUuid, level), accessLevel: level })),
};

export function resetWorld() {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  resetMemoryPrisma();
  resetDesignProvidersForTests();
  access.entities.clear();
  access.hidden.clear();
  access.viewOnly.clear();
  vi.stubEnv("DESIGN_CREDENTIALS_KEY", Buffer.alloc(32, 7).toString("base64"));
  access.entities.set("proposal:p1", PROJECT);
  access.entities.set("proposal:p2", "proj-2");
  access.entities.set("document:d1", PROJECT);
  memoryPrisma.designPluginConfig.seed({ companyUuid: COMPANY, providerId: "fake", enabled: true, config: {}, updatedByUuid: "admin" });
  memoryPrisma.proposal.seed({ uuid: "p1", companyUuid: COMPANY, projectUuid: PROJECT, createdByUuid: "agent-1", createdByType: "agent", status: "approved", reviewedAt: null });
}

// The registry's own fake instance (it registers one on first use).
export function fakeProvider(): FakeDesignProvider {
  return getDesignProvider("fake") as FakeDesignProvider;
}

// A provider built on the fake with some members replaced; replaces the registered "fake".
export function customProvider(override: Partial<DesignProvider> & { capabilities?: DesignProvider["capabilities"] }): DesignProvider {
  initDesignProviders();
  const provider = { ...createFakeProvider(), ...override } as DesignProvider;
  registerDesignProvider(provider);
  return provider;
}

export function seedLink(over: Record<string, unknown> = {}) {
  return memoryPrisma.designLink.seed({
    companyUuid: COMPANY, projectUuid: PROJECT, proposalUuid: "p1", documentUuid: null, providerId: "fake",
    externalId: "abc", kind: "file", url: "https://fake-design.example/file/abc", title: "Fake file abc", createdByUuid: "agent-1", ...over,
  });
}
