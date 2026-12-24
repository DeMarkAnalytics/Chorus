import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockGetAuthContext = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ getAuthContext: (...a: unknown[]) => mockGetAuthContext(...a) }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("@/services/design-plugins/__tests__/memory-prisma")).memoryPrisma }));

import { memoryPrisma, resetMemoryPrisma } from "@/services/design-plugins/__tests__/memory-prisma";
import { resetDesignProvidersForTests } from "@/services/design-plugins/registry";
import { GET as getProviders } from "../providers/route";
import { GET as getConfig, PUT as putConfig } from "../config/[providerId]/route";
import { DELETE as deleteCredential, GET as getCredential, PUT as putCredential } from "../credentials/[providerId]/route";

const company = "company-1";
const TOKEN = "sk-route-PLAINTEXT-token";
const admin = { type: "user", companyUuid: company, actorUuid: "admin-1", workspaceAdmin: true };
const projectAdmin = { type: "user", companyUuid: company, actorUuid: "padmin-1", workspaceAdmin: false };
const regular = { type: "user", companyUuid: company, actorUuid: "user-1" };
const agent = { type: "agent", companyUuid: company, actorUuid: "agent-1", roles: ["admin_agent"], permissions: ["document:write"], agentName: "A" };
const designAdmin = { ...agent, permissions: ["design:read", "design:write", "design:admin"] };

