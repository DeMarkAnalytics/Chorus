import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const log = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", () => ({ default: { child: () => ({ error: log, warn: log, info: log, debug: log }) } }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./memory-prisma")).memoryPrisma }));
vi.mock("@/services/project-access.service", async () => (await import("./design-test-kit")).accessMock);
vi.mock("@/services/activity.service", () => ({ createActivity: vi.fn() }));

import { createActivity } from "@/services/activity.service";
import { updateProviderConfig } from "../config.service";
import { setOwnCredential } from "../credential.service";
import { readPreview } from "../embed.service";
import { listLinks, unlinkDesign } from "../link.service";
import { LINK_SELECT } from "../link-row";
import { DesignProviderError } from "../provider";
import { DESIGN_PROVIDER_TIMEOUT_MS } from "../provider-call";
import { getDesignProvider } from "../registry";
import { openSession } from "../session.service";
import { agent, customProvider, fakeProvider, resetWorld, seedLink, user } from "./design-test-kit";
import { memoryPrisma } from "./memory-prisma";

const writer = { ...user, workspaceAdmin: true };
const token = (scope = "write") => setOwnCredential(writer, "fake", { token: "design-token", scope });
const nearExpiry = () => new Date(Date.now() + 6 * 86_400_000);
const secret = "bare-preview-secret";

