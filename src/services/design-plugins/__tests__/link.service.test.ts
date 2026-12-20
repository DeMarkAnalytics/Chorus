import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./memory-prisma")).memoryPrisma }));
vi.mock("@/services/project-access.service", async () => (await import("./design-test-kit")).accessMock);
vi.mock("@/services/activity.service", () => ({ createActivity: vi.fn(async () => ({})) }));

import { ApiError } from "@/lib/api-handler";
import { MAX_LINKS_PER_TARGET, createAndLink, linkDesign, listLinks, unlinkDesign } from "../link.service";
import { lockedProject, memoryPrisma } from "./memory-prisma";
import { access, agent, COMPANY, customProvider, fakeProvider, otherUser, PROJECT, readOnlyAgent, resetWorld, seedLink, superAdmin, user } from "./design-test-kit";

const auth = (a: unknown) => a as Parameters<typeof linkDesign>[0];
const status = async (p: Promise<unknown>) => ((await p.then(() => null, (e) => e)) as ApiError | null)?.status ?? null;

beforeEach(resetWorld);
afterEach(() => vi.unstubAllEnvs());

describe("requireCredential", () => {
  it("fails with auth before the provider runs when the actor has no usable credential, and only when asked", async () => {
    const resolve = vi.fn(async () => ({ providerId: "fake", externalId: "x", kind: "file" as const }));
    customProvider({ resolve });
    const input = { proposalUuid: "p1", providerId: "fake", urlOrId: "x" };
    expect(await linkDesign(auth(agent), input, { requireCredential: true })).toMatchObject({ ok: false, code: "auth" });
    expect(resolve).not.toHaveBeenCalled();
    expect(await linkDesign(auth(agent), input)).toMatchObject({ ok: true });
    expect(resolve).toHaveBeenCalledOnce();
  });
});

