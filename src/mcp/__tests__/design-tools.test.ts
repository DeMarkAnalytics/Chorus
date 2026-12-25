import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", async () => ({ prisma: (await import("@/services/design-plugins/__tests__/memory-prisma")).memoryPrisma }));
vi.mock("@/services/project-access.service", async () => (await import("@/services/design-plugins/__tests__/design-test-kit")).accessMock);
vi.mock("@/services/activity.service", () => ({ createActivity: vi.fn(async () => ({})) }));

import type { z } from "zod";
import type { AgentAuthContext } from "@/types/auth";
import { setOwnCredential } from "@/services/design-plugins/credential.service";
import { resetDesignProvidersForTests } from "@/services/design-plugins/registry";
import { memoryPrisma } from "@/services/design-plugins/__tests__/memory-prisma";
import { access, COMPANY, customProvider, fakeProvider, PROJECT, resetWorld, seedLink } from "@/services/design-plugins/__tests__/design-test-kit";
import { registerDesignTools } from "../tools/design";

type Handler = (input: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;
interface Registered { handler: Handler; inputSchema: z.ZodObject<z.ZodRawShape>; description: string }

const AGENT_UUID = "11111111-1111-4111-8111-111111111111";
const agentAuth = (permissions: AgentAuthContext["permissions"] = ["design:read", "design:write", "document:write"]): AgentAuthContext => ({
  type: "agent", companyUuid: COMPANY, actorUuid: AGENT_UUID, agentName: "A", roles: [], permissions,
});
const asService = (a: AgentAuthContext) => a as never;

function tools(auth = agentAuth()) {
  const registered = new Map<string, Registered>();
  const server = {
    registerTool: (name: string, config: { description: string; inputSchema: Registered["inputSchema"] }, handler: Handler) => {
      registered.set(name, { handler, inputSchema: config.inputSchema, description: config.description });
    },
  };
  registerDesignTools(server as never, auth);
  const call = async (name: string, input: Record<string, unknown> = {}) => {
    const result = await registered.get(name)!.handler(input);
    return { isError: result.isError ?? false, body: JSON.parse(result.content[0].text) as Record<string, any> };
  };
  return { registered, call };
}

const LINK_INPUT = { providerId: "fake", urlOrId: "abc", proposalUuid: "p1" };
const AUTH_ROUTE = "PUT /api/design/credentials/[providerId]";
const AUTH_HINT = "Ask your workspace administrator to arrange credential setup for this same agent. " +
  "PUT /api/design/credentials/[providerId] requires design:admin and only stores credentials for the caller.";
const ADDRESS_HINT = "For this provider it also needs expectedBaseUrl: the server address, which the administrator gives you along with the grant. " +
  "Don't take it from agentConnection.";
const NO_TOKENS = "Never pass tokens through MCP.";
const linkCredential = () => setOwnCredential(asService(agentAuth(["design:admin"])), "fake", { token: "agent-secret-token", scope: "write" });

beforeEach(() => {
  resetWorld();
  fakeProvider();
});
afterEach(() => vi.unstubAllEnvs());

describe("registration", () => {
  it("registers the five write tools only with design:write, and the three reads with design:read", () => {
    expect([...tools().registered.keys()].sort()).toEqual([
      "chorus_design_create", "chorus_design_link", "chorus_design_list_assets", "chorus_design_list_links", "chorus_design_list_providers",
      "chorus_design_open_session", "chorus_design_snapshot", "chorus_design_unlink",
    ]);
    expect([...tools(agentAuth(["design:read"])).registered.keys()].sort()).toEqual(["chorus_design_list_assets", "chorus_design_list_links", "chorus_design_list_providers"]);
    expect(tools(agentAuth(["task:write"])).registered.size).toBe(0);
  });

  it("accepts no token, secret or credential input", () => {
    for (const { inputSchema } of tools().registered.values()) {
      expect(Object.keys(inputSchema.shape).filter((key) => /token|secret|credential|password/i.test(key))).toEqual([]);
    }
  });

  it("tells agents to edit the canvas through the design tool's MCP using the hint", () => {
    const { registered } = tools();
    for (const name of ["chorus_design_list_providers", "chorus_design_link", "chorus_design_create", "chorus_design_open_session"]) {
      expect(registered.get(name)!.description).toMatch(/design tool's own MCP server using the agentConnection hint/);
    }
  });
});

describe("chorus_design_list_providers", () => {
  it("returns the agentConnection hint and the agent's credential status, never a token", async () => {
    await linkCredential();
    const { call } = tools();
    const { body } = await call("chorus_design_list_providers");
    expect(body.providers).toHaveLength(1);
    expect(body.providers[0]).toMatchObject({
      id: "fake", enabled: true, capabilities: { listAssets: true }, credential: { linked: true, scope: "write" },
      agentConnection: { serverName: "fake-design", url: "https://fake-design.example/mcp", credential: "design-credential" },
    });
    expect(JSON.stringify(body)).not.toContain("agent-secret-token");
  });

  it("returns agentConnection null when the provider has no hint or is disabled", async () => {
    customProvider({ agentConnection: undefined });
    const { call } = tools();
    expect((await call("chorus_design_list_providers")).body.providers[0]).toMatchObject({ enabled: true, agentConnection: null, credential: { linked: false } });

    memoryPrisma.designPluginConfig.reset();
    expect((await call("chorus_design_list_providers")).body.providers[0]).toMatchObject({ enabled: false, agentConnection: null });
  });

  it("passes the hint builder no credential", async () => {
    await linkCredential();
    const seen: unknown[] = [];
    customProvider({ agentConnection: (ctx) => { seen.push(ctx); return null; } });
    await tools().call("chorus_design_list_providers");
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toHaveProperty("credential");
  });
});

describe("chorus_design_list_assets", () => {
  it("pages file frames using only design:read and project viewer access", async () => {
    access.viewOnly.add(PROJECT);
    const { call } = tools(agentAuth(["design:read"]));
    const { body } = await call("chorus_design_list_assets", { linkUuid: seedLink().uuid, page: 2, pageSize: 1 });
    expect(body).toMatchObject({
      assets: [{ providerId: "fake", externalId: "abc/frame-2", kind: "frame" }],
      page: 2, pageSize: 1, returned: 1, total: 2,
    });
  });

  it("checks project access before fetching frames and reports unsupported providers", async () => {
    const { call } = tools(agentAuth(["design:read"]));
    const input = { linkUuid: seedLink().uuid, page: 1, pageSize: 20 };
    customProvider({ listAssets: undefined });
    access.hidden.add(PROJECT);
    await expect(call("chorus_design_list_assets", input)).rejects.toMatchObject({ status: 404 });
    access.hidden.clear();
    expect(await call("chorus_design_list_assets", input)).toMatchObject({ isError: true, body: { code: "unsupported" } });
  });

  it("omits frame URLs and provider-private fields", async () => {
    customProvider({ listAssets: async () => [{
      providerId: "fake", externalId: "abc/frame-1", kind: "frame",
      url: "https://fake-design.example/doc?token=SECRET#SECRET", embedGrant: "SECRET",
    }] });
    const { body } = await tools().call("chorus_design_list_assets", { linkUuid: seedLink().uuid, page: 1, pageSize: 20 });
    expect(body.assets[0]).not.toHaveProperty("url");
    expect(JSON.stringify(body)).not.toContain("SECRET");
  });
});

describe("credential handling", () => {
  it.each([
    ["chorus_design_link", () => LINK_INPUT],
    ["chorus_design_create", () => ({ providerId: "fake", title: "New", proposalUuid: "p1" })],
    ["chorus_design_snapshot", () => ({ linkUuid: seedLink().uuid })],
    ["chorus_design_open_session", () => ({ linkUuid: seedLink().uuid })],
  ])("%s without a credential returns an auth error naming the credentials route and calls no provider", async (name, input) => {
    const resolve = vi.fn();
    customProvider({ resolve, createFile: resolve, snapshot: resolve, editorUrl: resolve });
    const { isError, body } = await tools().call(name, input());
    expect(isError).toBe(true);
    expect(body).toMatchObject({ ok: false, code: "auth" });
    expect(body.message).toContain(AUTH_ROUTE);
    expect(body.message).toContain("design:admin");
    expect(body.message).toContain("same agent");
    // The fake provider's token needs no server address, so its hint doesn't mention one.
    expect(body).toEqual({ ok: false, code: "auth", message: `No usable credential is stored for the fake design provider. ${AUTH_HINT} ${NO_TOKENS}` });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("hides a link in an inaccessible project behind the access error, not the credential error", async () => {
    const link = seedLink();
    access.hidden.add(PROJECT);
    for (const name of ["chorus_design_snapshot", "chorus_design_open_session"]) {
      await expect(tools().call(name, { linkUuid: link.uuid })).rejects.toMatchObject({ status: 404 });
    }
  });

  it("treats a stored token that no longer decrypts as missing and calls no provider", async () => {
    await linkCredential();
    vi.stubEnv("DESIGN_CREDENTIALS_KEY", Buffer.alloc(32, 9).toString("base64"));
    const resolve = vi.fn();
    customProvider({ resolve });
    const { isError, body } = await tools().call("chorus_design_link", LINK_INPUT);
    expect(isError).toBe(true);
    expect(body).toMatchObject({ ok: false, code: "auth" });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("reports a provider the workspace has not enabled as unsupported, not as a credential problem", async () => {
    memoryPrisma.designPluginConfig.reset();
    const { isError, body } = await tools().call("chorus_design_link", LINK_INPUT);
    expect(isError).toBe(true);
    expect(body).toMatchObject({ ok: false, code: "unsupported" });
  });

  it("treats an expired credential as missing", async () => {
    await setOwnCredential(asService(agentAuth(["design:admin"])), "fake", { token: "t", scope: "write", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3_600_000 });
    try {
      const { body } = await tools().call("chorus_design_link", LINK_INPUT);
      expect(body).toMatchObject({ ok: false, code: "auth" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the route when the provider itself rejects the token", async () => {
    await linkCredential();
    fakeProvider().setFailureMode("auth");
    const { isError, body } = await tools().call("chorus_design_link", LINK_INPUT);
    expect(isError).toBe(true);
    expect(body.code).toBe("auth");
    expect(body.message).toContain(AUTH_ROUTE);
    expect(JSON.stringify(body)).not.toContain("agent-secret-token");
  });

  describe("for OpenPencil, whose token belongs to one server", () => {
    const baseUrl = "https://pencil.example/cloud";
    const document = "b68eb237-f651-40a7-92e3-4ec3eac8d24d";
    const openPencilLink = () => seedLink({ providerId: "openpencil", externalId: document, url: `${baseUrl}/documents/${document}` }).uuid;

    beforeEach(() => {
      vi.stubEnv("DESIGN_PLUGIN_OPENPENCIL_ENABLED", "true");
      resetDesignProvidersForTests();
      memoryPrisma.designPluginConfig.seed({
        companyUuid: COMPANY, providerId: "openpencil", enabled: true, updatedByUuid: "admin",
        config: { baseUrl, workspaceId: "8f59cdc2-f077-4dfa-90df-efb686f9164c" },
      });
    });

    it.each([
      ["chorus_design_link", () => ({ providerId: "openpencil", urlOrId: document, proposalUuid: "p1" })],
      ["chorus_design_create", () => ({ providerId: "openpencil", title: "New", proposalUuid: "p1" })],
      ["chorus_design_snapshot", () => ({ linkUuid: openPencilLink() })],
      ["chorus_design_open_session", () => ({ linkUuid: openPencilLink() })],
    ])("%s without a credential says the administrator gives the server address with the grant, and never names it", async (name, input) => {
      const fetch = vi.spyOn(globalThis, "fetch");
      const { isError, body } = await tools().call(name, input());
      expect(isError).toBe(true);
      expect(body).toEqual({ ok: false, code: "auth", message: `No usable credential is stored for the openpencil design provider. ${AUTH_HINT} ${ADDRESS_HINT} ${NO_TOKENS}` });
      expect(JSON.stringify(body)).not.toContain("pencil.example");
      expect(fetch).not.toHaveBeenCalled();
    });

    it("says the same when OpenPencil itself rejects the token", async () => {
      await setOwnCredential(asService(agentAuth(["design:admin"])), "openpencil", { token: "agent-secret-token", scope: "write", expectedBaseUrl: baseUrl });
      vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 401 }));
      const { body } = await tools().call("chorus_design_link", { providerId: "openpencil", urlOrId: document, proposalUuid: "p1" });
      expect(body).toEqual({ ok: false, code: "auth", message: `Check the OpenPencil token and document permissions. ${AUTH_HINT} ${ADDRESS_HINT} ${NO_TOKENS}` });
    });
  });

  it("reports an unknown provider as not_found rather than a credential problem", async () => {
    const { body } = await tools().call("chorus_design_link", { providerId: "nope", urlOrId: "abc", proposalUuid: "p1" });
    expect(body).toMatchObject({ ok: false, code: "not_found" });
  });
});

describe("tools against the fake provider with the calling agent's credential", () => {
  beforeEach(linkCredential);

  it("chorus_design_link links an existing asset", async () => {
    const seen: (string | undefined)[] = [];
    const fake = fakeProvider();
    customProvider({ resolve: async (ctx, id) => { seen.push(ctx.credential); return fake.resolve(ctx, id); } });
    const { body } = await tools().call("chorus_design_link", { providerId: "fake", urlOrId: "https://fake-design.example/frame/f1", proposalUuid: "p1" });
    expect(body).toMatchObject({ ok: true, link: { externalId: "f1", kind: "frame", proposalUuid: "p1" } });
    expect(seen).toEqual(["agent-secret-token"]);
    expect(JSON.stringify(body)).not.toContain("agent-secret-token");
  });

  it("scrubs credential-bearing URL parts from link, list and session output but keeps other parameters", async () => {
    const dirty = "https://fake-design.example/frame/f1?node-id=1-2&access_token=SECRET-URL-TOKEN#sig=SECRET-FRAGMENT";
    const fake = fakeProvider();
    customProvider({
      resolve: async (ctx, id) => ({ ...(await fake.resolve(ctx, id)), url: dirty }),
      editorUrl: async () => "https://fake-design.example/edit?file=f1&token=SECRET-URL-TOKEN",
      embedUrl: async () => "https://fake-design.example/embed?key=SECRET-URL-TOKEN&view=1",
    });
    const { call } = tools();
    const linked = await call("chorus_design_link", { providerId: "fake", urlOrId: "f1", proposalUuid: "p1" });
    expect(linked.body.link.url).toBe("https://fake-design.example/frame/f1?node-id=1-2");
    const listed = await call("chorus_design_list_links", { proposalUuid: "p1", page: 1, pageSize: 20 });
    expect(listed.body.links[0].url).toBe("https://fake-design.example/frame/f1?node-id=1-2");
    const session = await call("chorus_design_open_session", { linkUuid: linked.body.link.uuid });
    expect(session.body.editorUrl).toBe("https://fake-design.example/edit?file=f1");
    expect(JSON.stringify([linked.body, listed.body, session.body])).not.toContain("SECRET-");
  });

  it("leaves URLs without credential-like parameters byte-for-byte unchanged", async () => {
    const clean = "https://fake-design.example/frame/f1?design=7&assignee=a%20b&node-id=1-2#design-section";
    const fake = fakeProvider();
    customProvider({ resolve: async (ctx, id) => ({ ...(await fake.resolve(ctx, id)), url: clean }) });
    const { body } = await tools().call("chorus_design_link", { providerId: "fake", urlOrId: "f1", proposalUuid: "p1" });
    expect(body.link.url).toBe(clean);
  });

  it("scrubbing a query parameter leaves a plain or hash-routed fragment exactly as it was", async () => {
    const fake = fakeProvider();
    const urls = [
      ["https://fake-design.example/f/1?token=a&node-id=1-2#design-section", "https://fake-design.example/f/1?node-id=1-2#design-section"],
      ["https://fake-design.example/f/1?accessKey=a#/page/2", "https://fake-design.example/f/1#/page/2"],
      ["https://fake-design.example/f/1#/page/2&sig=a&view=1", "https://fake-design.example/f/1#/page/2&view=1"],
    ] as const;
    for (const [i, [dirty, clean]] of urls.entries()) {
      customProvider({ resolve: async (ctx, id) => ({ ...(await fake.resolve(ctx, id)), url: dirty }) });
      const { body } = await tools().call("chorus_design_link", { providerId: "fake", urlOrId: `f${i}`, proposalUuid: "p1" });
      expect(body.link.url).toBe(clean);
    }
  });

  it("chorus_design_create creates a new file and links it", async () => {
    const { body } = await tools().call("chorus_design_create", { providerId: "fake", title: "Login screen", documentUuid: "d1" });
    expect(body).toMatchObject({ ok: true, link: { kind: "file", documentUuid: "d1", providerId: "fake" } });
    expect(memoryPrisma.designLink.all()).toHaveLength(1);
    expect(memoryPrisma.designLink.all()[0]).toMatchObject({ externalId: body.link.externalId, createdByUuid: AGENT_UUID });
  });

  it("chorus_design_create reports unsupported when the provider cannot create", async () => {
    customProvider({ capabilities: { ...fakeProvider().capabilities, create: false } });
    const { isError, body } = await tools().call("chorus_design_create", { providerId: "fake", title: "X", proposalUuid: "p1" });
    expect(isError).toBe(true);
    expect(body.code).toBe("unsupported");
  });

  it("chorus_design_snapshot stores an unpinned manual snapshot and returns a REST path, not bytes", async () => {
    const link = seedLink();
    const { body } = await tools().call("chorus_design_snapshot", { linkUuid: link.uuid });
    expect(body).toMatchObject({ ok: true, snapshot: { trigger: "manual", pinned: false, imageMime: "image/png", createdByUuid: AGENT_UUID } });
    expect(body.snapshot.imageUrl).toMatch(/^\/api\/design\/snapshots\/.+\/image$/);
    expect(body.snapshot).not.toHaveProperty("image");
  });

  it("returns the captured revision and saved time for manual snapshots and explicitly marks unknown saves", async () => {
    const savedAt = new Date("2025-01-15T10:00:00Z");
    const { call } = tools();
    const linkUuid = seedLink().uuid;
    customProvider({ snapshot: async () => ({ tokens: {}, source: { revision: "rev-a", savedAt } }) });
    const manual = await call("chorus_design_snapshot", { linkUuid });
    expect(manual.body.snapshot).toMatchObject({ sourceRevision: "rev-a", sourceSavedAt: savedAt.toISOString() });
    customProvider({ snapshot: async () => ({ tokens: {} }) });
    const unknown = await call("chorus_design_snapshot", { linkUuid });
    expect(unknown.body.snapshot).toMatchObject({ sourceSavedAt: null, saveTimeLabel: "Save time unknown" });
  });

  it("says in the snapshot and list results when an image was stored at reduced size, and only then", async () => {
    const { call } = tools();
    const linkUuid = seedLink().uuid;
    const listed = async () => (await call("chorus_design_list_links", { proposalUuid: "p1", page: 1, pageSize: 20 })).body.links[0];
    const normal = await call("chorus_design_snapshot", { linkUuid });
    expect(normal.body.snapshot).toMatchObject({ imageMime: "image/png", imageReduced: false });
    expect((await listed()).latestSnapshot).toMatchObject({ imageReduced: false });

    customProvider({ snapshot: async () => ({ image: { mime: "image/png", bytes: Buffer.from("png"), reduced: true } }) });
    const reduced = await call("chorus_design_snapshot", { linkUuid });
    expect(reduced.body.snapshot).toMatchObject({ imageMime: "image/png", imageReduced: true });
    memoryPrisma.designSnapshot.seed({ linkUuid, trigger: "proposal_approve", pinned: true, imageMime: "image/png", imageReduced: true, image: Buffer.from("png"), createdByUuid: "u" });
    const link = await listed();
    expect(link.latestSnapshot).toMatchObject({ imageReduced: true });
    expect(link.pinnedSnapshot).toMatchObject({ trigger: "proposal_approve", imageReduced: true });
  });

  it("chorus_design_open_session returns the editor URL and the agentConnection hint", async () => {
    const { body } = await tools().call("chorus_design_open_session", { linkUuid: seedLink().uuid });
    expect(body).toMatchObject({
      ok: true,
      editorUrl: "https://fake-design.example/file/abc/edit",
      embedUrl: null, embedAvailable: true,
      agentConnection: { serverName: "fake-design", transport: "http", auth: "bearer" },
    });
  });

  it("withholds a bare-fragment preview secret across session, list and snapshot results", async () => {
    customProvider({
      openEmbed: async () => ({ grant: "BARE-SECRET", expiresAt: new Date(Date.now() + 90 * 86400_000) }),
      embedUrl: async (_ctx, _ref, grant) => `https://fake-design.example/preview#${grant}`,
    });
    const { call } = tools();
    const linkUuid = seedLink().uuid;
    const session = await call("chorus_design_open_session", { linkUuid });
    expect(session.body).toMatchObject({ ok: true, embedUrl: null, embedAvailable: true });
    const snapshot = await call("chorus_design_snapshot", { linkUuid });
    const list = await call("chorus_design_list_links", { proposalUuid: "p1", page: 1, pageSize: 20 });
    expect(JSON.stringify([session, list, snapshot])).not.toMatch(/BARE-SECRET|embedGrant|\/preview#/);
  });

  it("chorus_design_open_session returns agentConnection null when the provider has no hint", async () => {
    customProvider({ agentConnection: undefined });
    const { body } = await tools().call("chorus_design_open_session", { linkUuid: seedLink().uuid });
    expect(body).toMatchObject({ ok: true, agentConnection: null });
  });

  it("chorus_design_open_session surfaces a provider timeout as an error result", async () => {
    fakeProvider().setFailureMode("timeout");
    const { isError, body } = await tools().call("chorus_design_open_session", { linkUuid: seedLink().uuid });
    expect(isError).toBe(true);
    expect(body.code).toBe("timeout");
  });

  it("chorus_design_unlink removes the link without needing a credential", async () => {
    const link = seedLink();
    const { body } = await tools().call("chorus_design_unlink", { linkUuid: link.uuid });
    expect(body).toEqual({ ok: true, uuid: link.uuid });
    expect(memoryPrisma.designLink.all()).toHaveLength(0);
  });

  it("chorus_design_list_links exposes the pinned snapshot with an artifact URL and no inline bytes", async () => {
    const link = seedLink();
    const png = Buffer.from("not-really-a-png");
    const pinned = memoryPrisma.designSnapshot.seed({ linkUuid: link.uuid, trigger: "proposal_approve", sourceRevision: "r1", sourceSavedAt: new Date("2025-01-15T10:00:00Z"), pinned: true, imageMime: "image/png", image: png, tokens: { a: 1 }, code: "export {}", createdByUuid: "u" });
    memoryPrisma.designSnapshot.seed({ linkUuid: link.uuid, trigger: "manual", pinned: false, imageMime: "image/png", image: png, createdByUuid: "u" });

    const { body } = await tools().call("chorus_design_list_links", { proposalUuid: "p1", page: 1, pageSize: 20 });
    expect(body.links).toHaveLength(1);
    expect(body.links[0].pinnedSnapshot).toMatchObject({ uuid: pinned.uuid, pinned: true, sourceRevision: "r1", sourceSavedAt: "2025-01-15T10:00:00.000Z", imageUrl: `/api/design/snapshots/${pinned.uuid}/image`, imageMime: "image/png" });
    expect(body.links[0].latestSnapshot).toMatchObject({ pinned: false, sourceSavedAt: null, saveTimeLabel: "Save time unknown" });

    const text = JSON.stringify(body);
    expect(text).not.toContain(png.toString("base64"));
    expect(text).not.toContain("not-really-a-png");
    expect(text).not.toContain("export {}");
    for (const snap of [body.links[0].pinnedSnapshot, body.links[0].latestSnapshot]) {
      for (const key of ["image", "tokens", "code"]) expect(snap).not.toHaveProperty(key);
    }
  });

  it("chorus_design_list_links pages its results", async () => {
    for (const id of ["a", "b", "c"]) seedLink({ externalId: id });
    const { body } = await tools().call("chorus_design_list_links", { proposalUuid: "p1", page: 2, pageSize: 2 });
    expect(body).toMatchObject({ page: 2, pageSize: 2, returned: 1, total: 3 });
    expect(body.links).toHaveLength(1);
  });

  it("chorus_design_list_links rejects an ambiguous scope", async () => {
    await expect(tools().call("chorus_design_list_links", { proposalUuid: "p1", documentUuid: "d1", page: 1, pageSize: 20 })).rejects.toMatchObject({ status: 422 });
  });
});
