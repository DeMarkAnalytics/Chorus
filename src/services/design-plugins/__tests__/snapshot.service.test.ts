import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./memory-prisma")).memoryPrisma }));
vi.mock("@/services/project-access.service", async () => (await import("./design-test-kit")).accessMock);
vi.mock("@/services/activity.service", () => ({ createActivity: vi.fn(async () => ({})) }));

import { ApiError } from "@/lib/api-handler";
import { createActivity } from "@/services/activity.service";
import { DESIGN_RENDER_INTERACTIVE_TIMEOUT_MS } from "../provider-call";
import { setOwnCredential } from "../credential.service";
import type { ProviderContext, SnapshotArtifacts } from "../provider";
import { registerDesignProvider } from "../registry";
import { SNAPSHOT_LIMITS, getSnapshot, getSnapshotImage, pinForProposal as pinNow, pinForProposalInBackground, refreshLink, snapshotSummariesFor } from "../snapshot.service";
import { memoryPrisma } from "./memory-prisma";
import { access, agent, COMPANY, customProvider, fakeProvider, PROJECT, readOnlyAgent, resetWorld, seedLink, user } from "./design-test-kit";

const auth = (a: unknown) => a as Parameters<typeof refreshLink>[0];
const status = async (p: Promise<unknown>) => ((await p.then(() => null, (e) => e)) as ApiError | null)?.status ?? null;
const PNG = Buffer.from("89504e470d0a1a0a", "hex");
// Pins as the proposal flow does: p1 waits for review on a submission and is approved on an approval.
const pinForProposal: typeof pinNow = async (proposalUuid, trigger, actor) => {
  await memoryPrisma.proposal.update({ where: { uuid: "p1" }, data: { status: trigger === "proposal_submit" ? "pending" : "approved" } });
  return pinNow(proposalUuid, trigger, actor);
};

