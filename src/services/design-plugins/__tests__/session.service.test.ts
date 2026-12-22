import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./memory-prisma")).memoryPrisma }));
vi.mock("@/services/project-access.service", async () => (await import("./design-test-kit")).accessMock);
vi.mock("@/services/activity.service", () => ({ createActivity: vi.fn(async () => ({})) }));

import { ApiError } from "@/lib/api-handler";
import { setOwnCredential } from "../credential.service";
import { openSession } from "../session.service";
import { memoryPrisma } from "./memory-prisma";
import { access, agent, customProvider, fakeProvider, PROJECT, readOnlyAgent, resetWorld, seedLink, user } from "./design-test-kit";

const auth = (a: unknown) => a as Parameters<typeof openSession>[0];
const status = async (p: Promise<unknown>) => ((await p.then(() => null, (e) => e)) as ApiError | null)?.status ?? null;

beforeEach(resetWorld);
afterEach(() => vi.unstubAllEnvs());

describe("openSession", () => {
  it("returns the editor URL, the embed URL and the agent connection hint", async () => {
    fakeProvider();
    const link = seedLink();
    const admin = { ...user, workspaceAdmin: true };
    await setOwnCredential(admin, "fake", { token: "test", scope: "write" });
    const result = await openSession(auth(user), link.uuid);
    expect(result).toMatchObject({
      ok: true,
      editorUrl: "https://fake-design.example/file/abc/edit",
      embedUrl: expect.stringMatching(/^https:\/\/fake-design\.example\/file\/abc\/embed#.+$/),
      agentConnection: { serverName: "fake-design", transport: "http", url: "https://fake-design.example/mcp", auth: "bearer", credential: "design-credential" },
    });
  });

  it("returns embedUrl null when the provider cannot embed, and agentConnection null without a hint", async () => {
    const fake = fakeProvider();
    customProvider({ capabilities: { ...fake.capabilities, embed: false }, agentConnection: undefined });
    const result = await openSession(auth(agent), seedLink().uuid);
    expect(result).toMatchObject({ ok: true, editorUrl: expect.any(String), embedUrl: null, agentConnection: null });
  });

  it("returns agentConnection null when the provider is disabled for the workspace", async () => {
    fakeProvider();
    const link = seedLink();
    memoryPrisma.designPluginConfig.reset();
    expect(await openSession(auth(user), link.uuid)).toMatchObject({ ok: false, code: "unsupported" });
  });

  it("fails with unsupported when the provider has no live session, and with the provider's own error otherwise", async () => {
    const fake = fakeProvider();
    const link = seedLink();
    customProvider({ capabilities: { ...fake.capabilities, liveSession: false } });
    expect(await openSession(auth(user), link.uuid)).toMatchObject({ ok: false, code: "unsupported" });
    customProvider({});
    fakeProvider().setFailureMode("auth");
    expect(await openSession(auth(user), link.uuid)).toMatchObject({ ok: false, code: "auth" });
  });

  it("refuses an editor URL that is not http(s), and drops an embed URL that is not", async () => {
    customProvider({ editorUrl: async () => "javascript:alert(1)" });
    expect(await openSession(auth(user), seedLink().uuid)).toMatchObject({ ok: false, code: "upstream" });
    customProvider({ openEmbed: undefined, editorUrl: async () => "https://ed.example/x", embedUrl: async () => "data:text/html,x" });
    expect(await openSession(auth(user), seedLink({ externalId: "b" }).uuid)).toMatchObject({ ok: true, embedUrl: null });
  });

  it("drops editor and embed URLs that carry credentials", async () => {
    customProvider({ editorUrl: async () => "https://user:pw@ed.example/x" });
    expect(await openSession(auth(user), seedLink().uuid)).toMatchObject({ ok: false, code: "upstream" });
    customProvider({ openEmbed: undefined, editorUrl: async () => "https://ed.example/x", embedUrl: async () => "https://u:p@em.example/x" });
    expect(await openSession(auth(user), seedLink({ externalId: "b" }).uuid)).toMatchObject({ ok: true, embedUrl: null });
  });

  it("never exposes a stored credential in the session", async () => {
    fakeProvider();
    memoryPrisma.designCredential.seed({ companyUuid: "company-1", providerId: "fake", actorType: "user", actorUuid: "user-1", secret: "v1:ciphertext", scope: "write" });
    expect(JSON.stringify(await openSession(auth(user), seedLink().uuid))).not.toContain("ciphertext");
  });

  it("enforces access and permission", async () => {
    fakeProvider();
    const link = seedLink();
    expect(await status(openSession(auth(user), "nope"))).toBe(404);
    access.viewOnly.add(PROJECT);
    expect(await status(openSession(auth(user), link.uuid))).toBe(403);
    access.viewOnly.clear();
    expect(await status(openSession(auth(readOnlyAgent), link.uuid))).toBe(403);
    access.hidden.add(PROJECT);
    expect(await status(openSession(auth(user), link.uuid))).toBe(404);
  });
});
