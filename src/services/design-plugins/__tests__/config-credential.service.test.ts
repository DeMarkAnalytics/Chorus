import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext, AuthContext, UserAuthContext } from "@/types/auth";

vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./memory-prisma")).memoryPrisma }));
const logLines = vi.hoisted(() => [] as unknown[][]);
vi.mock("@/lib/logger", () => {
  const record = (...args: unknown[]) => { logLines.push(args); };
  const log = { info: record, warn: record, error: record, debug: record, child: () => log };
  return { default: log, createRequestLogger: () => log };
});

import { memoryPrisma, resetMemoryPrisma } from "./memory-prisma";
import { resetDesignProvidersForTests } from "../registry";
import { getConfigForAdmin, updateProviderConfig, isProviderEnabled } from "../config.service";
import { agentConnectionFor } from "../connection.service";
import {
  getCredentialForActor, getOwnCredentialStatus, listOwnCredentialStatuses, listProviderCredentials, revokeCredential, setOwnCredential,
} from "../credential.service";
import { callDesignProvider } from "../provider-call";
import { deleteActorCredentials } from "../credential-cleanup";

const company = "company-1";
const KEY = Buffer.alloc(32, 7).toString("base64");
const TOKEN = "sk-design-PLAINTEXT-token-123";

const admin: UserAuthContext = { type: "user", companyUuid: company, actorUuid: "admin-1", workspaceAdmin: true };
const projectAdmin: UserAuthContext = { type: "user", companyUuid: company, actorUuid: "padmin-1", workspaceAdmin: false };
const regular: UserAuthContext = { type: "user", companyUuid: company, actorUuid: "user-1" };
const agent: AgentAuthContext = {
  type: "agent", companyUuid: company, actorUuid: "agent-1", roles: ["admin_agent"], permissions: ["design:admin"], agentName: "A",
};
const forbidden = { status: 403 };

beforeEach(() => {
  resetMemoryPrisma();
  resetDesignProvidersForTests();
  logLines.length = 0;
  vi.stubEnv("DESIGN_CREDENTIALS_KEY", KEY);
});
afterEach(() => vi.unstubAllEnvs());

const enable = () => updateProviderConfig(admin, "fake", { enabled: true });
const dump = (v: unknown) => JSON.stringify(v);

describe("config.service permissions", () => {
  it.each([["design admin agent", agent], ["project admin without workspaceAdmin", projectAdmin], ["regular user", regular]])(
    "refuses %s with 403 and stores nothing", async (_name, auth: AuthContext) => {
      await expect(updateProviderConfig(auth, "fake", { enabled: true })).rejects.toMatchObject(forbidden);
      await expect(updateProviderConfig(auth, "fake", { config: {} })).rejects.toMatchObject(forbidden);
      await expect(getConfigForAdmin(auth, "fake")).rejects.toMatchObject(forbidden);
      expect(memoryPrisma.designPluginConfig.all()).toEqual([]);
    });

  it("lets a workspace admin enable, disable and edit config", async () => {
    expect(await enable()).toMatchObject({ providerId: "fake", enabled: true, config: {} });
    expect(await isProviderEnabled(company, "fake")).toBe(true);
    const saved = await updateProviderConfig(admin, "fake", { config: { mcpUrl: "https://mcp.example.com/x/" } });
    expect(saved).toMatchObject({ enabled: true, config: { mcpUrl: "https://mcp.example.com/x" } });
    expect(await updateProviderConfig(admin, "fake", { enabled: false })).toMatchObject({ enabled: false, config: { mcpUrl: "https://mcp.example.com/x" } });
    expect(await isProviderEnabled(company, "fake")).toBe(false);
    expect(memoryPrisma.designPluginConfig.all()[0]).toMatchObject({ updatedByUuid: "admin-1" });
  });

  it("an enabled-only save writes only enabled and never re-validates the stored config", async () => {
    await updateProviderConfig(admin, "fake", { enabled: true, config: { mcpUrl: "https://mcp.example.com/a" } });
    memoryPrisma.designPluginConfig.all()[0].config = { legacyKey: "no longer valid" };
    expect(await updateProviderConfig(admin, "fake", { enabled: false })).toMatchObject({ enabled: false, config: { legacyKey: "no longer valid" } });
  });

  it("validates through the provider before saving", async () => {
    await expect(updateProviderConfig(admin, "fake", { config: { mcpUrl: "javascript:alert(1)" } })).rejects.toMatchObject({ status: 422 });
    await expect(updateProviderConfig(admin, "fake", { config: { surprise: "x" } })).rejects.toMatchObject({ status: 422 });
    await expect(updateProviderConfig(admin, "fake", { enabled: "yes" })).rejects.toMatchObject({ status: 422 });
    await expect(updateProviderConfig(admin, "fake", {})).rejects.toMatchObject({ status: 422 });
    expect(memoryPrisma.designPluginConfig.all()).toEqual([]);
  });

  it("404s an unknown provider", async () => {
    await expect(updateProviderConfig(admin, "nope", { enabled: true })).rejects.toMatchObject({ status: 404 });
  });
});