beforeEach(resetWorld);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("refreshLink (manual snapshot)", () => {
  it("stores image, tokens and code from the provider as an unpinned manual snapshot", async () => {
    fakeProvider();
    const link = seedLink();
    const result = await refreshLink(auth(user), link.uuid);
    expect(result).toMatchObject({ ok: true, snapshot: { linkUuid: link.uuid, trigger: "manual", pinned: false, error: null, imageMime: "image/png" } });
    const [row] = memoryPrisma.designSnapshot.all();
    expect(row).toMatchObject({ trigger: "manual", pinned: false, createdByUuid: "user-1", imageMime: "image/png" });
    expect(Buffer.from(row.image).length).toBeGreaterThan(0);
    expect(row.tokens).toMatchObject({ source: "abc" });
    expect(row.code).toContain("data-design");
    expect(JSON.stringify(result)).not.toContain("image\":{");
    expect(result.ok && result.snapshot).not.toHaveProperty("image");
  });

  it("updates the link's title from the snapshot, and keeps it when the provider reports no name", async () => {
    const link = seedLink({ title: "Checkout · 12:3" });
    const titleAfter = async (title?: string) => {
      customProvider({ snapshot: async () => ({ title, tokens: { a: 1 } }) });
      expect(await refreshLink(auth(user), link.uuid)).toMatchObject({ ok: true });
      return memoryPrisma.designLink.all()[0].title;
    };
    expect(await titleAfter("Card details")).toBe("Card details");
    for (const missing of [undefined, "", "  \n"]) expect(await titleAfter(missing)).toBe("Card details");
    // PostgreSQL would refuse a NUL and lose the snapshot with it.
    expect(await titleAfter("Card\0 details\nv2")).toBe("Card  details v2");
  });

  it("keeps the title when the snapshot fails", async () => {
    customProvider({ snapshot: async () => ({ title: "Renamed", image: { mime: "text/html" as never, bytes: PNG } }) });
    const link = seedLink({ title: "Card details" });
    expect(await refreshLink(auth(user), link.uuid)).toMatchObject({ ok: false });
    expect(memoryPrisma.designLink.all()[0].title).toBe("Card details");
  });

  it("accepts artifacts exactly at the caps", async () => {
    const tokens = { pad: "x".repeat(SNAPSHOT_LIMITS.tokens - 10) };
    expect(Buffer.byteLength(JSON.stringify(tokens))).toBeLessThanOrEqual(SNAPSHOT_LIMITS.tokens);
    customProvider({ snapshot: async () => ({ image: { mime: "image/svg+xml", bytes: Buffer.alloc(SNAPSHOT_LIMITS.image) }, tokens, code: { lang: "txt", text: "y".repeat(SNAPSHOT_LIMITS.code) } }) });
    expect(await refreshLink(auth(user), seedLink().uuid)).toMatchObject({ ok: true });
  });

  it("writes no snapshot when the link is unlinked while the provider is fetching", async () => {
    customProvider({ snapshot: async () => { memoryPrisma.designLink.reset(); return { tokens: { a: 1 } }; } });
    const link = seedLink();
    expect(await refreshLink(auth(user), link.uuid)).toMatchObject({ ok: false, code: "not_found" });
    expect(memoryPrisma.designSnapshot.all()).toEqual([]);
  });

  it("records an error row for tokens that are not JSON", async () => {
    customProvider({ snapshot: async () => ({ tokens: (() => 1) as unknown as object }) });
    const link = seedLink();
    expect(await refreshLink(auth(user), link.uuid)).toMatchObject({ ok: false, code: "upstream", message: expect.stringContaining("not valid JSON") });
    expect(memoryPrisma.designSnapshot.all()).toHaveLength(1);
  });

  it.each([
    ["image", { image: { mime: "image/png", bytes: Buffer.alloc(SNAPSHOT_LIMITS.image + 1) } }, /image is .* cap is 5\.0 MB/],
    ["tokens", { tokens: { pad: "x".repeat(SNAPSHOT_LIMITS.tokens) } }, /tokens are .* cap is 1\.0 MB/],
    ["code", { code: { lang: "txt", text: "y".repeat(SNAPSHOT_LIMITS.code + 1) } }, /code is .* cap is 1\.0 MB/],
  ])("rejects an oversize %s artifact as a whole and records an error row", async (_name, artifacts, message) => {
    customProvider({ snapshot: async () => ({ ...artifacts, tokens: (artifacts as { tokens?: unknown }).tokens ?? { small: true } }) as SnapshotArtifacts });
    const link = seedLink();
    const result = await refreshLink(auth(user), link.uuid);
    expect(result).toMatchObject({ ok: false, code: "upstream" });
    expect(!result.ok && result.message).toMatch(message);
    const rows = memoryPrisma.designSnapshot.all();
    expect(rows).toHaveLength(1);
    expect(rows[0].error).toMatch(/^upstream: /);
    for (const key of ["image", "imageMime", "tokens", "code"]) expect(rows[0][key]).toBeUndefined();
  });

  it("rejects an unsupported image type and tokens that are not JSON", async () => {
    customProvider({ snapshot: async () => ({ image: { mime: "text/html" as never, bytes: PNG } }) });
    expect(await refreshLink(auth(user), seedLink().uuid)).toMatchObject({ ok: false, code: "upstream", message: "Snapshot image must be a PNG or SVG" });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    customProvider({ snapshot: async () => ({ tokens: circular }) });
    expect(await refreshLink(auth(user), seedLink({ externalId: "b" }).uuid)).toMatchObject({ ok: false, message: "Snapshot tokens are not valid JSON" });
    expect(memoryPrisma.designSnapshot.all().every((r) => r.error)).toBe(true);
  });

  it.each(["auth", "timeout"] as const)("records an error row when the provider fails with %s", async (mode) => {
    fakeProvider().setFailureMode(mode);
    const link = seedLink();
    expect(await refreshLink(auth(user), link.uuid)).toMatchObject({ ok: false, code: mode });
    expect(memoryPrisma.designSnapshot.all()).toHaveLength(1);
    expect(memoryPrisma.designSnapshot.all()[0]).toMatchObject({ linkUuid: link.uuid, trigger: "manual", pinned: false, error: expect.stringContaining(`${mode}: `) });
  });

  it("times out a provider that never answers after 60 s and records an error row", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    customProvider({ snapshot: (ctx: ProviderContext) => { signal = ctx.signal; return new Promise(() => {}); } });
    const pending = refreshLink(auth(user), seedLink().uuid);
    await vi.advanceTimersByTimeAsync(DESIGN_RENDER_INTERACTIVE_TIMEOUT_MS - 1);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ ok: false, code: "timeout" });
    expect(signal?.aborted).toBe(true);
    expect(memoryPrisma.designSnapshot.all()[0].error).toMatch(/^timeout: /);
  });

  it("still returns the provider failure when the error row cannot be saved", async () => {
    fakeProvider().setFailureMode("auth");
    vi.spyOn(memoryPrisma.designSnapshot, "create").mockRejectedValue(new Error("db down"));
    expect(await refreshLink(auth(user), seedLink().uuid)).toMatchObject({ ok: false, code: "auth" });
  });

  it("caps a long provider message", async () => {
    customProvider({ snapshot: async () => { throw new (await import("../provider")).DesignProviderError("upstream", "x".repeat(5000)); } });
    const result = await refreshLink(auth(user), seedLink().uuid);
    expect(!result.ok && result.message.length).toBe(300);
    expect(memoryPrisma.designSnapshot.all()[0].error.length).toBeLessThan(320);
  });

  it("maps an unexpected provider throw to upstream without leaking its message", async () => {
    customProvider({ snapshot: async () => { throw new Error("secret-token-in-upstream-body"); } });
    const result = await refreshLink(auth(user), seedLink().uuid);
    expect(result).toMatchObject({ ok: false, code: "upstream", message: "Design provider failed" });
    expect(JSON.stringify(memoryPrisma.designSnapshot.all())).not.toContain("secret-token");
  });

  it("uses the caller's own credential", async () => {
    const seen: (string | undefined)[] = [];
    customProvider({ snapshot: async (ctx: ProviderContext) => { seen.push(ctx.credential); return {}; } });
    await setOwnCredential(auth({ ...user, workspaceAdmin: true }), "fake", { token: "user-token", scope: "write" });
    await refreshLink(auth(user), seedLink().uuid);
    await refreshLink(auth(agent), seedLink({ externalId: "b" }).uuid);
    expect(seen).toEqual(["user-token", undefined]);
  });

  it("enforces access and permission", async () => {
    fakeProvider();
    const link = seedLink();
    expect(await status(refreshLink(auth(user), "nope"))).toBe(404);
    access.viewOnly.add(PROJECT);
    expect(await status(refreshLink(auth(user), link.uuid))).toBe(403);
    access.viewOnly.clear();
    expect(await status(refreshLink(auth(readOnlyAgent), link.uuid))).toBe(403);
    access.hidden.add(PROJECT);
    expect(await status(refreshLink(auth(user), link.uuid))).toBe(404);
    expect(await status(refreshLink(auth({ ...agent, permissions: ["design:write"] }), link.uuid))).toBe(404);
    expect(memoryPrisma.designSnapshot.all()).toEqual([]);
  });
});