describe("linkDesign", () => {
  it("links a pasted URL to a proposal and fills kind, title and url from the provider", async () => {
    fakeProvider();
    const result = await linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "https://fake-design.example/frame/f1" });
    expect(result).toMatchObject({ ok: true, link: { providerId: "fake", externalId: "f1", kind: "frame", title: "Fake frame f1", url: "https://fake-design.example/frame/f1", proposalUuid: "p1", documentUuid: null, projectUuid: PROJECT, createdByUuid: "user-1" } });
    expect(memoryPrisma.designLink.all()).toHaveLength(1);
  });

  it("links the URL the fake provider itself hands out (editor URL round trip)", async () => {
    const fake = fakeProvider();
    const ref = await fake.resolve({ companyUuid: COMPANY, config: {}, signal: new AbortController().signal }, "abc");
    const editor = await fake.editorUrl({ companyUuid: COMPANY, config: {}, signal: new AbortController().signal }, ref);
    const result = await linkDesign(auth(agent), { proposalUuid: "p1", providerId: "fake", urlOrId: editor });
    expect(result).toMatchObject({ ok: true, link: { externalId: "abc", kind: "file" } });
  });

  it("links to a document, and to both when they share a project", async () => {
    fakeProvider();
    expect(await linkDesign(auth(user), { documentUuid: "d1", providerId: "fake", urlOrId: "x" })).toMatchObject({ ok: true, link: { documentUuid: "d1", proposalUuid: null } });
    expect(await linkDesign(auth(user), { proposalUuid: "p1", documentUuid: "d1", providerId: "fake", urlOrId: "y" })).toMatchObject({ ok: true, link: { documentUuid: "d1", proposalUuid: "p1" } });
  });

  it("rejects a link with neither proposalUuid nor documentUuid", async () => {
    fakeProvider();
    expect(await status(linkDesign(auth(user), { providerId: "fake", urlOrId: "x" }))).toBe(422);
    expect(await status(linkDesign(auth(user), { proposalUuid: "", providerId: "fake", urlOrId: "x" }))).toBe(422);
    expect(memoryPrisma.designLink.all()).toEqual([]);
  });

  it("rejects a proposal and document from different projects, and bad input", async () => {
    fakeProvider();
    access.entities.set("document:d2", "proj-2");
    expect(await status(linkDesign(auth(user), { proposalUuid: "p1", documentUuid: "d2", providerId: "fake", urlOrId: "x" }))).toBe(422);
    expect(await status(linkDesign(auth(user), { proposalUuid: "p1", providerId: "", urlOrId: "x" }))).toBe(422);
    expect(await status(linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "  " }))).toBe(422);
    expect(await status(linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "x".repeat(2049) }))).toBe(422);
  });

  it("enforces access: unknown target 404, view-only project 403, agent without document:write 403, super admin 403", async () => {
    fakeProvider();
    expect(await status(linkDesign(auth(user), { proposalUuid: "nope", providerId: "fake", urlOrId: "x" }))).toBe(404);
    access.viewOnly.add(PROJECT);
    expect(await status(linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "x" }))).toBe(403);
    access.viewOnly.clear();
    expect(await status(linkDesign(auth(readOnlyAgent), { proposalUuid: "p1", providerId: "fake", urlOrId: "x" }))).toBe(403);
    expect(await status(linkDesign(auth(superAdmin), { proposalUuid: "p1", providerId: "fake", urlOrId: "x" }))).toBe(403);
    expect(memoryPrisma.designLink.all()).toEqual([]);
  });

  it("returns a typed failure for an unknown or disabled provider and for provider errors", async () => {
    fakeProvider();
    expect(await linkDesign(auth(user), { proposalUuid: "p1", providerId: "nope", urlOrId: "x" })).toMatchObject({ ok: false, code: "not_found" });
    memoryPrisma.designPluginConfig.reset();
    expect(await linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "x" })).toMatchObject({ ok: false, code: "unsupported" });
    resetWorld();
    const fake = fakeProvider();
    expect(await linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "missing-1" })).toMatchObject({ ok: false, code: "not_found" });
    fake.setFailureMode("auth");
    expect(await linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "x" })).toMatchObject({ ok: false, code: "auth" });
    expect(memoryPrisma.designLink.all()).toEqual([]);
  });

  it("links the same asset to the same target once", async () => {
    fakeProvider();
    const a = await linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "abc" });
    const b = await linkDesign(auth(agent), { proposalUuid: "p1", providerId: "fake", urlOrId: "https://fake-design.example/file/abc/edit" });
    expect(a.ok && b.ok && a.link.uuid === b.link.uuid).toBe(true);
    expect(memoryPrisma.designLink.all()).toHaveLength(1);
  });

  it("locks the target row while it links", async () => {
    fakeProvider();
    const raw = vi.spyOn(memoryPrisma, "$queryRaw");
    await linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "a" });
    await linkDesign(auth(user), { documentUuid: "d1", providerId: "fake", urlOrId: "b" });
    expect(raw).toHaveBeenCalledTimes(2);
    const queries = (raw.mock.calls as unknown[][]).map((call) => String(call[0]));
    expect(queries[0]).toContain("Proposal");
    expect(queries[1]).toContain("Document");
  });

  it("refuses to link to a target that vanished before the lock", async () => {
    fakeProvider();
    vi.spyOn(memoryPrisma, "$queryRaw").mockResolvedValue([]);
    expect(await status(linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "a" }))).toBe(404);
    expect(memoryPrisma.designLink.all()).toEqual([]);
  });

  it("refuses to link when the target moved to another project after the access check", async () => {
    fakeProvider();
    lockedProject.uuid = "proj-moved";
    expect(await status(linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "a" }))).toBe(409);
    expect(memoryPrisma.designLink.all()).toEqual([]);
  });

  it("caps the links on one target", async () => {
    fakeProvider();
    for (let i = 0; i < MAX_LINKS_PER_TARGET; i++) seedLink({ externalId: `a${i}` });
    expect(await status(linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "one-more" }))).toBe(409);
  });

  it("drops a javascript: url and refuses a malformed asset from the provider", async () => {
    customProvider({ resolve: async () => ({ providerId: "fake", externalId: "evil", kind: "file", url: "javascript:alert(1)", title: "  T  " }) });
    expect(await linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "x" })).toMatchObject({ ok: true, link: { url: null, title: "T" } });
    customProvider({ resolve: async () => ({ providerId: "fake", externalId: "", kind: "file" }) });
    expect(await linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "y" })).toMatchObject({ ok: false, code: "upstream" });
    customProvider({ resolve: async () => ({ providerId: "fake", externalId: "k", kind: "wat" as never }) });
    expect(await linkDesign(auth(user), { proposalUuid: "p1", providerId: "fake", urlOrId: "z" })).toMatchObject({ ok: false, code: "upstream" });
  });
});

