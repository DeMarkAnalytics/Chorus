import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";
vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/services/project-access.service", async () => {
  const actual = await vi.importActual<typeof import("@/services/project-access.service")>("@/services/project-access.service");
  const { accessMock } = await import("./design-test-kit");
  return { ...actual, ...accessMock };
});

import type { AgentAuthContext } from "@/types/auth";
import { startDatabase } from "./design-database-kit";
import { access, customProvider, fakeProvider, resetWorld, user } from "./design-test-kit";

// The queries the services issue, run through the real Prisma engine on in-memory PostgreSQL.
describe("design links and snapshots against isolated in-memory PostgreSQL", () => {
  let db: PrismaClient;
  let stop: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    ({ db, stop } = await startDatabase());
    state.db = db;
  }, 60_000);
  afterAll(() => stop?.());

  async function world(name: string) {
    resetWorld();
    fakeProvider();
    const company = await db.company.create({ data: { name } });
    const author = await db.user.create({ data: { companyUuid: company.uuid, oidcSub: name, email: `${name}@test.local`, name } });
    const project = await db.project.create({ data: { companyUuid: company.uuid, name: "p" } });
    const proposal = await db.proposal.create({
      data: { companyUuid: company.uuid, projectUuid: project.uuid, title: "t", inputType: "manual", inputUuids: [], createdByUuid: author.uuid, createdByType: "user" },
    });
    access.entities.set(`proposal:${proposal.uuid}`, project.uuid);
    await db.designPluginConfig.create({ data: { companyUuid: company.uuid, providerId: "fake", enabled: true, config: {}, updatedByUuid: author.uuid } });
    const actor = { ...user, companyUuid: company.uuid, actorUuid: author.uuid };
    return { companyUuid: company.uuid, projectUuid: project.uuid, proposalUuid: proposal.uuid, actor };
  }

  // The pictures of a submission are drawn after its commit, so wait until every link has its row. An approval
  // draws none after it: it approves copies of the pictures that its check found.
  async function submitAndApprove(w: Awaited<ReturnType<typeof world>>, links: number) {
    const { submitProposal, approveProposal } = await import("../../proposal.service");
    const content = "# Design check\n\nBuild the linked design; the builder follows the pinned snapshot from approval. ".repeat(2);
    const idea = await db.idea.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "idea", createdByUuid: w.actor.actorUuid, status: "elaborated", elaborationStatus: "resolved" } });
    await db.proposal.update({
      where: { uuid: w.proposalUuid },
      data: {
        inputType: "idea",
        inputUuids: [idea.uuid],
        documentDrafts: [{ uuid: "d1", type: "prd", title: "PRD", content }],
        taskDrafts: [{ uuid: "t1", title: "Build", description: "d", acceptanceCriteriaItems: [{ description: "matches the pinned snapshot" }] }],
      },
    });
    const by = { actorType: "user" as const, actorUuid: w.actor.actorUuid };
    const snapshots = (trigger: string) => db.designSnapshot.count({ where: { trigger, link: { proposalUuid: w.proposalUuid } } });
    const submitted = await snapshots("proposal_submit");
    await submitProposal(w.proposalUuid, w.companyUuid, by);
    await vi.waitFor(async () => expect(await snapshots("proposal_submit")).toBe(submitted + links), { timeout: 10_000 });
    await approveProposal(w.proposalUuid, w.companyUuid, w.actor.actorUuid, "ok", "user");
  }

  it("links, pins, lists with explicit selects and serves the image bytes", async () => {
    const w = await world("links");
    const { linkDesign, listLinks } = await import("../link.service");
    const { pinForProposal, refreshLink, getSnapshotImage, getSnapshot } = await import("../snapshot.service");
    const linked = await linkDesign(w.actor, { proposalUuid: w.proposalUuid, providerId: "fake", urlOrId: "https://fake-design.example/frame/f1/edit" });
    expect(linked).toMatchObject({ ok: true, link: { externalId: "f1", kind: "frame" } });
    if (!linked.ok) throw new Error("unreachable");

    const version = { sourceRevision: "fake-v1", sourceSavedAt: "2026-01-01T00:00:00.000Z" };
    expect(await refreshLink(w.actor, linked.link.uuid)).toMatchObject({ ok: true, snapshot: version });
    await db.proposal.update({ where: { uuid: w.proposalUuid }, data: { status: "pending" } });
    expect(await pinForProposal(w.proposalUuid, { actorType: "user", actorUuid: w.actor.actorUuid })).toEqual({ pinned: 1, failed: 0 });
    // The approval draws nothing: the design has the saved version of the stored pictures, so it approves a copy.
    const { approveProposal } = await import("../../proposal.service");
    await approveProposal(w.proposalUuid, w.companyUuid, w.actor.actorUuid, "ok", "user");

    const [dto] = await listLinks(w.actor, { proposalUuid: w.proposalUuid });
    expect(dto.latestSnapshot).toMatchObject({ trigger: "proposal_approve", pinned: true, ...version });
    expect(dto.pinnedSnapshot).toMatchObject({ trigger: "proposal_approve", pinned: true, imageMime: "image/png", ...version });
    expect(Object.keys(dto.pinnedSnapshot!).sort()).toEqual(["createdAt", "createdByUuid", "error", "imageMime", "imageReduced", "imageUrl", "linkUuid", "pinned", "sourceRevision", "sourceSavedAt", "trigger", "uuid"]);
    const captured = await db.designSnapshot.findMany({
      where: { linkUuid: linked.link.uuid },
      select: { trigger: true, sourceRevision: true, sourceSavedAt: true },
    });
    expect(captured.map((row) => row.trigger).sort()).toEqual(["manual", "proposal_approve", "proposal_submit"]);
    for (const row of captured) expect(row).toMatchObject({ sourceRevision: version.sourceRevision, sourceSavedAt: new Date(version.sourceSavedAt) });

    const image = await getSnapshotImage(w.actor, dto.pinnedSnapshot!.uuid);
    expect(image.mime).toBe("image/png");
    expect(image.bytes.subarray(1, 4).toString()).toBe("PNG");
    const detail = await getSnapshot(w.actor, dto.pinnedSnapshot!.uuid);
    expect(detail).toMatchObject(version);
    expect(detail.tokens).toMatchObject({ source: "f1" });
    expect(detail.code).toContain("data-design");
  });

  it("stores whether an image was reduced, and defaults to a normal image", async () => {
    const w = await world("reduced");
    const { linkDesign, listLinks } = await import("../link.service");
    const { refreshLink, getSnapshot } = await import("../snapshot.service");
    const { approveProposal } = await import("../../proposal.service");
    const linked = await linkDesign(w.actor, { proposalUuid: w.proposalUuid, providerId: "fake", urlOrId: "abc" });
    if (!linked.ok) throw new Error("unreachable");
    const stored = () => db.designSnapshot.findMany({ where: { linkUuid: linked.link.uuid }, orderBy: { createdAt: "asc" }, select: { trigger: true, imageReduced: true } });

    expect(await refreshLink(w.actor, linked.link.uuid)).toMatchObject({ ok: true, snapshot: { imageReduced: false } });
    expect(await stored()).toEqual([{ trigger: "manual", imageReduced: false }]);

    // This provider cannot tell its saved version, so the check before the approval draws the design again.
    customProvider({ currentRevision: undefined, snapshot: async () => ({ image: { mime: "image/png", bytes: Buffer.from("png"), reduced: true } }) });
    const reduced = await refreshLink(w.actor, linked.link.uuid);
    expect(reduced).toMatchObject({ ok: true, snapshot: { imageReduced: true } });
    await db.proposal.update({ where: { uuid: w.proposalUuid }, data: { status: "pending" } });
    await approveProposal(w.proposalUuid, w.companyUuid, w.actor.actorUuid, "ok", "user");
    // The approved picture is a copy, and keeps the mark of the picture it was copied from.
    expect(await stored()).toEqual([
      { trigger: "manual", imageReduced: false }, { trigger: "manual", imageReduced: true },
      { trigger: "approval_check", imageReduced: true }, { trigger: "proposal_approve", imageReduced: true },
    ]);
    const [dto] = await listLinks(w.actor, { proposalUuid: w.proposalUuid });
    expect(dto.latestSnapshot).toMatchObject({ trigger: "proposal_approve", imageReduced: true });
    expect(dto.pinnedSnapshot).toMatchObject({ pinned: true, imageReduced: true });
    if (!reduced.ok) throw new Error("unreachable");
    expect(await getSnapshot(w.actor, reduced.snapshot.uuid)).toMatchObject({ imageReduced: true });

    // A failed snapshot is an error row with the column's default.
    customProvider({ snapshot: async () => { throw new Error("boom"); } });
    expect(await refreshLink(w.actor, linked.link.uuid)).toMatchObject({ ok: false });
    expect((await stored()).at(-1)).toEqual({ trigger: "manual", imageReduced: false });
  });

  it("records provider failures as error rows that read back as the latest snapshot", async () => {
    const w = await world("failures");
    const { linkDesign, listLinks } = await import("../link.service");
    const { refreshLink } = await import("../snapshot.service");
    const linked = await linkDesign(w.actor, { proposalUuid: w.proposalUuid, providerId: "fake", urlOrId: "abc" });
    if (!linked.ok) throw new Error("unreachable");
    fakeProvider().setFailureMode("auth");
    expect(await refreshLink(w.actor, linked.link.uuid)).toMatchObject({ ok: false, code: "auth" });
    const [dto] = await listLinks(w.actor, { proposalUuid: w.proposalUuid });
    expect(dto.latestSnapshot).toMatchObject({ error: expect.stringMatching(/^auth: /), imageUrl: null, sourceRevision: null, sourceSavedAt: null });
    expect(dto.pinnedSnapshot).toBeNull();
  });

  it("unlinking removes the snapshots, and deleting a project removes its links and snapshots but no other project's", async () => {
    const w = await world("cleanup");
    const { linkDesign, unlinkDesign } = await import("../link.service");
    const { refreshLink } = await import("../snapshot.service");
    const { deleteProject } = await import("../../project.service");

    const other = await db.project.create({ data: { companyUuid: w.companyUuid, name: "other" } });
    const seedLink = async (projectUuid: string, externalId: string) => {
      const link = await db.designLink.create({ data: { companyUuid: w.companyUuid, projectUuid, proposalUuid: "x", providerId: "fake", externalId, kind: "file", createdByUuid: "u" } });
      await db.designSnapshot.create({ data: { linkUuid: link.uuid, trigger: "manual", createdByUuid: "u", image: Buffer.from("x"), imageMime: "image/png" } });
      return link.uuid;
    };

    const linked = await linkDesign(w.actor, { proposalUuid: w.proposalUuid, providerId: "fake", urlOrId: "gone" });
    if (!linked.ok) throw new Error("unreachable");
    await refreshLink(w.actor, linked.link.uuid);
    await unlinkDesign(w.actor, linked.link.uuid);
    expect(await db.designSnapshot.count({ where: { linkUuid: linked.link.uuid } })).toBe(0);

    await seedLink(w.projectUuid, "a");
    await seedLink(w.projectUuid, "b");
    const kept = await seedLink(other.uuid, "c");
    expect(await deleteProject(w.companyUuid, w.projectUuid)).toBe(true);
    expect(await db.designLink.count({ where: { projectUuid: w.projectUuid } })).toBe(0);
    expect((await db.designLink.findMany({ where: { companyUuid: w.companyUuid }, select: { uuid: true } })).map((l) => l.uuid)).toEqual([kept]);
    expect(await db.designSnapshot.count({ where: { link: { companyUuid: w.companyUuid } } })).toBe(1);
  });

  it("link -> real submit and approve pin both triggers -> a builder lists the pinned snapshots and fetches the image", async () => {
    const w = await world("lifecycle");
    const { linkDesign, listLinks, createAndLink } = await import("../link.service");
    const { getSnapshotImage } = await import("../snapshot.service");
    const created = await createAndLink(w.actor, { providerId: "fake", title: "New design", proposalUuid: w.proposalUuid });
    const linked = await linkDesign(w.actor, { proposalUuid: w.proposalUuid, providerId: "fake", urlOrId: "https://fake-design.example/frame/existing-1/edit" });
    expect(created).toMatchObject({ ok: true });
    expect(linked).toMatchObject({ ok: true });

    await submitAndApprove(w, 2);

    const rows = await db.designSnapshot.findMany({ where: { link: { proposalUuid: w.proposalUuid } }, select: { trigger: true, pinned: true, error: true } });
    for (const trigger of ["proposal_submit", "proposal_approve"]) {
      expect(rows.filter((r) => r.trigger === trigger)).toEqual([{ trigger, pinned: true, error: null }, { trigger, pinned: true, error: null }]);
    }
    expect((await db.proposal.findUniqueOrThrow({ where: { uuid: w.proposalUuid } })).status).toBe("approved");

    const builder: AgentAuthContext = { type: "agent", companyUuid: w.companyUuid, actorUuid: "builder-agent", roles: ["developer_agent"], permissions: ["design:read"], agentName: "Builder" };
    const links = await listLinks(builder, { proposalUuid: w.proposalUuid });
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.pinnedSnapshot).toMatchObject({ trigger: "proposal_approve", pinned: true, imageMime: "image/png" });
      expect((await getSnapshotImage(builder, link.pinnedSnapshot!.uuid)).bytes.subarray(1, 4).toString()).toBe("PNG");
    }
  }, 30_000);

  it("a failing provider leaves submit and approve successful: the submission stores an error row, the approval none, and both record a failure activity", async () => {
    const w = await world("provider-down");
    const { linkDesign } = await import("../link.service");
    const linked = await linkDesign(w.actor, { proposalUuid: w.proposalUuid, providerId: "fake", urlOrId: "abc" });
    expect(linked).toMatchObject({ ok: true });
    fakeProvider().setFailureMode("auth");

    await submitAndApprove(w, 1);

    expect((await db.proposal.findUniqueOrThrow({ where: { uuid: w.proposalUuid } })).status).toBe("approved");
    // The check before an approval writes no error row: the design card would show it as a failed snapshot.
    const rows = await db.designSnapshot.findMany({ where: { link: { proposalUuid: w.proposalUuid } }, select: { trigger: true, imageMime: true, error: true } });
    expect(rows).toEqual([{ trigger: "proposal_submit", imageMime: null, error: expect.stringMatching(/^auth: /) }]);
    // The design has no picture at all, so nothing was approved for it. That is recorded, as for the submission.
    await vi.waitFor(async () => {
      const failed = await db.activity.findMany({ where: { targetUuid: w.proposalUuid, action: "design_snapshot_failed" }, select: { value: true } });
      expect(failed.map((row) => (row.value as { trigger?: string }).trigger).sort()).toEqual(["proposal_approve", "proposal_submit"]);
      for (const row of failed) expect(row.value).toMatchObject({ failures: [{ code: "auth" }] });
    }, { timeout: 10_000 });
  }, 30_000);

  describe("revoking an approved proposal", () => {
    // A design whose saved version is its content, last saved before every submission of these tests.
    const draws = (code: string) => customProvider({
      currentRevision: async () => code,
      snapshot: async () => ({ code: { lang: "html", text: code }, source: { revision: code, savedAt: new Date("2026-01-01T00:00:00Z") } }),
    });
    const setUp = async (name: string) => {
      const w = await world(name);
      const { linkDesign, listLinks } = await import("../link.service");
      const { revokeProposal } = await import("../../proposal.service");
      const link = async (urlOrId: string) => {
        const linked = await linkDesign(w.actor, { proposalUuid: w.proposalUuid, providerId: "fake", urlOrId });
        if (!linked.ok) throw new Error("unreachable");
        return linked.link.uuid;
      };
      return {
        w, link,
        revoke: () => revokeProposal(w.proposalUuid, w.companyUuid, w.actor.actorUuid),
        approvedPictures: async () => (await listLinks(w.actor, { proposalUuid: w.proposalUuid })).map((row) => row.pinnedSnapshot),
        stored: () => db.designSnapshot.findMany({
          where: { link: { proposalUuid: w.proposalUuid } }, orderBy: { createdAt: "asc" }, select: { trigger: true, pinned: true, code: true },
        }),
      };
    };

    it("drops the approved picture but keeps it stored, and a failed capture on the next approval approves the newest stored picture", async () => {
      const { w, link, revoke, approvedPictures, stored } = await setUp("revoke-redraw");
      const { refreshLink } = await import("../snapshot.service");
      draws("A");
      const linkUuid = await link("a");
      await link("b");
      const otherLink = await db.designLink.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid: "other", providerId: "fake", externalId: "a", kind: "frame", createdByUuid: "u" } });
      const other = await db.designSnapshot.create({ data: { linkUuid: otherLink.uuid, trigger: "proposal_approve", pinned: true, createdByUuid: "u" } });
      await submitAndApprove(w, 2);
      expect(await approvedPictures()).toEqual([expect.objectContaining({ trigger: "proposal_approve" }), expect.objectContaining({ trigger: "proposal_approve" })]);

      await revoke();
      expect(await approvedPictures()).toEqual([null, null]);
      const kept = await stored();
      expect(kept).toHaveLength(4);
      for (const row of kept) expect(row).toMatchObject({ pinned: false, code: "A" });
      expect((await db.designSnapshot.findUniqueOrThrow({ where: { uuid: other.uuid } })).pinned).toBe(true);

      draws("B");
      expect(await refreshLink(w.actor, linkUuid)).toMatchObject({ ok: true });
      customProvider({ snapshot: async () => { throw new Error("unreachable tool"); } });
      await submitAndApprove(w, 2);
      // On purpose: the approval cannot draw, so it approves what Chorus last stored of each design.
      expect(await approvedPictures()).toEqual([expect.objectContaining({ trigger: "proposal_approve" }), expect.objectContaining({ trigger: "proposal_approve" })]);
      expect((await stored()).filter((row) => row.pinned && row.trigger === "proposal_approve").map((row) => row.code).sort()).toEqual(["A", "B"]);

      draws("B");
      await revoke();
      await submitAndApprove(w, 2);
      const pinned = (await stored()).filter((row) => row.pinned);
      expect(pinned).toHaveLength(4);
      for (const row of pinned) expect(row.code).toBe("B");
    }, 30_000);

    it("keeps a design that is linked to the proposal and to one of its documents, and deletes one linked to the document only", async () => {
      const { w, link, revoke, approvedPictures, stored } = await setUp("revoke-both-targets");
      const { linkDesign } = await import("../link.service");
      draws("A");
      const onProposal = await link("a");
      await submitAndApprove(w, 1);
      const { uuid: documentUuid } = await db.document.findFirstOrThrow({ where: { proposalUuid: w.proposalUuid } });
      access.entities.set(`document:${documentUuid}`, w.projectUuid);
      const target = { providerId: "fake", documentUuid };
      const onBoth = await linkDesign(w.actor, { ...target, urlOrId: "b", proposalUuid: w.proposalUuid });
      const onDocument = await linkDesign(w.actor, { ...target, urlOrId: "c" });
      if (!onBoth.ok || !onDocument.ok) throw new Error("unreachable");
      await db.designSnapshot.create({ data: { linkUuid: onBoth.link.uuid, trigger: "proposal_approve", pinned: true, code: "A", createdByUuid: "u" } });

      await revoke();
      expect(await db.designLink.findMany({ where: { companyUuid: w.companyUuid }, orderBy: { createdAt: "asc" }, select: { uuid: true, documentUuid: true } }))
        .toEqual([{ uuid: onProposal, documentUuid: null }, { uuid: onBoth.link.uuid, documentUuid: null }]);
      expect(await approvedPictures()).toEqual([null, null]);
      expect((await stored()).map((row) => row.code)).toEqual(["A", "A", "A"]);
    }, 30_000);

    /** Starts a capture that ends only after `finish()`. */
    const startCapture = async (w: Awaited<ReturnType<typeof world>>) => {
      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      customProvider({ snapshot: async () => { started.resolve(); await finish.promise; return { code: { lang: "html", text: "A" } }; } });
      await db.proposal.update({ where: { uuid: w.proposalUuid }, data: { status: "pending", reviewedAt: new Date("2029-01-01T00:00:00Z") } });
      const { pinForProposal } = await import("../snapshot.service");
      const pinning = pinForProposal(w.proposalUuid);
      await started.promise;
      return () => { finish.resolve(); return pinning; };
    };
    const approved = { status: "approved", reviewedAt: new Date("2030-01-01T00:00:00Z") };

    // Only a submission has a capture that can still run: an approval pins its pictures in its own transaction.
    it.each([
      ["rejected", ["reject"]],
      ["rejected and submitted again", ["reject", { status: "pending" }]],
      ["approved, revoked and submitted again", [approved, "revoke", { status: "pending" }]],
    ] as const)("does not pin the capture for the submission still running when the proposal was %s", async (when, steps) => {
      const trigger = "proposal_submit";
      const { w, link, revoke, approvedPictures, stored } = await setUp(`submission ${when}`);
      const { rejectProposal } = await import("../../proposal.service");
      await link("a");
      const finish = await startCapture(w);
      for (const step of steps) {
        if (step === "revoke") await revoke();
        else if (step === "reject") await rejectProposal(w.proposalUuid, w.actor.actorUuid, "redraw it");
        else await db.proposal.update({ where: { uuid: w.proposalUuid }, data: step });
      }
      expect(await finish()).toEqual({ pinned: 0, failed: 0 });
      expect(await stored()).toEqual([{ trigger, pinned: false, code: "A" }]);
      expect(await approvedPictures()).toEqual([null]);
    }, 30_000);

    it.each(["approved", "draft"] as const)("captures nothing for a submission when the proposal is %s before the capture starts", async (status) => {
      const { w, link, stored } = await setUp(`proposal_submit ${status}`);
      draws("A");
      await link("a");
      await db.proposal.update({ where: { uuid: w.proposalUuid }, data: { status, reviewedAt: new Date("2029-01-01T00:00:00Z") } });
      const { pinForProposal } = await import("../snapshot.service");
      expect(await pinForProposal(w.proposalUuid)).toEqual({ pinned: 0, failed: 0 });
      expect(await stored()).toEqual([]);
    }, 30_000);

    it("does not cover the approved picture with a submission's capture that ends after the approval", async () => {
      const { w, link, approvedPictures, stored } = await setUp("late-submission");
      await link("a");
      const finish = await startCapture(w);
      draws("B");
      // The approval's check draws the design, because no picture of this saved version is stored yet.
      const { approveProposal } = await import("../../proposal.service");
      await approveProposal(w.proposalUuid, w.companyUuid, w.actor.actorUuid, null, "user");
      expect(await finish()).toEqual({ pinned: 0, failed: 0 });
      expect(await stored()).toEqual([
        { trigger: "approval_check", pinned: false, code: "B" }, { trigger: "proposal_approve", pinned: true, code: "B" },
        { trigger: "proposal_submit", pinned: false, code: "A" },
      ]);
      expect(await approvedPictures()).toEqual([expect.objectContaining({ trigger: "proposal_approve" })]);
    }, 30_000);
  });

  it("persists a single encrypted preview under racing opens and removes it on unlink", async () => {
    const w = await world("grant-race");
    const { setOwnCredential } = await import("../credential.service");
    const { openSession } = await import("../session.service");
    const { readPreview } = await import("../embed.service");
    const { linkDesign, listLinks, unlinkDesign } = await import("../link.service");
    const writer = { ...w.actor, workspaceAdmin: true };
    await setOwnCredential(writer, "fake", { token: "fixture", scope: "write" });
    const linked = await linkDesign(writer, { proposalUuid: w.proposalUuid, providerId: "fake", urlOrId: "file" });
    if (!linked.ok) throw new Error("link failed");
    const { uuid } = linked.link;
    const open = vi.spyOn(fakeProvider(), "openEmbed");
    const close = vi.spyOn(fakeProvider(), "closeEmbed");
    const sessions = await Promise.all([openSession(writer, uuid), openSession(writer, uuid)]);
    expect(open).toHaveBeenCalledOnce();
    expect(sessions.some((session) => session.ok && session.embedAvailable)).toBe(true);
    const reader = { ...w.actor, actorUuid: "reader", designer: false };
    const { embedUrl } = await readPreview(reader, uuid);
    const grant = new URL(embedUrl!).hash.slice(1);
    expect(grant).toBeTruthy();
    const row = await db.designLink.findUniqueOrThrow({ where: { uuid } });
    expect(row.embedGrant).toMatch(/^v1:/);
    expect(row.embedGrant).not.toContain(grant);
    expect(row.embedGrantClaimedAt).toBeNull();
    expect(row.embedGrantExpiresAt!.getTime()).toBeGreaterThan(Date.now());
    const links = await listLinks(reader, { proposalUuid: w.proposalUuid });
    expect(JSON.stringify(links)).not.toContain(grant);
    expect(JSON.stringify(links)).not.toContain("embedGrant");
    await unlinkDesign(writer, uuid);
    expect(close).toHaveBeenCalledOnce();
    expect(await db.designLink.count({ where: { uuid } })).toBe(0);
  }, 30_000);
});