const credentialAdmin = { ...regular, workspaceAdmin: true };

describe("credential.service", () => {
  it("lets workspace admins and agents set, replace and revoke their own token; responses carry status only", async () => {
    await enable();
    for (const auth of [credentialAdmin, agent]) {
      const first = await setOwnCredential(auth, "fake", { token: TOKEN, scope: "read" });
      expect(Object.keys(first).sort()).toEqual(["expiresAt", "linked", "scope", "updatedAt"]);
      expect(first).toMatchObject({ linked: true, scope: "read" });
      expect(await setOwnCredential(auth, "fake", { token: `${TOKEN}-2`, scope: "write" })).toMatchObject({ scope: "write" });
      expect(await getOwnCredentialStatus(auth, "fake")).toMatchObject({ linked: true, scope: "write" });
      expect(await revokeCredential(auth, "fake")).toEqual({ linked: false, scope: null, expiresAt: null, updatedAt: null });
      expect(await getOwnCredentialStatus(auth, "fake")).toMatchObject({ linked: false });
    }
  });

  it("never sends a stored token to a different OpenPencil server, even across a concurrent switch", async () => {
    vi.stubEnv("DESIGN_PLUGIN_OPENPENCIL_ENABLED", "true");
    const providerId = "openpencil";
    const actor = { actorType: "user" as const, actorUuid: admin.actorUuid };
    const server = (baseUrl: string) => updateProviderConfig(admin, providerId, {
      enabled: true, config: { baseUrl, workspaceId: "8f59cdc2-f077-4dfa-90df-efb686f9164c" },
    });
    const call = () => callDesignProvider({ companyUuid: company, providerId, actors: [actor] },
      (provider, ctx) => provider.resolve(ctx, "b68eb237-f651-40a7-92e3-4ec3eac8d24d"));
    const a = "https://pencil.example/a";
    const b = "https://pencil.example/b";
    await server(a + "/");
    await setOwnCredential(admin, providerId, { token: TOKEN, scope: "write", expectedBaseUrl: a });
    await server(a);
    expect(await getCredentialForActor(company, providerId, actor)).toBe(TOKEN);
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 404 }));
    try {
      await server(b);
      await expect(setOwnCredential(admin, providerId, { token: TOKEN, scope: "write", expectedBaseUrl: a })).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(setOwnCredential(admin, providerId, { token: TOKEN, scope: "write" })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await getOwnCredentialStatus(admin, providerId)).toMatchObject({ linked: false });
      expect((await listOwnCredentialStatuses(admin)).get(providerId)?.linked).toBe(false);
      expect(await listProviderCredentials(admin, providerId)).toMatchObject([{ linked: false }]);
      expect(await call()).toMatchObject({ ok: false, code: "auth" });
      // The call already read B when another admin switches the configuration back to A.
      const find = memoryPrisma.designCredential.findUnique;
      vi.spyOn(memoryPrisma.designCredential, "findUnique").mockImplementationOnce(async args => {
        await server(a);
        return find(args);
      });
      expect(await call()).toMatchObject({ ok: false, code: "auth" });
      expect(fetch).not.toHaveBeenCalled();
      await server(b);
      await setOwnCredential(admin, providerId, { token: "replacement", scope: "write", expectedBaseUrl: b });
      await call();
      expect(fetch).toHaveBeenCalledWith(expect.stringContaining(b + "/api/"), expect.objectContaining({ headers: { Authorization: "Bearer replacement" } }));
    } finally {
      fetch.mockRestore();
      vi.restoreAllMocks();
    }
  });

  it("tells an agent and a person how to confirm the OpenPencil server, and names the configured address to neither", async () => {
    vi.stubEnv("DESIGN_PLUGIN_OPENPENCIL_ENABLED", "true");
    const baseUrl = "https://pencil.example/current";
    await updateProviderConfig(admin, "openpencil", { enabled: true, config: { baseUrl, workspaceId: "8f59cdc2-f077-4dfa-90df-efb686f9164c" } });
    const refusal = async (auth: AuthContext, expectedBaseUrl?: string) => {
      const error = await setOwnCredential(auth, "openpencil", { token: TOKEN, scope: "write", expectedBaseUrl }).then(() => null, (e: Error) => e);
      expect(error).toMatchObject({ code: "CONFLICT", status: 409 });
      expect(error!.message).not.toContain("pencil.example");
      return error!.message;
    };
    // Missing, different, and the MCP address an agent can read but must not use.
    for (const expected of [undefined, "https://pencil.example/old", baseUrl + "/mcp"]) {
      expect(await refusal(agent, expected)).toBe(
        "Confirm the current OpenPencil server before saving a token. Send its address as expectedBaseUrl. " +
        "The workspace administrator gives you that address along with the design:admin grant; don't take it from agentConnection.");
      expect(await refusal(admin, expected)).toBe(
        "Confirm the current OpenPencil server before saving a token. Reload Settings and save again, or send the address shown there as expectedBaseUrl.");
    }
    expect(memoryPrisma.designCredential.all()).toEqual([]);
    expect(await setOwnCredential(agent, "openpencil", { token: TOKEN, scope: "write", expectedBaseUrl: baseUrl })).toMatchObject({ linked: true });
  });

  it("stores ciphertext only and decrypts for the owning actor", async () => {
    await enable();
    await setOwnCredential(agent, "fake", { token: TOKEN, scope: "read" });
    const [row] = memoryPrisma.designCredential.all();
    expect(row.secret).toMatch(/^v1:/);
    expect(row.secret).not.toContain(TOKEN);
    expect(await getCredentialForActor(company, "fake", { actorType: "agent", actorUuid: "agent-1" })).toBe(TOKEN);
    expect(await getCredentialForActor(company, "fake", { actorType: "user", actorUuid: "agent-1" })).toBeUndefined();
  });

  it("never lets the plaintext reach a response, a listing or a log line", async () => {
    await enable();
    const results = [
      await setOwnCredential(credentialAdmin, "fake", { token: TOKEN, scope: "write" }),
      await getOwnCredentialStatus(credentialAdmin, "fake"),
      await listProviderCredentials(admin, "fake"),
      await agentConnectionFor(company, "fake"),
    ];
    await revokeCredential(admin, "fake", { actorType: "user", actorUuid: "user-1" });
    expect(dump(results)).not.toContain(TOKEN);
    expect(dump(logLines)).not.toContain(TOKEN);
    expect(dump(results)).not.toContain("secret");
  });

  it("fails clearly and stores nothing when DESIGN_CREDENTIALS_KEY is unset", async () => {
    await enable();
    vi.stubEnv("DESIGN_CREDENTIALS_KEY", "");
    await expect(setOwnCredential(credentialAdmin, "fake", { token: TOKEN, scope: "read" }))
      .rejects.toMatchObject({ status: 503, message: expect.stringContaining("DESIGN_CREDENTIALS_KEY") });
    expect(memoryPrisma.designCredential.all()).toEqual([]);
  });

  describe("other people's tokens", () => {
    const owner: UserAuthContext = { ...regular, actorUuid: "owner-1" };
    const tokenOf = (actorType: "user" | "agent", actorUuid: string) => ({ actorType, actorUuid });
    const stored = () => memoryPrisma.designCredential.all().map((r) => `${r.companyUuid}:${r.actorType}:${r.actorUuid}`);
    const refusal = (run: Promise<unknown>) => run.then(() => "allowed", (e) => ({ status: e.status, code: e.code, message: e.message }));

    beforeEach(async () => {
      await enable();
      memoryPrisma.agent.seed({ uuid: "agent-1", companyUuid: company, name: "A", ownerUuid: "owner-1" });
      memoryPrisma.agent.seed({ uuid: "agent-2", companyUuid: company, name: "B", ownerUuid: "user-1" });
      memoryPrisma.agent.seed({ uuid: "agent-3", companyUuid: company, name: "C", ownerUuid: null });
      for (const actor of [tokenOf("user", "user-1"), tokenOf("agent", "agent-1"), tokenOf("agent", "agent-2"), tokenOf("agent", "agent-3")]) {
        memoryPrisma.designCredential.seed({ companyUuid: company, providerId: "fake", ...actor, secret: "v1:x", scope: "read", expiresAt: null });
      }
      memoryPrisma.designCredential.seed({ companyUuid: "company-2", providerId: "fake", ...tokenOf("agent", "agent-1"), secret: "v1:x", scope: "read", expiresAt: null });
    });

    it.each<[string, AuthContext]>([
      ["an agent with design:admin", { ...agent, ownerUuid: "owner-1" } as AgentAuthContext],
      ["an agent without it", { ...agent, permissions: [] } as AgentAuthContext],
      ["a user who is not a workspace admin", projectAdmin],
      ["an agent owner", owner],
      ["an allow-listed user without local accounts", { ...projectAdmin, localAuthEnabled: false } as UserAuthContext],
    ])("refuses %s, with one answer for any target, and deletes nothing", async (_name, auth) => {
      vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", "padmin-1");
      const before = stored();
      await expect(listProviderCredentials(auth, "fake")).rejects.toMatchObject(forbidden);
      const answers = [];
      for (const target of [
        tokenOf("user", "user-1"), tokenOf("agent", "agent-2"), tokenOf("agent", "agent-3"),
        tokenOf("user", "no-token"), tokenOf("agent", "no-such-agent"), tokenOf("user", "agent-1"),
      ]) answers.push(await refusal(revokeCredential(auth, "fake", target)));
      expect(answers[0]).toMatchObject({ status: 403, code: "FORBIDDEN" });
      expect(new Set(answers.map(dump)).size).toBe(1);
      expect(stored()).toEqual(before);
    });

    it("lets a workspace admin list and revoke every token in the company, and only there", async () => {
      const listed = await listProviderCredentials(admin, "fake");
      expect(listed.map((c) => c.actorUuid).sort()).toEqual(["agent-1", "agent-2", "agent-3", "user-1"]);
      for (const { actorType, actorUuid } of listed) await revokeCredential(admin, "fake", { actorType, actorUuid });
      expect(stored()).toEqual(["company-2:agent:agent-1"]);
    });

    it("lets a user revoke the token of an agent they own, linked or not", async () => {
      const before = stored();
      for (let i = 0; i < 2; i++) {
        expect(await revokeCredential(owner, "fake", tokenOf("agent", "agent-1"))).toMatchObject({ linked: false });
      }
      expect(stored()).toEqual(before.filter((row) => row !== `${company}:agent:agent-1`));
    });

    it("refuses an agent that names another agent with the same owner", async () => {
      memoryPrisma.agent.seed({ uuid: "agent-4", companyUuid: company, name: "D", ownerUuid: "owner-1" });
      memoryPrisma.designCredential.seed({ companyUuid: company, providerId: "fake", ...tokenOf("agent", "agent-4"), secret: "v1:x", scope: "read", expiresAt: null });
      const caller: AgentAuthContext = { ...agent, ownerUuid: "owner-1" };
      await expect(revokeCredential(caller, "fake", tokenOf("agent", "agent-4"))).rejects.toMatchObject(forbidden);
      expect(stored()).toContain(`${company}:agent:agent-4`);
    });

    it("treats a caller who names themselves as revoking their own token", async () => {
      await revokeCredential(agent, "fake", tokenOf("agent", "agent-1"));
      expect(stored()).not.toContain(`${company}:agent:agent-1`);
      await expect(revokeCredential(regular, "fake", tokenOf("user", "user-1"))).rejects.toMatchObject(forbidden);
      expect(stored()).toContain(`${company}:user:user-1`);
    });
  });

  it("rejects bad input and disabled or unknown providers without storing", async () => {
    await expect(setOwnCredential(credentialAdmin, "fake", { token: TOKEN, scope: "read" })).rejects.toMatchObject({ status: 409 });
    await expect(setOwnCredential(credentialAdmin, "nope", { token: TOKEN, scope: "read" })).rejects.toMatchObject({ status: 404 });
    await enable();
    for (const input of [
      { token: "", scope: "read" }, { token: "has space", scope: "read" }, { token: 5, scope: "read" },
      { token: TOKEN, scope: "admin" }, { token: TOKEN, scope: "read", expiresAt: "2001-01-01" },
      { token: TOKEN, scope: "read", expiresAt: "garbage" },
    ]) {
      await expect(setOwnCredential(credentialAdmin, "fake", input)).rejects.toMatchObject({ status: 422 });
    }
    expect(memoryPrisma.designCredential.all()).toEqual([]);
  });

  it("treats an expired token as not linked, in status and for provider calls", async () => {
    await enable();
    await setOwnCredential(credentialAdmin, "fake", { token: TOKEN, scope: "read", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    memoryPrisma.designCredential.all()[0].expiresAt = new Date(Date.now() - 1000);
    expect(await getCredentialForActor(company, "fake", { actorType: "user", actorUuid: "user-1" })).toBeUndefined();
    expect(await getOwnCredentialStatus(credentialAdmin, "fake")).toMatchObject({ linked: false });
  });

  it("does not hand out a credential while the provider is disabled", async () => {
    await enable();
    await setOwnCredential(credentialAdmin, "fake", { token: TOKEN, scope: "read" });
    const actor = { actorType: "user" as const, actorUuid: "user-1" };
    expect(await getCredentialForActor(company, "fake", actor)).toBe(TOKEN);
    await updateProviderConfig(admin, "fake", { enabled: false });
    expect(await getCredentialForActor(company, "fake", actor)).toBeUndefined();
  });

  it("names an invalid key distinctly from a missing one and 404s an unknown provider's actor list", async () => {
    await enable();
    vi.stubEnv("DESIGN_CREDENTIALS_KEY", "not-a-key");
    await expect(setOwnCredential(credentialAdmin, "fake", { token: TOKEN, scope: "read" }))
      .rejects.toMatchObject({ status: 503, message: expect.stringContaining("is invalid") });
    await expect(listProviderCredentials(admin, "nope")).rejects.toMatchObject({ status: 404 });
  });

  it("removes an actor's rows on delete and leaves others", async () => {
    await enable();
    await setOwnCredential(credentialAdmin, "fake", { token: TOKEN, scope: "read" });
    await setOwnCredential(agent, "fake", { token: TOKEN, scope: "read" });
    await deleteActorCredentials(memoryPrisma, company, { actorType: "agent", actorUuid: "agent-1" });
    expect(memoryPrisma.designCredential.all().map((r) => r.actorUuid)).toEqual(["user-1"]);
  });
});

describe("connection.service", () => {
  it("returns nothing until the provider is enabled, then honours the admin mcpUrl override", async () => {
    expect(await agentConnectionFor(company, "fake")).toBeNull();
    await enable();
    expect(await agentConnectionFor(company, "fake")).toMatchObject({ serverName: "fake-design", url: "https://fake-design.example/mcp" });
    await updateProviderConfig(admin, "fake", { config: { mcpUrl: "https://mcp.example.com/custom" } });
    const hint = await agentConnectionFor(company, "fake");
    expect(hint?.url).toBe("https://mcp.example.com/custom");
    expect(hint?.setup?.claudeCode).toContain("https://mcp.example.com/custom");
    expect(hint?.setup?.claudeCode).toContain("<YOUR_DESIGN_TOKEN>");
  });

  it("never contains a stored credential", async () => {
    await enable();
    await setOwnCredential(credentialAdmin, "fake", { token: TOKEN, scope: "write" });
    await setOwnCredential(agent, "fake", { token: `${TOKEN}-agent`, scope: "read" });
    expect(dump(await agentConnectionFor(company, "fake"))).not.toContain("PLAINTEXT");
  });
});