describe("createAndLink", () => {
  it("creates a file through the provider and links it in one call", async () => {
    fakeProvider();
    const result = await createAndLink(auth(user), { proposalUuid: "p1", providerId: "fake", title: "Checkout flow" });
    expect(result).toMatchObject({ ok: true, link: { externalId: "fake-file-1", kind: "file", title: "Checkout flow", proposalUuid: "p1", projectUuid: PROJECT } });
    expect(memoryPrisma.designLink.all()).toHaveLength(1);
    expect(await createAndLink(auth(user), { proposalUuid: "p1", providerId: "fake", title: "Second" })).toMatchObject({ ok: true, link: { externalId: "fake-file-2" } });
  });

  it("returns unsupported when capabilities.create is false, or createFile is missing, and creates nothing", async () => {
    const createFile = vi.fn();
    const fake = fakeProvider();
    customProvider({ capabilities: { ...fake.capabilities, create: false }, createFile });
    expect(await createAndLink(auth(user), { proposalUuid: "p1", providerId: "fake", title: "T" })).toMatchObject({ ok: false, code: "unsupported" });
    expect(createFile).not.toHaveBeenCalled();
    customProvider({ capabilities: { ...fake.capabilities, create: true }, createFile: undefined });
    expect(await createAndLink(auth(user), { proposalUuid: "p1", providerId: "fake", title: "T" })).toMatchObject({ ok: false, code: "unsupported" });
    expect(memoryPrisma.designLink.all()).toEqual([]);
  });

  it("validates the title and target, and stores nothing when the provider fails", async () => {
    const fake = fakeProvider();
    expect(await status(createAndLink(auth(user), { proposalUuid: "p1", providerId: "fake", title: " " }))).toBe(422);
    expect(await status(createAndLink(auth(user), { providerId: "fake", title: "T" }))).toBe(422);
    fake.setFailureMode("editor_not_open");
    expect(await createAndLink(auth(user), { proposalUuid: "p1", providerId: "fake", title: "T" })).toMatchObject({ ok: false, code: "editor_not_open" });
    expect(memoryPrisma.designLink.all()).toEqual([]);
  });
});

