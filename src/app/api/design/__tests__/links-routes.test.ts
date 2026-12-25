import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockGetAuthContext = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ getAuthContext: (...a: unknown[]) => mockGetAuthContext(...a) }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("@/services/design-plugins/__tests__/memory-prisma")).memoryPrisma }));
vi.mock("@/services/project-access.service", async () => (await import("@/services/design-plugins/__tests__/design-test-kit")).accessMock);
vi.mock("@/services/activity.service", () => ({ createActivity: vi.fn(async () => ({})) }));

import { memoryPrisma } from "@/services/design-plugins/__tests__/memory-prisma";
import { access, agent, customProvider, fakeProvider, PROJECT, readOnlyAgent, resetWorld, seedLink, user } from "@/services/design-plugins/__tests__/design-test-kit";
import { GET as listLinks, POST as postLink } from "../links/route";
import { POST as postCreate } from "../links/create/route";
import { DELETE as deleteLink } from "../links/[uuid]/route";
import { POST as postSnapshot } from "../links/[uuid]/snapshot/route";
import { updateProviderConfig } from "@/services/design-plugins/config.service";
import { getDesignProvider } from "@/services/design-plugins/registry";
import { setOwnCredential } from "@/services/design-plugins/credential.service";
import { GET as getPreview } from "../links/[uuid]/preview/route";
import { POST as postSession } from "../links/[uuid]/session/route";
import { GET as getSnapshot } from "../snapshots/[uuid]/route";
import { GET as getImage } from "../snapshots/[uuid]/image/route";