describe("captured design version", () => {
  it.each(["proposal_submit", "proposal_approve"] as const)("skips preview-only files and frames on %s", async trigger => {
    const fake = fakeProvider();
    registerDesignProvider({ ...fake, id: "preview-only", capabilities: { ...fake.capabilities, snapshot: [] } });
    const supported = seedLink();
    seedLink({ providerId: "preview-only" });
    seedLink({ providerId: "preview-only", kind: "frame", externalId: "abc/12:3" });
    expect(await pinForProposal("p1", trigger)).toEqual({ pinned: 1, failed: 0 });
    expect(memoryPrisma.designSnapshot.all()).toMatchObject([{ linkUuid: supported.uuid, trigger }]);
    expect(createActivity).not.toHaveBeenCalled();
  });

  it.each(["proposal_submit", "proposal_approve"] as const)("keeps the %s version separate from a later refresh", async (trigger) => {
    const pin = { revision: "rev-1", savedAt: new Date("2026-01-01T01:02:03.456Z") };
    const manual = { revision: "rev-2", savedAt: new Date("2026-02-03T07:08:09.123Z") };
    let source = pin;
    customProvider({ snapshot: async () => ({ tokens: {}, source }) });
    const link = seedLink();
    expect(await pinForProposal("p1", trigger)).toEqual({ pinned: 1, failed: 0 });
    source = manual;
    const refresh = await refreshLink(auth(user), link.uuid);
    const [pinnedRow, manualRow] = memoryPrisma.designSnapshot.all();
    expect(pinnedRow).toMatchObject({ sourceRevision: pin.revision, sourceSavedAt: pin.savedAt });
    expect(manualRow).toMatchObject({ sourceRevision: manual.revision, sourceSavedAt: manual.savedAt });

    const pinDto = { sourceRevision: pin.revision, sourceSavedAt: pin.savedAt.toISOString() };
    const manualDto = { sourceRevision: manual.revision, sourceSavedAt: manual.savedAt.toISOString() };
    expect(refresh).toMatchObject({ ok: true, snapshot: manualDto });
    expect(await getSnapshot(auth(readOnlyAgent), pinnedRow.uuid)).toMatchObject(pinDto);
    const { latest, pinned } = await snapshotSummariesFor([link.uuid]);
    expect(latest.get(link.uuid)).toMatchObject(manualDto);
    expect(pinned.get(link.uuid)).toMatchObject(pinDto);
  });

  it.each([undefined, { revision: "rev-3", savedAt: null }, { revision: "rev-4", savedAt: new Date(NaN) }])(
    "leaves missing or invalid save times unknown for manual and pinned snapshots (source %o)", async (source) => {
      customProvider({ snapshot: async () => ({ tokens: {}, source }) });
      const link = seedLink();
      const unknown = { sourceRevision: source?.revision ?? null, sourceSavedAt: null };
      expect(await refreshLink(auth(user), link.uuid)).toMatchObject({ ok: true, snapshot: unknown });
      expect(await pinForProposal("p1", "proposal_submit")).toEqual({ pinned: 1, failed: 0 });
      const { pinned } = await snapshotSummariesFor([link.uuid]);
      expect(pinned.get(link.uuid)).toMatchObject(unknown);
    },
  );
});