describe("unlinkDesign and listLinks", () => {
  it("lists by proposal, document and project, and unlinks with its snapshots", async () => {
    fakeProvider();
    const onProposal = seedLink({ externalId: "a" });
    const onDocument = seedLink({ externalId: "b", proposalUuid: null, documentUuid: "d1" });
    seedLink({ externalId: "other", projectUuid: "proj-2", proposalUuid: "p2" });
    seedLink({ externalId: "foreign", companyUuid: "company-2" });
    expect((await listLinks(auth(user), { proposalUuid: "p1" })).map((l) => l.externalId)).toEqual(["a"]);
    expect((await listLinks(auth(user), { documentUuid: "d1" })).map((l) => l.externalId)).toEqual(["b"]);
    expect((await listLinks(auth(agent), { projectUuid: PROJECT })).map((l) => l.externalId)).toEqual(["a", "b"]);

    memoryPrisma.designSnapshot.seed({ linkUuid: onProposal.uuid, trigger: "manual", pinned: false, createdByUuid: "user-1" });
    expect(await unlinkDesign(auth(user), onProposal.uuid)).toEqual({ uuid: onProposal.uuid });
    expect((await listLinks(auth(user), { projectUuid: PROJECT })).map((l) => l.uuid)).toEqual([onDocument.uuid]);
    expect(memoryPrisma.designSnapshot.all()).toEqual([]);
  });

  it("locks the link row before deleting it", async () => {
    const link = seedLink();
    const raw = vi.spyOn(memoryPrisma, "$queryRaw");
    await unlinkDesign(auth(user), link.uuid);
    expect(String((raw.mock.calls[0] as unknown[][])[0])).toContain("DesignLink");
  });

  it("requires exactly one scope and respects project access", async () => {
    expect(await status(listLinks(auth(user), {}))).toBe(422);
    expect(await status(listLinks(auth(user), { proposalUuid: "p1", projectUuid: PROJECT }))).toBe(422);
    access.hidden.add(PROJECT);
    expect(await status(listLinks(auth(user), { projectUuid: PROJECT }))).toBe(404);
    expect(await status(listLinks(auth(user), { proposalUuid: "p1" }))).toBe(404);
  });

  it("refuses unlink for a stranger's project, a view-only role, a missing link and another company's link", async () => {
    const link = seedLink();
    access.viewOnly.add(PROJECT);
    expect(await status(unlinkDesign(auth(user), link.uuid))).toBe(403);
    access.viewOnly.clear();
    access.hidden.add(PROJECT);
    expect(await status(unlinkDesign(auth(user), link.uuid))).toBe(404);
    access.hidden.clear();
    expect(await status(unlinkDesign(auth(user), "nope"))).toBe(404);
    expect(await status(unlinkDesign(auth({ ...otherUser, companyUuid: "company-2" }), link.uuid))).toBe(404);
    expect(await status(unlinkDesign(auth(readOnlyAgent), link.uuid))).toBe(403);
    expect(memoryPrisma.designLink.all()).toHaveLength(1);
  });

  it("returns the latest and the pinned snapshot per link without any image bytes", async () => {
    fakeProvider();
    const link = seedLink();
    const image = Buffer.from("PNGBYTES");
    memoryPrisma.designSnapshot.seed({ linkUuid: link.uuid, trigger: "proposal_submit", pinned: true, imageMime: "image/png", image, tokens: { a: 1 }, code: "x", createdByUuid: "u" });
    const pinned = memoryPrisma.designSnapshot.seed({ linkUuid: link.uuid, trigger: "proposal_approve", pinned: true, imageMime: "image/png", image, createdByUuid: "u" });
    const latestError = memoryPrisma.designSnapshot.seed({ linkUuid: link.uuid, trigger: "manual", pinned: false, error: "auth: nope", createdByUuid: "u" });
    const findMany = vi.spyOn(memoryPrisma.designSnapshot, "findMany");

    const [dto] = await listLinks(auth(user), { proposalUuid: "p1" });
    expect(dto.latestSnapshot).toMatchObject({ uuid: latestError.uuid, error: "auth: nope", imageUrl: null, pinned: false });
    expect(dto.pinnedSnapshot).toMatchObject({ uuid: pinned.uuid, pinned: true, trigger: "proposal_approve", imageUrl: `/api/design/snapshots/${pinned.uuid}/image` });
    expect(JSON.stringify(dto)).not.toContain("PNGBYTES");
    for (const key of ["image", "tokens", "code"]) expect(dto.pinnedSnapshot).not.toHaveProperty(key);
    for (const [args] of findMany.mock.calls) {
      expect(args?.select).toBeDefined();
      expect(args?.select).not.toHaveProperty("image");
    }
  });
});