const ctx = { params: Promise.resolve({ providerId: "fake" }) };
const noCtx = { params: Promise.resolve({}) };
const req = (url: string, method = "GET", body?: unknown) =>
  new NextRequest(new URL(url, "http://localhost:3000"), { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
const as = (auth: unknown) => mockGetAuthContext.mockResolvedValue(auth);

beforeEach(() => {
  vi.clearAllMocks();
  resetMemoryPrisma();
  resetDesignProvidersForTests();
  vi.stubEnv("DESIGN_CREDENTIALS_KEY", Buffer.alloc(32, 9).toString("base64"));
});
afterEach(() => vi.unstubAllEnvs());

async function enable() {
  as(admin);
  expect((await putConfig(req("/api/design/config/fake", "PUT", { enabled: true }), ctx)).status).toBe(200);
}

describe("config routes", () => {
  it("401 without authentication", async () => {
    as(null);
    expect((await getConfig(req("/api/design/config/fake"), ctx)).status).toBe(401);
    expect((await putConfig(req("/api/design/config/fake", "PUT", { enabled: true }), ctx)).status).toBe(401);
  });

  it.each([["agent", agent], ["design admin agent", designAdmin], ["project admin", projectAdmin], ["regular user", regular]])("403 for %s on GET and PUT", async (_n, auth) => {
    as(auth);
    expect((await getConfig(req("/api/design/config/fake"), ctx)).status).toBe(403);
    expect((await putConfig(req("/api/design/config/fake", "PUT", { enabled: true }), ctx)).status).toBe(403);
    expect(memoryPrisma.designPluginConfig.all()).toEqual([]);
  });

  it("lets a workspace admin save config and returns validation errors as 422", async () => {
    as(admin);
    const ok = await putConfig(req("/api/design/config/fake", "PUT", { enabled: true, config: { mcpUrl: "https://mcp.example.com/a" } }), ctx);
    expect(ok.status).toBe(200);
    expect((await ok.json()).data).toMatchObject({ enabled: true, config: { mcpUrl: "https://mcp.example.com/a" } });
    const config = await getConfig(req("/api/design/config/fake"), ctx);
    expect(config.status).toBe(200);
    expect((await config.json()).data).toMatchObject({ enabled: true, config: { mcpUrl: "https://mcp.example.com/a" } });
    expect((await putConfig(req("/api/design/config/fake", "PUT", { config: { mcpUrl: "ftp://x" } }), ctx)).status).toBe(422);
    expect((await putConfig(req("/api/design/config/nope", "PUT", { enabled: true }), { params: Promise.resolve({ providerId: "nope" }) })).status).toBe(404);
  });
});

describe("credential routes", () => {
  it("denies member and designer credential changes", async () => {
    await enable();
    for (const auth of [regular, { ...regular, designer: true }, agent, { ...agent, permissions: ["design:write"] }]) {
      as(auth);
      expect((await getCredential(req("/api/design/credentials/fake"), ctx)).status).toBe(403);
      expect((await putCredential(req("/api/design/credentials/fake", "PUT", { token: TOKEN, scope: "write" }), ctx)).status).toBe(403);
      expect((await deleteCredential(req("/api/design/credentials/fake", "DELETE"), ctx)).status).toBe(403);
    }
    expect(memoryPrisma.designCredential.all()).toEqual([]);
  });

  it("lets a workspace admin and an agent (Chorus API key context) set, read and revoke their own token", async () => {
    await enable();
    for (const auth of [admin, designAdmin]) {
      as(auth);
      const put = await putCredential(req("/api/design/credentials/fake", "PUT", { token: TOKEN, scope: "write" }), ctx);
      const text = await put.text();
      expect(put.status).toBe(200);
      expect(text).not.toContain(TOKEN);
      expect(JSON.parse(text).data).toMatchObject({ linked: true, scope: "write", expiresAt: null });
      expect(Object.keys(JSON.parse(text).data).sort()).toEqual(["expiresAt", "linked", "scope", "updatedAt"]);
      const status = await (await getCredential(req("/api/design/credentials/fake"), ctx)).text();
      expect(status).not.toContain(TOKEN);
      expect(JSON.parse(status).data.linked).toBe(true);
      expect((await deleteCredential(req("/api/design/credentials/fake", "DELETE"), ctx)).status).toBe(200);
      expect(JSON.parse(await (await getCredential(req("/api/design/credentials/fake"), ctx)).text()).data.linked).toBe(false);
    }
  });

  it("503 with a clear message and nothing stored when DESIGN_CREDENTIALS_KEY is unset", async () => {
    await enable();
    vi.stubEnv("DESIGN_CREDENTIALS_KEY", "");
    as(designAdmin);
    const res = await putCredential(req("/api/design/credentials/fake", "PUT", { token: TOKEN, scope: "read" }), ctx);
    const text = await res.text();
    expect(res.status).toBe(503);
    expect(text).toContain("DESIGN_CREDENTIALS_KEY");
    expect(text).not.toContain(TOKEN);
    expect(memoryPrisma.designCredential.all()).toEqual([]);
  });

  it("only a workspace admin may list or revoke another person's token", async () => {
    await enable();
    as({ ...regular, workspaceAdmin: true });
    await putCredential(req("/api/design/credentials/fake", "PUT", { token: TOKEN, scope: "read" }), ctx);
    const other = "/api/design/credentials/fake?actorType=user&actorUuid=user-1";
    for (const auth of [agent, designAdmin, projectAdmin]) {
      as(auth);
      expect((await deleteCredential(req(other, "DELETE"), ctx)).status).toBe(403);
      expect((await getCredential(req("/api/design/credentials/fake?actors=all"), ctx)).status).toBe(403);
    }
    expect(memoryPrisma.designCredential.all()).toHaveLength(1);
    as(admin);
    const list = await (await getCredential(req("/api/design/credentials/fake?actors=all"), ctx)).text();
    expect(list).not.toContain(TOKEN);
    expect(JSON.parse(list).data.credentials).toHaveLength(1);
    expect((await deleteCredential(req("/api/design/credentials/fake?actorType=user", "DELETE"), ctx)).status).toBe(422);
    expect((await deleteCredential(req(other, "DELETE"), ctx)).status).toBe(200);
    expect(memoryPrisma.designCredential.all()).toEqual([]);
  });

  it("lets a user revoke the token of their own agent by naming it", async () => {
    await enable();
    as(designAdmin);
    await putCredential(req("/api/design/credentials/fake", "PUT", { token: TOKEN, scope: "read" }), ctx);
    memoryPrisma.agent.seed({ uuid: "agent-1", companyUuid: company, name: "A", ownerUuid: "user-1" });
    const named = "/api/design/credentials/fake?actorType=agent&actorUuid=agent-1";
    as(projectAdmin);
    expect((await deleteCredential(req(named, "DELETE"), ctx)).status).toBe(403);
    expect(memoryPrisma.designCredential.all()).toHaveLength(1);
    as(regular);
    expect((await deleteCredential(req(named, "DELETE"), ctx)).status).toBe(200);
    expect(memoryPrisma.designCredential.all()).toEqual([]);
  });

  it("409 when the provider is not enabled", async () => {
    as(admin);
    expect((await putCredential(req("/api/design/credentials/fake", "PUT", { token: TOKEN, scope: "read" }), ctx)).status).toBe(409);
  });
});

describe("GET /api/design/providers", () => {
  it("lists providers, own credential status and the connection hint (honouring mcpUrl) without secrets", async () => {
    as(admin);
    await putConfig(req("/api/design/config/fake", "PUT", { enabled: true, config: { mcpUrl: "https://mcp.example.com/override" } }), ctx);
    as({ ...regular, workspaceAdmin: true });
    await putCredential(req("/api/design/credentials/fake", "PUT", { token: TOKEN, scope: "read" }), ctx);

    as(regular);
    const text = await (await getProviders(req("/api/design/providers"), noCtx)).text();
    expect(text).not.toContain(TOKEN);
    const data = JSON.parse(text).data;
    expect(data).toMatchObject({ canConfigure: false, credentialStorage: true });
    const fake = data.providers.find((p: { id: string }) => p.id === "fake");
    expect(fake).toMatchObject({ enabled: true, credential: { linked: true, scope: "read" }, connection: { serverName: "fake-design", url: "https://mcp.example.com/override" } });
    expect(fake.connection.setup.claudeCode).toContain("https://mcp.example.com/override");
    expect(fake.config).toBeUndefined();

    as(designAdmin);
    const agentResponse = await getProviders(req("/api/design/providers"), noCtx);
    expect(agentResponse.status).toBe(200);
    const agentData = (await agentResponse.json()).data;
    expect(agentData.canConfigure).toBe(false);
    expect(agentData.providers.find((p: { id: string }) => p.id === "fake")).not.toHaveProperty("config");

    as(admin);
    const adminData = JSON.parse(await (await getProviders(req("/api/design/providers"), noCtx)).text()).data;
    expect(adminData.canConfigure).toBe(true);
    expect(adminData.providers[0].config).toEqual({ mcpUrl: "https://mcp.example.com/override" });
  });

  it("hides the connection of a disabled provider and rejects anonymous callers", async () => {
    as(agent);
    expect((await getProviders(req("/api/design/providers"), noCtx)).status).toBe(403);
    as({ ...agent, permissions: ["design:read"] });
    expect(JSON.parse(await (await getProviders(req("/api/design/providers"), noCtx)).text()).data.providers[0]).toMatchObject({ enabled: false, connection: null });
    as(null);
    expect((await getProviders(req("/api/design/providers"), noCtx)).status).toBe(401);
  });
});