describe("reduced images", () => {
  const image = (reduced?: unknown) => ({ image: { mime: "image/png", bytes: PNG, reduced } }) as SnapshotArtifacts;

  it("marks a manual and a pinned snapshot whose image the provider stored smaller, in the row and every result", async () => {
    customProvider({ snapshot: async () => image(true) });
    const link = seedLink();
    const refresh = await refreshLink(auth(user), link.uuid);
    expect(refresh).toMatchObject({ ok: true, snapshot: { imageReduced: true, imageMime: "image/png" } });
    expect(await pinForProposal("p1", "proposal_approve")).toEqual({ pinned: 1, failed: 0 });
    const rows = memoryPrisma.designSnapshot.all();
    expect(rows.map(row => [row.trigger, row.imageReduced])).toEqual([["manual", true], ["proposal_approve", true]]);
    expect(await getSnapshot(auth(readOnlyAgent), rows[0].uuid)).toMatchObject({ imageReduced: true });
    const { latest, pinned } = await snapshotSummariesFor([link.uuid]);
    expect(latest.get(link.uuid)).toMatchObject({ trigger: "proposal_approve", imageReduced: true });
    expect(pinned.get(link.uuid)).toMatchObject({ pinned: true, imageReduced: true });
  });

  // Only `true` from the provider counts; anything else is a normal image.
  it.each([[false], [undefined], ["yes"], [1]])("does not mark an image the provider reports as %o", async (reduced) => {
    customProvider({ snapshot: async () => image(reduced) });
    const link = seedLink();
    expect(await refreshLink(auth(user), link.uuid)).toMatchObject({ ok: true, snapshot: { imageReduced: false, imageMime: "image/png" } });
    expect(memoryPrisma.designSnapshot.all()[0].imageReduced).toBeUndefined();
    expect((await snapshotSummariesFor([link.uuid])).latest.get(link.uuid)).toMatchObject({ imageReduced: false });
  });

  it("does not mark the fake provider's image, a snapshot without an image, or a failed one", async () => {
    const fake = fakeProvider();
    const link = seedLink();
    expect(await refreshLink(auth(user), link.uuid)).toMatchObject({ ok: true, snapshot: { imageReduced: false, imageMime: "image/png" } });
    customProvider({ snapshot: async () => ({ tokens: {} }) });
    expect(await refreshLink(auth(user), link.uuid)).toMatchObject({ ok: true, snapshot: { imageReduced: false, imageUrl: null } });
    registerDesignProvider(fake);
    fake.setFailureMode("timeout");
    expect(await refreshLink(auth(user), link.uuid)).toMatchObject({ ok: false, code: "timeout" });
    expect((await snapshotSummariesFor([link.uuid])).latest.get(link.uuid)).toMatchObject({ error: expect.stringMatching(/^timeout: /), imageReduced: false });
  });

  it("marks only the reduced frames of a batch", async () => {
    const capture = vi.fn(async () => ({
      read: async (index: number) => ({ ok: true as const, artifacts: image(index === 1 ? true : undefined) }),
      dispose: async () => {},
    }));
    customProvider({ snapshotBatch: { groupKey: ref => ref.externalId.split("/")[0], capture } });
    for (let i = 0; i < 3; i++) seedLink({ externalId: `doc/1:${i}`, kind: "frame", createdByUuid: "user-1" });
    expect(await pinForProposal("p1", "proposal_submit")).toEqual({ pinned: 3, failed: 0 });
    expect(capture).toHaveBeenCalledOnce();
    expect(memoryPrisma.designSnapshot.all().map(row => row.imageReduced === true)).toEqual([false, true, false]);
  });
});