beforeEach(resetWorld);
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("file preview grants", () => {
  it("creates once, reuses, renews within seven days, and closes only after the delete", async () => {
    const fake = fakeProvider();
    const open = vi.spyOn(fake, "openEmbed");
    const renew = vi.spyOn(fake, "renewEmbed");
    let linksAtClose = -1;
    const close = vi.spyOn(fake, "closeEmbed").mockImplementation(async () => {
      linksAtClose = memoryPrisma.designLink.all().length;
      throw new Error(secret);
    });
    await token();
    const row = seedLink();
    const first = await openSession(user, row.uuid);
    expect(first).toMatchObject({ ok: true, embedUrl: expect.stringContaining("/embed#"), embedReason: null, embedAvailable: true, embedPending: false });
    if (!first.ok) throw new Error("missing session");
    const grant = new URL(first.embedUrl!).hash.slice(1);
    expect(row.embedGrant).toMatch(/^v1:/);
    expect(row.embedGrant).not.toContain(grant);
    expect(await openSession(user, row.uuid)).toEqual(first);
    expect(renew).not.toHaveBeenCalled();
    const soon = nearExpiry();
    row.embedGrantExpiresAt = soon;
    expect(await openSession(user, row.uuid)).toEqual(first);
    expect(row.embedGrantExpiresAt.getTime()).toBeGreaterThan(soon.getTime());
    expect(open).toHaveBeenCalledTimes(1);
    expect(renew).toHaveBeenCalledTimes(1);
    await unlinkDesign(user, row.uuid);
    expect(linksAtClose).toBe(0);
    expect(close).toHaveBeenCalledWith(expect.anything(), expect.anything(), grant);
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  });

  it.each(["before", "during"])("isolates grants created %s a provider server change", async (timing) => {
    const fake = fakeProvider();
    await token();
    const row = seedLink();
    const old = seedLink({ externalId: "another" });
    await openSession(user, old.uuid);
    const close = vi.spyOn(fake, "closeEmbed");
    const renew = vi.spyOn(fake, "renewEmbed");
    const change = () => updateProviderConfig(writer, "fake", { config: { baseUrl: "https://new.example" } });
    vi.spyOn(fake, "openEmbed").mockImplementationOnce(async () => {
      if (timing === "during") await change();
      return { grant: secret, expiresAt: nearExpiry() };
    });
    await openSession(user, row.uuid);
    if (timing === "before") await change();

    expect(await readPreview(user, row.uuid)).toMatchObject({ embedUrl: null });
    await unlinkDesign(user, old.uuid);
    expect(close).not.toHaveBeenCalled();
    const next = await openSession(user, row.uuid);
    expect(next).toMatchObject({ embedUrl: expect.stringContaining("https://new.example/") });
    expect(JSON.stringify(next)).not.toContain(secret);
    expect(renew).not.toHaveBeenCalled();
  });

  it("makes one create call under contention and lets a later caller take over an abandoned claim", async () => {
    const fake = fakeProvider();
    await token();
    const row = seedLink({ embedGrantClaimedAt: new Date(Date.now() - 61_000) });
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const open = vi.spyOn(fake, "openEmbed").mockImplementation(async () => {
      await wait;
      return { grant: secret, expiresAt: nearExpiry() };
    });
    const first = openSession(user, row.uuid);
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    const second = await openSession(user, row.uuid);
    release();
    expect(second).toMatchObject({ embedPending: true, embedReason: "pending", embedUrl: null });
    expect(await first).toMatchObject({ embedAvailable: true });
    expect(open).toHaveBeenCalledOnce();
    expect(row.embedGrantClaimedAt).toBeNull();
  });

  it("keeps the live preview on transient renewal failure and replaces a forgotten grant", async () => {
    const fake = fakeProvider();
    await token();
    const row = seedLink();
    const first = await openSession(user, row.uuid);
    row.embedGrantExpiresAt = nearExpiry();
    const old = row.embedGrant;
    const renew = vi.spyOn(fake, "renewEmbed").mockRejectedValueOnce(new Error(secret));
    expect(await openSession(user, row.uuid)).toEqual(first);
    expect(row.embedGrant).toBe(old);
    renew.mockRejectedValueOnce(new DesignProviderError("not_found", secret));
    expect(await openSession(user, row.uuid)).toMatchObject({ embedAvailable: true });
    expect(row.embedGrant).not.toBe(old);
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  });

  it.each(["read", "missing", "missing_key", "frame"])("never claims for %s", async (mode) => {
    const open = vi.spyOn(fakeProvider(), "openEmbed");
    if (mode !== "missing") await token(mode === "read" ? "read" : "write");
    if (mode === "missing_key") vi.stubEnv("DESIGN_CREDENTIALS_KEY", "");
    const row = seedLink({ kind: mode === "frame" ? "frame" : "file" });
    const update = vi.spyOn(memoryPrisma.designLink, "updateMany");
    expect(await openSession(user, row.uuid)).toMatchObject({
      ok: true, embedUrl: null, embedAvailable: false, embedPending: false,
      embedReason: mode === "frame" ? "unsupported" : mode === "missing_key" ? "failed" : "no_credential",
    });
    expect(update).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("releases the claim without a grant for an unsaved file or upstream failure", async () => {
    const fake = fakeProvider();
    await token();
    const row = seedLink();
    vi.spyOn(fake, "openEmbed").mockResolvedValueOnce(null).mockRejectedValueOnce(new Error(secret));
    for (const embedReason of ["not_saved", "failed"]) {
      expect(await openSession(user, row.uuid)).toMatchObject({ ok: true, embedReason, embedUrl: null });
      expect(row.embedGrant ?? null).toBeNull();
      expect(row.embedGrantClaimedAt).toBeNull();
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  });

  it("withholds bare-fragment URLs from agents and keeps private fields out of links, activity and logs", async () => {
    const fake = fakeProvider();
    await token();
    const row = seedLink();
    vi.spyOn(fake, "openEmbed").mockResolvedValue({ grant: secret, expiresAt: nearExpiry() });
    expect(await openSession(user, row.uuid)).toMatchObject({ embedUrl: expect.stringContaining("#" + secret) });
    const session = await openSession({ ...agent, roles: [...agent.roles] }, row.uuid);
    expect(session).toMatchObject({ ok: true, embedUrl: null, embedAvailable: true });
    const links = await listLinks(user, { proposalUuid: "p1" });
    expect(JSON.stringify([LINK_SELECT, links, session])).not.toContain("embedGrant");
    expect(JSON.stringify([links, session, log.mock.calls, vi.mocked(createActivity).mock.calls])).not.toContain(secret);
  });

  it("rechecks the link permission as a guest before giving a cached share to readers or writers", async () => {
    vi.stubEnv("DESIGN_PLUGIN_OPENPENCIL_ENABLED", "true");
    const provider = getDesignProvider("openpencil")!;
    const baseUrl = "https://pencil.example/cloud";
    const workspaceId = "8f59cdc2-f077-4dfa-90df-efb686f9164c";
    const externalId = "b68eb237-f651-40a7-92e3-4ec3eac8d24d";
    const shareId = "5753187b-182b-4a0f-a028-06c87ab779cb";
    const key = "b".repeat(48);
    await updateProviderConfig(writer, provider.id, { enabled: true, config: { baseUrl, workspaceId } });
    await setOwnCredential(writer, provider.id, { token: "design-token", scope: "write", expectedBaseUrl: baseUrl });
    const row = seedLink({ providerId: provider.id, externalId, url: baseUrl + "/documents/" + externalId });
    const open = vi.spyOn(provider, "openEmbed").mockResolvedValue({
      grant: shareId + "#" + key, expiresAt: new Date(Date.now() + 15 * 86400000),
    });
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const reader = { ...user, actorUuid: "new-reader", designer: false };
    const embedUrl = baseUrl + "/embed/share/" + shareId + "#" + key;
    expect(await openSession(user, row.uuid)).toMatchObject({ embedUrl });
    const resolve = (linkPermission?: string, documentId = externalId) =>
      fetchMock.mockResolvedValueOnce(Response.json({ resolution: { documentId, permission: "view", linkPermission } }));
    resolve("view");
    expect(await readPreview(reader, row.uuid)).toMatchObject({ embedUrl });
    // On an edit link Cloud can still limit anonymous guests to view.
    for (const check of [() => resolve("edit"), () => resolve(), () => resolve("view", workspaceId),
      () => fetchMock.mockRejectedValueOnce(new Error(key)), () => fetchMock.mockResolvedValueOnce(new Response(key, { status: 404 }))]) {
      check();
      expect(await readPreview(reader, row.uuid)).toEqual({ embedUrl: null, embedReason: "failed" });
    }
    resolve("edit");
    expect(await openSession(user, row.uuid)).toMatchObject({ embedUrl: null, embedReason: "failed" });
    row.embedGrantExpiresAt = nearExpiry();
    vi.spyOn(provider, "renewEmbed").mockRejectedValue(new Error("offline"));
    resolve("edit");
    expect(await openSession(user, row.uuid)).toMatchObject({ embedUrl: null, embedReason: "failed" });
    resolve("view");
    expect(await openSession(user, row.uuid)).toMatchObject({ embedUrl });
    expect(open).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(9);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe(baseUrl + "/api/shares/" + shareId + "/resolve");
      expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store", body: JSON.stringify({ secret: key }) });
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain(key);
  });

  it("binds the OpenPencil iframe origin to the grant configuration for both user routes", async () => {
    vi.stubEnv("DESIGN_PLUGIN_OPENPENCIL_ENABLED", "true");
    const origin = "https://pencil.example:8640";
    const provider = getDesignProvider("openpencil")!;
    vi.spyOn(provider, "canReuseEmbed").mockResolvedValue(true);
    const workspaceId = "8f59cdc2-f077-4dfa-90df-efb686f9164c";
    await updateProviderConfig(writer, provider.id, { enabled: true, config: { baseUrl: origin + "/cloud", workspaceId } });
    await setOwnCredential(writer, provider.id, { token: "design-token", scope: "write", expectedBaseUrl: origin + "/cloud" });
    const { uuid } = seedLink({ providerId: provider.id, url: origin + "/cloud/documents/b68eb237-f651-40a7-92e3-4ec3eac8d24d", externalId: "b68eb237-f651-40a7-92e3-4ec3eac8d24d" });
    vi.spyOn(provider, "openEmbed").mockResolvedValue({ grant: secret, expiresAt: new Date(Date.now() + 15 * 86400000) });
    const embedUrl = origin + "/cloud/embed/share/test#" + secret;
    const build = vi.spyOn(provider, "embedUrl").mockResolvedValue(embedUrl);
    expect(await openSession(user, uuid)).toMatchObject({ embedUrl, embedOrigin: origin });
    const reader = { ...user, designer: false };
    expect(await readPreview(reader, uuid)).toMatchObject({ embedUrl, embedOrigin: origin });
    build.mockResolvedValue("https://other.example/embed#" + secret);
    expect(await readPreview(reader, uuid)).toEqual({ embedUrl: null, embedReason: "failed" });
    expect(await openSession(user, uuid)).toMatchObject({ embedUrl: null, embedReason: "failed" });
    const close = vi.spyOn(provider, "closeEmbed");
    await updateProviderConfig(writer, provider.id, { config: { baseUrl: origin + "/other", workspaceId } });
    await setOwnCredential(writer, provider.id, { token: "other-token", scope: "write", expectedBaseUrl: origin + "/other" });
    expect(await readPreview(reader, uuid)).toMatchObject({ embedUrl: null });
    await unlinkDesign(user, uuid);
    expect(close).not.toHaveBeenCalled();
  });

  it("requires consent for another writer's share, reuses it after a hint change and expires it at its issuer", async () => {
    vi.stubEnv("DESIGN_PLUGIN_OPENPENCIL_ENABLED", "true");
    const provider = getDesignProvider("openpencil")!;
    const baseUrl = "https://pencil.example/cloud";
    vi.spyOn(provider, "canReuseEmbed").mockResolvedValue(true);
    const config = { baseUrl, workspaceId: "8f59cdc2-f077-4dfa-90df-efb686f9164c" };
    await updateProviderConfig(writer, provider.id, { enabled: true, config });
    await setOwnCredential(writer, provider.id, { token: "design-token", scope: "write", expectedBaseUrl: baseUrl });
    const { uuid } = seedLink({ providerId: provider.id, url: baseUrl + "/documents/b68eb237-f651-40a7-92e3-4ec3eac8d24d", externalId: "b68eb237-f651-40a7-92e3-4ec3eac8d24d", createdByUuid: "another-user" });
    const open = vi.spyOn(provider, "openEmbed").mockResolvedValue({ grant: secret, expiresAt: new Date(Date.now() + 15 * 86400000) });
    const close = vi.spyOn(provider, "closeEmbed").mockResolvedValue(undefined);
    const embedUrl = baseUrl + "/embed/share/test#" + secret;
    vi.spyOn(provider, "embedUrl").mockResolvedValue(embedUrl);

    expect(await openSession(user, uuid, { automatic: true })).toMatchObject({ embedUrl: null, embedReason: "not_opened" });
    expect(open).not.toHaveBeenCalled();
    const link = memoryPrisma.designLink.all().find(row => row.uuid === uuid)!;
    link.embedGrantClaimedAt = new Date();
    expect(await openSession(user, uuid, { automatic: true })).toMatchObject({ embedPending: true });
    link.embedGrantClaimedAt = null;
    expect(await openSession(user, uuid)).toMatchObject({ embedUrl });
    await updateProviderConfig(writer, provider.id, { config: { ...config, mcpUrl: "https://tools.example/mcp" } });
    expect(await readPreview(user, uuid)).toMatchObject({ embedUrl });
    expect(await openSession(user, uuid, { automatic: true })).toMatchObject({ embedUrl });
    expect(await openSession(user, uuid)).toMatchObject({ embedUrl });
    expect(open).toHaveBeenCalledOnce();
    await unlinkDesign(user, uuid);
    expect(close).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.anything(), secret);
  });

  it("preserves direct session embeds without exposing ungranted URLs on the reader route", async () => {
    customProvider({ openEmbed: undefined, renewEmbed: undefined, closeEmbed: undefined, listAssets: undefined });
    const { uuid } = seedLink();
    expect(await openSession(user, uuid)).toMatchObject({ ok: true, embedUrl: "https://fake-design.example/file/abc/embed" });
    const reader = { ...user, designer: false };
    expect(await readPreview(reader, uuid)).toEqual({ embedUrl: null, embedReason: "unsupported" });
  });

  it.each(["create", "renew"])("closes a late %s after unlink commits", async (operation) => {
    const fake = fakeProvider();
    await token();
    const row = seedLink();
    const close = vi.spyOn(fake, "closeEmbed");
    let finish!: () => void;
    const delayed = new Promise<void>((resolve) => { finish = resolve; });
    const start = vi.fn(async () => {
      await delayed;
      return { grant: secret, expiresAt: nearExpiry() };
    });
    if (operation === "renew") {
      vi.spyOn(fake, "openEmbed").mockResolvedValueOnce({ grant: secret, expiresAt: nearExpiry() });
      await openSession(user, row.uuid);
      vi.spyOn(fake, "renewEmbed").mockImplementation(start);
    } else {
      vi.spyOn(fake, "openEmbed").mockImplementation(start);
    }
    const session = openSession(user, row.uuid);
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    await unlinkDesign(user, row.uuid);
    close.mockClear();
    finish();
    await session;
    expect(close).toHaveBeenCalledWith(expect.anything(), expect.anything(), secret);
  });

  it.each(["claim", "save"])("rechecks a live grant if the renewal %s times out", async (phase) => {
    const fake = fakeProvider();
    await token();
    const row = seedLink();
    await openSession(user, row.uuid);
    row.embedGrantExpiresAt = nearExpiry();
    const check = vi.fn().mockResolvedValue(true);
    fake.canReuseEmbed = check;
    const update = memoryPrisma.designLink.updateMany;
    let finish!: () => void;
    const delayed = new Promise<void>(resolve => { finish = resolve; });
    vi.spyOn(memoryPrisma.designLink, "updateMany").mockImplementation(async args => {
      if (phase === "claim" ? args.data.embedGrantClaimedAt instanceof Date : !!args.data.embedGrant) await delayed;
      return update(args);
    });
    vi.useFakeTimers();
    const session = openSession(user, row.uuid);
    await vi.advanceTimersByTimeAsync(DESIGN_PROVIDER_TIMEOUT_MS + 1);
    const result = await session;
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(row.embedGrantClaimedAt).toBeNull();
    expect(check).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ embedAvailable: true });
  });

  it("does not restart a stalled cached permission check after the writer timeout", async () => {
    const fake = fakeProvider();
    await token();
    const row = seedLink();
    await openSession(user, row.uuid);
    const check = vi.fn(() => new Promise<boolean>(() => {}));
    fake.canReuseEmbed = check;
    vi.useFakeTimers();
    const session = openSession(user, row.uuid);
    await vi.advanceTimersByTimeAsync(DESIGN_PROVIDER_TIMEOUT_MS + 1);
    expect(check).toHaveBeenCalledOnce();
    expect(await session).toMatchObject({ embedUrl: null, embedReason: "failed" });
  });

  it("still checks the cached grant once if a renewal rejects on cancellation", async () => {
    const fake = fakeProvider();
    await token();
    const row = seedLink();
    await openSession(user, row.uuid);
    row.embedGrantExpiresAt = nearExpiry();
    const check = vi.fn().mockResolvedValue(true);
    fake.canReuseEmbed = check;
    vi.spyOn(fake, "renewEmbed").mockImplementation(({ signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    vi.useFakeTimers();
    const session = openSession(user, row.uuid);
    await vi.advanceTimersByTimeAsync(DESIGN_PROVIDER_TIMEOUT_MS + 1);
    expect(check).toHaveBeenCalledOnce();
    expect(await session).toMatchObject({ embedAvailable: true });
  });

  it.each(["create", "renew"])("recovers only a live grant on %s timeout and cleans up late results", async (operation) => {
    const fake = fakeProvider();
    await token();
    const row = seedLink();
    const close = vi.spyOn(fake, "closeEmbed");
    if (operation === "renew") {
      await openSession(user, row.uuid);
      row.embedGrantExpiresAt = nearExpiry();
    }
    let finish!: () => void;
    const delayed = new Promise<void>((resolve) => { finish = resolve; });
    const slow = async () => {
      await delayed;
      return { grant: secret, expiresAt: nearExpiry() };
    };
    if (operation === "renew") vi.spyOn(fake, "renewEmbed").mockImplementation(slow);
    else vi.spyOn(fake, "openEmbed").mockImplementation(slow);
    vi.useFakeTimers();
    const session = openSession(user, row.uuid);
    await vi.advanceTimersByTimeAsync(DESIGN_PROVIDER_TIMEOUT_MS + 1);
    const result = await session;
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(row.embedGrantClaimedAt).toBeNull();
    if (operation === "create") {
      expect(result).toMatchObject({ embedUrl: null, embedReason: "failed" });
      expect(close).toHaveBeenCalledWith(expect.objectContaining({ signal: expect.objectContaining({ aborted: false }) }), expect.anything(), secret);
    } else {
      expect(result).toMatchObject({ embedAvailable: true, embedReason: null });
      expect(close).not.toHaveBeenCalled();
    }
  });
});