const req = (url: string, method = "GET", body?: unknown) =>
  new NextRequest(new URL(url, "http://localhost:3000"), { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
const withId = (uuid: string) => ({ params: Promise.resolve({ uuid }) });
const noCtx = { params: Promise.resolve({}) };
const as = (auth: unknown) => mockGetAuthContext.mockResolvedValue(auth);
const PNG = Buffer.from("89504e470d0a1a0a", "hex");

beforeEach(() => {
  resetWorld();
  fakeProvider();
  as(user);
});
afterEach(() => vi.unstubAllEnvs());

describe("link routes", () => {
  it("serves existing previews to people with read access only and never discloses them to an agent key", async () => {
    const row = seedLink();
    const id = withId(row.uuid);
    const preview = () => getPreview(req("/api/design/links/" + row.uuid + "/preview"), id);
    const reader = { ...user, actorUuid: "reader", designer: false };
    const fake = fakeProvider();
    const open = vi.spyOn(fake, "openEmbed");
    const renew = vi.spyOn(fake, "renewEmbed");
    as(reader);
    access.viewOnly.add(PROJECT);
    expect((await (await preview()).json()).data).toEqual({ embedUrl: null, embedReason: "not_opened" });
    expect(open).not.toHaveBeenCalled();
    access.viewOnly.clear();

    const admin = { ...agent, roles: [...agent.roles], permissions: ["design:admin"] };
    await setOwnCredential(admin, "fake", { token: "agent-token", scope: "write" });
    const secret = "bare-share-secret";
    open.mockResolvedValueOnce({ grant: secret, expiresAt: new Date(Date.now() + 60_000) });
    as(agent);
    const session = await postSession(req("/api/design/links/" + row.uuid + "/session", "POST"), id);
    const body = await session.json();
    expect(body.data).toMatchObject({ embedAvailable: true, embedUrl: null });
    const denied = await preview();
    expect(denied.status).toBe(403);
    const listed = await listLinks(req("/api/design/links?proposalUuid=p1"), noCtx);
    expect(JSON.stringify([body, await denied.json(), await listed.json()])).not.toMatch(/bare-share-secret|embedGrant/);

    as(reader);
    access.viewOnly.add(PROJECT);
    const response = await preview();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect((await response.json()).data).toEqual({ embedUrl: "https://fake-design.example/file/abc/embed#" + secret, embedReason: null });
    const copy = seedLink({ embedGrant: row.embedGrant, embedGrantExpiresAt: row.embedGrantExpiresAt });
    expect((await (await getPreview(req("/x"), withId(copy.uuid))).json()).data).toEqual({ embedUrl: null, embedReason: "failed" });
    row.embedGrantExpiresAt = new Date(0);
    expect((await (await preview()).json()).data).toEqual({ embedUrl: null, embedReason: "not_opened" });
    access.hidden.add(PROJECT);
    expect((await preview()).status).toBe(404);
    expect(open).toHaveBeenCalledOnce();
    expect(renew).not.toHaveBeenCalled();
  });

  it("only shares another user's OpenPencil file on explicit request, and shares the creator's own file on load", async () => {
    vi.stubEnv("DESIGN_PLUGIN_OPENPENCIL_ENABLED", "true");
    resetWorld();
    const admin = { ...user, workspaceAdmin: true };
    const provider = getDesignProvider("openpencil")!;
    const config = { baseUrl: "https://cloud.example", workspaceId: "8f59cdc2-f077-4dfa-90df-efb686f9164c" };
    await updateProviderConfig(admin, provider.id, { enabled: true, config });
    await setOwnCredential(admin, provider.id, { token: "design-token", scope: "write", expectedBaseUrl: config.baseUrl });
    const open = vi.spyOn(provider, "openEmbed").mockResolvedValue(null);
    const file = { providerId: provider.id, url: config.baseUrl + "/documents/b68eb237-f651-40a7-92e3-4ec3eac8d24d", externalId: "b68eb237-f651-40a7-92e3-4ec3eac8d24d" };
    const other = seedLink({ ...file, createdByUuid: "another-user" });
    const mine = seedLink({ ...file, createdByUuid: user.actorUuid });
    const request = req("/api/design/links/" + other.uuid + "/session", "POST");
    expect((await (await postSession(request, withId(other.uuid))).json()).data.embedReason).toBe("not_opened");
    expect(open).not.toHaveBeenCalled();
    request.headers.set("X-Design-Session", "share");
    expect((await (await postSession(request, withId(other.uuid))).json()).data.embedReason).toBe("not_saved");
    await postSession(req("/api/design/links/" + mine.uuid + "/session", "POST"), withId(mine.uuid));
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("401 without authentication on every route", async () => {
    as(null);
    const id = withId("x");
    const statuses = [
      (await listLinks(req("/api/design/links?projectUuid=p"), noCtx)).status,
      (await postLink(req("/api/design/links", "POST", {}), noCtx)).status,
      (await postCreate(req("/api/design/links/create", "POST", {}), noCtx)).status,
      (await deleteLink(req("/api/design/links/x", "DELETE"), id)).status,
      (await postSnapshot(req("/api/design/links/x/snapshot", "POST"), id)).status,
      (await postSession(req("/api/design/links/x/session", "POST"), id)).status,
      (await getPreview(req("/api/design/links/x/preview"), id)).status,
      (await getSnapshot(req("/api/design/snapshots/x"), id)).status,
      (await getImage(req("/api/design/snapshots/x/image"), id)).status,
    ];
    expect(statuses).toEqual(Array(9).fill(401));
  });

  it("links a URL (201), lists it, and unlinks it", async () => {
    const created = await postLink(req("/api/design/links", "POST", { proposalUuid: "p1", providerId: "fake", url: "https://fake-design.example/frame/f1" }), noCtx);
    expect(created.status).toBe(201);
    const { data } = await created.json();
    expect(data).toMatchObject({ link: { kind: "frame", externalId: "f1", title: "Fake frame f1" } });
    expect(data).not.toHaveProperty("ok");

    const list = await (await listLinks(req("/api/design/links?proposalUuid=p1"), noCtx)).json();
    expect(list.data.links).toHaveLength(1);
    expect((await deleteLink(req(`/api/design/links/${data.link.uuid}`, "DELETE"), withId(data.link.uuid))).status).toBe(200);
    expect((await listLinks(req("/api/design/links?projectUuid=" + PROJECT), noCtx)).status).toBe(200);
    expect(memoryPrisma.designLink.all()).toEqual([]);
  });

  it("422 for a link without a target or with a bad scope, 404 for a hidden project", async () => {
    expect((await postLink(req("/api/design/links", "POST", { providerId: "fake", url: "x" }), noCtx)).status).toBe(422);
    expect((await listLinks(req("/api/design/links"), noCtx)).status).toBe(422);
    access.hidden.add(PROJECT);
    expect((await listLinks(req("/api/design/links?projectUuid=" + PROJECT), noCtx)).status).toBe(404);
  });

  it("maps provider failures to DESIGN_* codes without a Chorus 401", async () => {
    fakeProvider().setFailureMode("auth");
    const auth = await postLink(req("/api/design/links", "POST", { proposalUuid: "p1", providerId: "fake", url: "x" }), noCtx);
    expect(auth.status).toBe(403);
    // The failure's providerId is for the MCP hint; a REST reply carries the code and message only.
    expect((await auth.json()).error).toEqual({ code: "DESIGN_AUTH", message: expect.any(String) });
    fakeProvider().setFailureMode("timeout");
    expect((await postLink(req("/api/design/links", "POST", { proposalUuid: "p1", providerId: "fake", url: "x" }), noCtx)).status).toBe(504);
    fakeProvider().setFailureMode(null);
    const missing = await postLink(req("/api/design/links", "POST", { proposalUuid: "p1", providerId: "fake", url: "missing-1" }), noCtx);
    expect(missing.status).toBe(404);
    expect((await missing.json()).error.code).toBe("DESIGN_NOT_FOUND");
  });

  it("creates and links a file, and answers 422 DESIGN_UNSUPPORTED when the provider cannot create", async () => {
    const created = await postCreate(req("/api/design/links/create", "POST", { proposalUuid: "p1", providerId: "fake", title: "Checkout" }), noCtx);
    expect(created.status).toBe(201);
    expect((await created.json()).data.link).toMatchObject({ title: "Checkout", externalId: "fake-file-1" });
    customProvider({ capabilities: { ...fakeProvider().capabilities, create: false } });
    const refused = await postCreate(req("/api/design/links/create", "POST", { proposalUuid: "p1", providerId: "fake", title: "Checkout" }), noCtx);
    expect(refused.status).toBe(422);
    expect((await refused.json()).error.code).toBe("DESIGN_UNSUPPORTED");
  });

  it("refreshes (201) and opens a session", async () => {
    const link = seedLink();
    const admin = { ...user, workspaceAdmin: true };
    await setOwnCredential(admin, "fake", { token: "test", scope: "write" });
    const snap = await postSnapshot(req(`/api/design/links/${link.uuid}/snapshot`, "POST"), withId(link.uuid));
    expect(snap.status).toBe(201);
    expect((await snap.json()).data.snapshot).toMatchObject({ trigger: "manual", pinned: false, imageMime: "image/png" });
    const session = await postSession(req(`/api/design/links/${link.uuid}/session`, "POST"), withId(link.uuid));
    expect(session.status).toBe(200);
    expect((await session.json()).data).toMatchObject({ editorUrl: expect.stringContaining("/edit"), embedUrl: expect.stringContaining("/embed"), agentConnection: { serverName: "fake-design" } });
  });

  it("answers 403 for an agent without design:write on mutating routes, and lets a reader list", async () => {
    const link = seedLink();
    as(readOnlyAgent);
    expect((await postCreate(req("/x", "POST", { proposalUuid: "p1", providerId: "fake", title: "Test" }), noCtx)).status).toBe(403);
    expect((await postSession(req("/x", "POST"), withId(link.uuid))).status).toBe(403);
    expect((await postLink(req("/api/design/links", "POST", { proposalUuid: "p1", providerId: "fake", url: "x" }), noCtx)).status).toBe(403);
    expect((await deleteLink(req("/x", "DELETE"), withId(link.uuid))).status).toBe(403);
    expect((await postSnapshot(req("/x", "POST"), withId(link.uuid))).status).toBe(403);
    expect((await listLinks(req("/api/design/links?proposalUuid=p1"), noCtx)).status).toBe(200);
    as({ ...agent, permissions: ["design:write"] });
    expect((await postSnapshot(req("/x", "POST"), withId(link.uuid))).status).toBe(403);
    as({ ...agent, permissions: ["document:read", "document:write"] });
    expect((await listLinks(req("/api/design/links?proposalUuid=p1"), noCtx)).status).toBe(403);
    expect((await postSnapshot(req("/x", "POST"), withId(link.uuid))).status).toBe(403);
    expect(agent.permissions).not.toContain("proposal:write");
    as(agent);
    expect((await postSnapshot(req("/x", "POST"), withId(link.uuid))).status).toBe(201);
  });
});

describe("reduced images in REST results", () => {
  it("says so in the refresh, list and detail results for a reduced image, and not for a normal one", async () => {
    const link = seedLink();
    const admin = { ...user, workspaceAdmin: true };
    await setOwnCredential(admin, "fake", { token: "test", scope: "write" });
    const refresh = async () => (await (await postSnapshot(req(`/api/design/links/${link.uuid}/snapshot`, "POST"), withId(link.uuid))).json()).data.snapshot;
    const listed = async () => (await (await listLinks(req("/api/design/links?proposalUuid=p1"), noCtx)).json()).data.links[0];
    const detail = async (uuid: string) => (await (await getSnapshot(req(`/api/design/snapshots/${uuid}`), withId(uuid))).json()).data.snapshot;

    const normal = await refresh();
    expect(normal).toMatchObject({ imageMime: "image/png", imageReduced: false });
    expect((await listed()).latestSnapshot).toMatchObject({ uuid: normal.uuid, imageReduced: false });
    expect(await detail(normal.uuid)).toMatchObject({ imageReduced: false });

    customProvider({ snapshot: async () => ({ image: { mime: "image/png", bytes: PNG, reduced: true } }) });
    const reduced = await refresh();
    expect(reduced).toMatchObject({ imageMime: "image/png", imageReduced: true });
    expect((await listed()).latestSnapshot).toMatchObject({ uuid: reduced.uuid, imageReduced: true });
    expect(await detail(reduced.uuid)).toMatchObject({ imageReduced: true });
  });
});

describe("snapshot image route", () => {
  const seedImage = (over: Record<string, unknown> = {}) => {
    const link = seedLink();
    return memoryPrisma.designSnapshot.seed({ linkUuid: link.uuid, trigger: "manual", pinned: false, imageMime: "image/png", image: PNG, createdByUuid: "u", ...over }).uuid as string;
  };

  it("serves the bytes with the stored MIME type and hardening headers", async () => {
    const uuid = seedImage();
    const res = await getImage(req(`/api/design/snapshots/${uuid}/image`), withId(uuid));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-length")).toBe(String(PNG.length));
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("serves SVG with its own MIME type", async () => {
    const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>");
    const uuid = seedImage({ imageMime: "image/svg+xml", image: svg });
    const res = await getImage(req("/x"), withId(uuid));
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("enforces project read access: 404 when the project is hidden, 404 for a missing snapshot, 403 without design:read", async () => {
    const uuid = seedImage();
    access.hidden.add(PROJECT);
    expect((await getImage(req("/x"), withId(uuid))).status).toBe(404);
    access.hidden.clear();
    expect((await getImage(req("/x"), withId("nope"))).status).toBe(404);
    as({ ...agent, permissions: [] });
    expect((await getImage(req("/x"), withId(uuid))).status).toBe(403);
    as(readOnlyAgent);
    expect((await getImage(req("/x"), withId(uuid))).status).toBe(200);
  });

  it("the detail route returns tokens and code and never the image", async () => {
    const uuid = seedImage({ tokens: { a: 1 }, code: "x" });
    as({ ...agent, permissions: ["document:read"] });
    expect((await getSnapshot(req("/x"), withId(uuid))).status).toBe(403);
    as(readOnlyAgent);
    const body = await (await getSnapshot(req("/x"), withId(uuid))).text();
    expect(JSON.parse(body).data.snapshot).toMatchObject({ tokens: { a: 1 }, code: "x" });
    expect(body).not.toContain("iVBOR");
    expect(JSON.parse(body).data.snapshot).not.toHaveProperty("image");
  });
});