describe("snapshot reads", () => {
  const withImage = () => {
    const link = seedLink();
    const row = memoryPrisma.designSnapshot.seed({ linkUuid: link.uuid, trigger: "manual", pinned: false, imageMime: "image/png", image: PNG, tokens: { a: 1 }, code: "x", createdByUuid: "u" });
    return row.uuid as string;
  };

  it("serves the stored bytes and MIME type, and nothing else, to a project reader", async () => {
    const uuid = withImage();
    const find = vi.spyOn(memoryPrisma.designSnapshot, "findFirst");
    const { mime, bytes } = await getSnapshotImage(auth(user), uuid);
    expect(mime).toBe("image/png");
    expect(bytes.equals(PNG)).toBe(true);
    // Metadata and the access check come first; only the second query loads the bytes.
    expect(find.mock.calls[0][0]?.select).not.toHaveProperty("image");
    expect(find.mock.calls[1][0]?.select).toEqual({ image: true });
  });

  it("never loads the bytes for a caller without access", async () => {
    const uuid = withImage();
    access.hidden.add(PROJECT);
    const find = vi.spyOn(memoryPrisma.designSnapshot, "findFirst");
    await status(getSnapshotImage(auth(user), uuid));
    expect(find.mock.calls.every(([args]) => !(args?.select as Record<string, unknown>)?.image)).toBe(true);
  });

  it("checks project read access and the read permission", async () => {
    const uuid = withImage();
    access.hidden.add(PROJECT);
    expect(await status(getSnapshotImage(auth(user), uuid))).toBe(404);
    access.hidden.clear();
    expect(await status(getSnapshotImage(auth({ ...agent, permissions: [] }), uuid))).toBe(403);
    expect(await status(getSnapshotImage(auth({ ...user, companyUuid: "company-2" }), uuid))).toBe(404);
    expect(await status(getSnapshotImage(auth(user), "nope"))).toBe(404);
    expect(await getSnapshotImage(auth(readOnlyAgent), uuid)).toMatchObject({ mime: "image/png" });
  });

  it("answers 404 for a snapshot without an image, and the detail carries tokens and code but not the image", async () => {
    const link = seedLink();
    const noImage = memoryPrisma.designSnapshot.seed({ linkUuid: link.uuid, trigger: "manual", pinned: false, tokens: { a: 1 }, code: "x", createdByUuid: "u" });
    expect(await status(getSnapshotImage(auth(user), noImage.uuid))).toBe(404);
    const detail = await getSnapshot(auth(user), withImage());
    expect(detail).toMatchObject({ tokens: { a: 1 }, code: "x", imageUrl: expect.stringContaining("/image") });
    expect(detail).not.toHaveProperty("image");
    expect(detail).not.toHaveProperty("link");
  });
});

describe("pinForProposal", () => {
  it.each(["proposal_submit", "proposal_approve"] as const)("pins a snapshot of every link on the proposal on %s", async (trigger) => {
    fakeProvider();
    seedLink({ externalId: "a" });
    seedLink({ externalId: "b" });
    seedLink({ externalId: "elsewhere", proposalUuid: "p2" });
    expect(await pinForProposal("p1", trigger, { actorType: "user", actorUuid: "user-1" })).toEqual({ pinned: 2, failed: 0 });
    const rows = memoryPrisma.designSnapshot.all();
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.trigger === trigger && r.pinned === true && !r.error && r.createdByUuid === "user-1")).toBe(true);
    expect(createActivity).not.toHaveBeenCalled();
  });

  it("records an activity naming the failed links and still pins the rest", async () => {
    let calls = 0;
    customProvider({ snapshot: async () => { if (++calls === 1) throw new (await import("../provider")).DesignProviderError("auth", "Fake provider rejected the credential"); return {}; } });
    const bad = seedLink({ externalId: "a", title: "Login screen" });
    seedLink({ externalId: "b" });
    expect(await pinForProposal("p1", "proposal_approve", { actorType: "user", actorUuid: "reviewer-1" })).toEqual({ pinned: 1, failed: 1 });
    const rows = memoryPrisma.designSnapshot.all();
    expect(rows.every((r) => r.pinned === true)).toBe(true);
    expect(rows.filter((r) => r.error)).toHaveLength(1);
    expect(rows.filter((r) => !r.error)).toHaveLength(1);
    expect(createActivity).toHaveBeenCalledOnce();
    expect(createActivity).toHaveBeenCalledWith(expect.objectContaining({
      companyUuid: COMPANY, projectUuid: PROJECT, targetType: "proposal", targetUuid: "p1", action: "design_snapshot_failed",
      actorType: "user", actorUuid: "reviewer-1",
      value: { trigger: "proposal_approve", failures: [{ linkUuid: bad.uuid, title: "Login screen", code: "auth", message: "Fake provider rejected the credential" }] },
    }));
  });

  it("reports failures in link order even when a later link fails first", async () => {
    customProvider({ snapshot: async (_ctx: ProviderContext, ref: { externalId: string }) => {
      if (ref.externalId === "a") await new Promise((r) => setTimeout(r, 20));
      throw new (await import("../provider")).DesignProviderError("auth", "rejected");
    } });
    await setOwnCredential(auth({ ...agent, permissions: ["design:admin"] }), "fake", { token: "t", scope: "write" });
    const first = seedLink({ externalId: "a", title: "First" });
    const second = seedLink({ externalId: "b", title: "Second" });
    await pinForProposal("p1", "proposal_approve");
    const call = vi.mocked(createActivity).mock.calls[0][0] as unknown as { value: { failures: { linkUuid: string }[] } };
    expect(call.value.failures.map((f) => f.linkUuid)).toEqual([first.uuid, second.uuid]);
  });

  it("does not count or report a link that was removed mid-pin", async () => {
    customProvider({ snapshot: async () => { memoryPrisma.designLink.reset(); return { tokens: { a: 1 } }; } });
    await setOwnCredential(auth({ ...agent, permissions: ["design:admin"] }), "fake", { token: "t", scope: "write" });
    seedLink({ externalId: "a" });
    expect(await pinForProposal("p1", "proposal_approve")).toEqual({ pinned: 0, failed: 0 });
    expect(createActivity).not.toHaveBeenCalled();
    expect(memoryPrisma.designSnapshot.all()).toEqual([]);
  });

  it("fetches each link with its creator's credential only, never the reviewer's or the author's", async () => {
    const seen: (string | undefined)[] = [];
    customProvider({ snapshot: async (ctx: ProviderContext) => { seen.push(ctx.credential); return {}; } });
    await setOwnCredential(auth({ ...user, workspaceAdmin: true }), "fake", { token: "linker-token", scope: "write" });
    await setOwnCredential(auth({ ...agent, permissions: ["design:admin"] }), "fake", { token: "author-token", scope: "write" });
    await setOwnCredential(auth({ ...user, workspaceAdmin: true, actorUuid: "reviewer-1" }), "fake", { token: "reviewer-token", scope: "read" });
    seedLink({ createdByUuid: "user-1" });
    await pinForProposal("p1", "proposal_approve", { actorType: "user", actorUuid: "reviewer-1" });
    expect(seen).toEqual(["linker-token"]);

    seen.length = 0;
    memoryPrisma.designLink.reset();
    seedLink({ createdByUuid: "user-9" });
    await pinForProposal("p1", "proposal_approve", { actorType: "user", actorUuid: "reviewer-1" });
    expect(seen).toEqual([undefined]);
    expect(memoryPrisma.designSnapshot.all().at(-1)).toMatchObject({ createdByUuid: "reviewer-1", pinned: true });
  });

  it("finds an agent creator's credential and attributes the snapshot to the proposal author when no actor is given", async () => {
    const seen: (string | undefined)[] = [];
    customProvider({ snapshot: async (ctx: ProviderContext) => { seen.push(ctx.credential); return {}; } });
    await setOwnCredential(auth({ ...agent, permissions: ["design:admin"] }), "fake", { token: "agent-token", scope: "write" });
    seedLink({ createdByUuid: "agent-1" });
    await pinForProposal("p1", "proposal_submit");
    expect(seen).toEqual(["agent-token"]);
    expect(memoryPrisma.designSnapshot.all()[0]).toMatchObject({ createdByUuid: "agent-1" });
  });

  it("pins all same-document frames in one capture with their creator's credential", async () => {
    const snapshot = vi.fn(async () => ({}));
    const dispose = vi.fn(async () => {});
    const capture = vi.fn(async (ctx: ProviderContext, refs: { externalId: string }[]) => {
      expect(ctx.credential).toBe("linker-token");
      return {
        read: async (index: number) => ({ ok: true as const, artifacts: { tokens: { externalId: refs[index].externalId } } }),
        dispose,
      };
    });
    customProvider({ snapshot, snapshotBatch: { groupKey: ref => ref.externalId.split("/")[0], capture } });
    await setOwnCredential(auth({ ...user, workspaceAdmin: true }), "fake", { token: "linker-token", scope: "read" });
    for (let i = 0; i < 5; i++) seedLink({ externalId: `doc/1:${i}`, kind: "frame", createdByUuid: "user-1" });

    expect(await pinForProposal("p1", "proposal_submit")).toEqual({ pinned: 5, failed: 0 });
    expect(dispose).toHaveBeenCalledOnce();
    expect(capture).toHaveBeenCalledOnce();
    expect(snapshot).not.toHaveBeenCalled();
    expect(memoryPrisma.designSnapshot.all().map(row => row.tokens)).toEqual(
      Array.from({ length: 5 }, (_, i) => ({ externalId: `doc/1:${i}` })),
    );
  });

  it("pins with at most four fetches in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    customProvider({ snapshot: async () => { peak = Math.max(peak, ++inFlight); await new Promise((r) => setTimeout(r, 2)); inFlight--; return {}; } });
    for (let i = 0; i < 10; i++) seedLink({ externalId: `l${i}` });
    expect(await pinForProposal("p1", "proposal_submit", { actorType: "user", actorUuid: "u" })).toEqual({ pinned: 10, failed: 0 });
    expect(peak).toBe(4);
  });

  it("records the failure activity even when no actor is passed and the author is the only identity", async () => {
    fakeProvider().setFailureMode("auth");
    seedLink();
    expect(await pinForProposal("p1", "proposal_submit")).toEqual({ pinned: 0, failed: 1 });
    expect(createActivity).toHaveBeenCalledWith(expect.objectContaining({ actorType: "agent", actorUuid: "agent-1", action: "design_snapshot_failed" }));
  });

  it("is a no-op without links or for an unknown proposal, and survives a failing row write", async () => {
    fakeProvider();
    expect(await pinForProposal("p1", "proposal_submit")).toEqual({ pinned: 0, failed: 0 });
    expect(await pinForProposal("nope", "proposal_submit")).toEqual({ pinned: 0, failed: 0 });
    seedLink();
    vi.spyOn(memoryPrisma.designSnapshot, "create").mockRejectedValue(new Error("db down"));
    expect(await pinForProposal("p1", "proposal_submit")).toEqual({ pinned: 0, failed: 1 });
    expect(createActivity).toHaveBeenCalledWith(expect.objectContaining({ value: expect.objectContaining({ failures: [expect.objectContaining({ code: "upstream", message: "Snapshot could not be saved" })] }) }));
  });

  it("pinForProposalInBackground never throws or rejects, even when the database fails", async () => {
    vi.spyOn(memoryPrisma.proposal, "findFirst").mockRejectedValue(new Error("db down"));
    expect(() => pinForProposalInBackground("p1", "proposal_submit", { actorType: "agent", actorUuid: "a" })).not.toThrow();
    await new Promise((r) => setTimeout(r, 5));
  });
});
