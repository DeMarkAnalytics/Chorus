import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";
import type { AuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({ ...await original<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth }));

import { POST as checkRoute } from "@/app/api/proposals/[uuid]/design-check/route";
import { designCheckLimits } from "../design-check.service";
import type { DesignProviderErrorCode } from "../provider";
import { registerDesignProvider } from "../registry";
import { createFakeProvider } from "../providers/fake";
import { setOwnCredential } from "../credential.service";
import { listLinks } from "../link.service";
import { pinForProposal, refreshLink } from "../snapshot.service";
import { adminAgent, callRoute, createWorld, startDatabase, type World } from "./design-database-kit";
import { designCheckKit, picture } from "./design-check-kit";
import { customProvider, resetWorld } from "./design-test-kit";

describe("the design check before an approval, on a real database", () => {
  let db: PrismaClient;
  let stop: (() => Promise<void>) | undefined;
  let w: World;
  let kit: ReturnType<typeof designCheckKit>;
  const limits = { ...designCheckLimits };

  beforeAll(async () => {
    ({ db, stop } = await startDatabase());
    state.db = db;
  }, 60_000);
  afterAll(() => stop?.());
  beforeEach(async () => {
    resetWorld();
    w = await createWorld(db);
    kit = designCheckKit(db, w);
  });
  afterEach(() => { Object.assign(designCheckLimits, limits); });

  const SAME = { result: "same", checked: true, failure: null };
  const design = (found: Awaited<ReturnType<typeof kit.check>>, linkUuid: string) => found.designs.find((one) => one.linkUuid === linkUuid)!;
  const errorRows = (proposalUuid: string) => db.designSnapshot.count({ where: { error: { not: null }, link: { proposalUuid } } });

  describe("the results and their order", () => {
    it("same: asks each design's saved version once and draws nothing when no new version was saved", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "other/b");
      const draw = vi.spyOn(kit.fake, "snapshot");
      const ask = vi.spyOn(kit.fake, "currentRevision");

      const found = await kit.check(proposalUuid);
      expect(found.needsConfirmation).toBe(false);
      expect(found.designs).toHaveLength(2);
      const a = design(found, links["doc/a"]);
      expect(a).toMatchObject({ ...SAME, title: "Fake frame doc/a", kind: "frame" });
      expect(a.submitted).toEqual({ snapshotUuid: expect.any(String), imageUrl: `/api/design/snapshots/${a.submitted!.snapshotUuid}/image`, savedAt: "2026-01-01T00:00:00.000Z" });
      expect(a.current).toEqual(a.submitted);
      expect(await kit.bytesOf(a.current!.snapshotUuid)).toBe("picture doc/a");
      expect(ask).toHaveBeenCalledTimes(2);
      expect(draw).not.toHaveBeenCalled();
      expect(await kit.stored(proposalUuid, "approval_check")).toBe(0);
    });

    it("changed: draws the new version once, stores it unpinned, and finds it again without drawing", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      kit.save("doc", { "doc/a": picture("edited") });
      const draw = vi.spyOn(kit.fake, "snapshot");

      const found = await kit.check(proposalUuid);
      expect(found.needsConfirmation).toBe(true);
      const a = design(found, links["doc/a"]);
      expect(a).toMatchObject({ result: "changed", checked: true, failure: null });
      expect(await kit.bytesOf(a.submitted!.snapshotUuid)).toBe("picture doc/a");
      expect(await kit.bytesOf(a.current!.snapshotUuid)).toBe("picture edited");
      expect(draw).toHaveBeenCalledTimes(1);
      expect(await db.designSnapshot.findUniqueOrThrow({ where: { uuid: a.current!.snapshotUuid }, select: { trigger: true, pinned: true, createdByUuid: true } }))
        .toEqual({ trigger: "approval_check", pinned: false, createdByUuid: w.person.actorUuid });

      expect(design(await kit.check(proposalUuid), links["doc/a"])).toMatchObject({ result: "changed", current: a.current });
      expect(draw).toHaveBeenCalledTimes(1);
      // The check changes nothing on the proposal.
      expect((await listLinks(w.person, { proposalUuid }))[0].pinnedSnapshot).toMatchObject({ uuid: a.submitted!.snapshotUuid, trigger: "proposal_submit" });
    });

    it("an edit of another frame in the same file lists only the frame that looks different", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b", "doc/c");
      kit.save("doc", { "doc/b": picture("b, edited") });

      const found = await kit.check(proposalUuid);
      expect(kit.results(found)).toEqual({ [links["doc/a"]]: "same", [links["doc/b"]]: "changed", [links["doc/c"]]: "same" });
      // The whole file has a new saved version, so every frame has a new snapshot. Only the pictures decide.
      for (const one of found.designs) expect(one.current!.snapshotUuid).not.toBe(one.submitted!.snapshotUuid);
    });

    it("added and removed: compares the links with those of the submission", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b");
      await kit.unlink(links["doc/b"]);
      kit.fake.setPicture("doc/new", picture("new"));
      const added = await kit.link(proposalUuid, "doc/new");

      const found = await kit.check(proposalUuid);
      expect(found.needsConfirmation).toBe(true);
      expect(found.designs.map((one) => [one.linkUuid, one.result])).toEqual([[links["doc/a"], "same"], [added, "added"], [links["doc/b"], "removed"]]);
      expect(design(found, added)).toMatchObject({ checked: true, submitted: null });
      expect(await kit.bytesOf(design(found, added).current!.snapshotUuid)).toBe("picture new");
      // Its pictures went with the link, so only what the submission stored is left.
      expect(design(found, links["doc/b"])).toEqual({ linkUuid: links["doc/b"], title: "Fake frame doc/b", kind: "frame", providerName: "Fake design provider", result: "removed", checked: true, failure: null, submitted: null, current: null });
    });

    it("missing: a frame or a file that the design tool no longer has, shown with its last picture", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b", "gone/c");
      kit.save("doc", { "doc/a": null });
      kit.fake.setFile("gone", null);
      const draw = vi.spyOn(kit.fake, "snapshot");

      const found = await kit.check(proposalUuid);
      expect(kit.results(found)).toEqual({ [links["doc/a"]]: "missing", [links["doc/b"]]: "same", [links["gone/c"]]: "missing" });
      for (const id of ["doc/a", "gone/c"]) {
        const missing = design(found, links[id]);
        expect(missing).toMatchObject({ checked: true, failure: null });
        expect(missing.current).toEqual(missing.submitted);
      }
      // A design that is not found leaves no picture, so the next check asks for it again.
      expect(draw).toHaveBeenCalledTimes(2);
      await kit.check(proposalUuid);
      expect(draw).toHaveBeenCalledTimes(3);
      expect(await errorRows(proposalUuid)).toBe(0);
    });

    it("missing comes before added, and removed before both", async () => {
      const { proposalUuid } = await kit.pending("doc/a");
      kit.fake.setPicture("doc/new", picture("new"));
      const added = await kit.link(proposalUuid, "doc/new");
      expect(kit.results(await kit.check(proposalUuid))[added]).toBe("added");

      kit.save("doc", { "doc/new": null });
      const found = await kit.check(proposalUuid);
      expect(design(found, added)).toMatchObject({ result: "missing", submitted: null });
      expect(await kit.bytesOf(design(found, added).current!.snapshotUuid)).toBe("picture new");

      // Unlinked again, it was never part of the submission, so nothing is left to list.
      await kit.unlink(added);
      expect((await kit.check(proposalUuid)).designs.map((one) => one.result)).toEqual(["same"]);
    });

    it("added comes before no submitted picture: a design added and saved well after the submission is added", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      // Saved a minute after the submission, so its picture could not be the submission's: without the rule for
      // added designs it would count as one with no submitted picture.
      kit.save("later", { "later/new": picture("new") }, new Date(Date.now() + 60_000));
      const added = await kit.link(proposalUuid, "later/new");

      const found = await kit.check(proposalUuid);
      expect(kit.results(found)).toEqual({ [links["doc/a"]]: "same", [added]: "added" });
      expect(design(found, added)).toMatchObject({ checked: true, submitted: null, current: { snapshotUuid: expect.any(String) } });
    });

    it("changed comes before no submitted picture, and a changed design that is deleted is missing", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      kit.save("doc", { "doc/a": picture("edited") });
      expect(kit.results(await kit.check(proposalUuid))).toEqual({ [links["doc/a"]]: "changed" });
      kit.save("doc", { "doc/a": null });
      const found = await kit.check(proposalUuid);
      expect(design(found, links["doc/a"]).result).toBe("missing");
      // The newest picture Chorus has is the changed one: that is what an approval would approve.
      expect(await kit.bytesOf(design(found, links["doc/a"]).current!.snapshotUuid)).toBe("picture edited");
    });
  });

  describe("the picture of the submission", () => {
    /** Submits while the design tool is held, so the test can act between the submission and its picture. */
    const submitHeld = async (proposalUuid: string) => {
      const release = Promise.withResolvers<void>();
      const snapshot = kit.fake.snapshot.bind(kit.fake);
      const held = vi.spyOn(kit.fake, "snapshot").mockImplementation(async (ctx, ref) => { await release.promise; return snapshot(ctx, ref); });
      const submitting = kit.submit(proposalUuid);
      await vi.waitFor(() => expect(held).toHaveBeenCalled());
      return async () => { release.resolve(); await submitting; held.mockRestore(); };
    };

    it("a save between the submission and its picture: the picture does not count as submitted", async () => {
      const { proposalUuid, links } = await kit.draft("doc/a");
      const drawPicture = await submitHeld(proposalUuid);
      // Save times have full seconds, so a save in the second of the submission counts as made before it.
      kit.save("doc", { "doc/a": picture("edited after the submission") }, new Date(Date.now() + 2_000));
      await drawPicture();

      const found = await kit.check(proposalUuid);
      const a = design(found, links["doc/a"]);
      // The pinned picture already holds the edit. Comparing it with itself would hide the change.
      expect(a).toMatchObject({ result: "no_submitted_picture", checked: true, submitted: null });
      expect(await kit.bytesOf(a.current!.snapshotUuid)).toBe("picture edited after the submission");
      expect(found.needsConfirmation).toBe(true);

      // An outage does not turn it into `unchecked`, which would need no confirmation.
      kit.fake.setFailureMode("upstream");
      const duringOutage = await kit.check(proposalUuid);
      expect(design(duringOutage, links["doc/a"])).toMatchObject({ result: "no_submitted_picture", checked: false, failure: "upstream" });
      expect(duringOutage.needsConfirmation).toBe(true);
    });

    it("an unknown save time needs a confirmation too, and a save before the submission does not", async () => {
      const unknown = await kit.draft("doc/a");
      kit.save("doc", {}, null);
      await kit.submit(unknown.proposalUuid);
      expect(kit.results(await kit.check(unknown.proposalUuid))).toEqual({ [unknown.links["doc/a"]]: "no_submitted_picture" });

      // The submission picture failed, and the design was last saved before the submission: unchanged.
      const late = await kit.draft("late/a");
      kit.fake.setFailureMode("upstream");
      await kit.submit(late.proposalUuid);
      kit.fake.setFailureMode(null);
      const found = await kit.check(late.proposalUuid);
      expect(design(found, late.links["late/a"])).toMatchObject({ ...SAME, submitted: null });
      expect(await kit.bytesOf(design(found, late.links["late/a"]).current!.snapshotUuid)).toBe("picture late/a");
    });

    it("compares save times in full seconds, as the design tool gives them", async () => {
      const { proposalUuid, links } = await kit.draft("doc/a");
      const drawPicture = await submitHeld(proposalUuid);
      const { submittedAt } = await db.proposal.findUniqueOrThrow({ where: { uuid: proposalUuid } });
      // Saved in the second of the submission: the tool drops the milliseconds.
      kit.save("doc", {}, new Date(Math.floor(submittedAt!.getTime() / 1000) * 1000));
      await drawPicture();
      expect(design(await kit.check(proposalUuid), links["doc/a"])).toMatchObject({ ...SAME, submitted: { savedAt: expect.any(String) } });
    });

    it("a second submission after a rejection compares with its own pictures, not with those of the first", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      await kit.reject(proposalUuid);
      kit.save("doc", { "doc/a": picture("redrawn") });
      await kit.submit(proposalUuid);

      const found = await kit.check(proposalUuid);
      expect(design(found, links["doc/a"])).toMatchObject(SAME);
      expect(await kit.bytesOf(design(found, links["doc/a"]).submitted!.snapshotUuid)).toBe("picture redrawn");
      // Both submissions left a pinned picture. Only the one stored since the new submission counts.
      expect(await db.designSnapshot.count({ where: { linkUuid: links["doc/a"], trigger: "proposal_submit", pinned: true } })).toBe(2);
    });

    it("a late picture of an earlier, rejected submission is not the submitted one", async () => {
      const { proposalUuid, links } = await kit.draft("doc/a");
      const release = Promise.withResolvers<void>();
      const snapshot = kit.fake.snapshot.bind(kit.fake);
      const held = vi.spyOn(kit.fake, "snapshot").mockImplementationOnce(async (ctx, ref) => {
        const first = await snapshot(ctx, ref);
        await release.promise;
        return first;
      });
      await db.proposal.update({ where: { uuid: proposalUuid }, data: { status: "pending", submittedAt: new Date() } });
      const firstPin = pinForProposal(proposalUuid, kit.by);
      await vi.waitFor(() => expect(held).toHaveBeenCalled());
      await kit.reject(proposalUuid);
      kit.save("doc", { "doc/a": picture("redrawn") });
      await kit.submit(proposalUuid);
      release.resolve();
      expect(await firstPin).toEqual({ pinned: 0, failed: 0 });

      const found = await kit.check(proposalUuid);
      expect(design(found, links["doc/a"])).toMatchObject(SAME);
      expect(await kit.bytesOf(design(found, links["doc/a"]).submitted!.snapshotUuid)).toBe("picture redrawn");
    });

    it("reads the designs of the submission strictly: an entry without a link is left out, and a missing name or kind gets a default", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      await db.proposal.update({ where: { uuid: proposalUuid }, data: { submittedDesigns: [
        { linkUuid: links["doc/a"], title: "Fake frame doc/a", kind: "frame" }, null, { title: "no link" }, { linkUuid: 5 }, { linkUuid: "gone", title: 7, kind: 9 },
      ] } });
      expect((await kit.check(proposalUuid)).designs).toMatchObject([
        { linkUuid: links["doc/a"], result: "same" }, { linkUuid: "gone", title: null, kind: "file", providerName: null, result: "removed" },
      ]);
    });

    it("names the design tool of every design, also of a removed one, and gives the time of the submission", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b", "doc/c", "doc/d");
      const { submittedAt, submittedDesigns } = await db.proposal.findUniqueOrThrow({ where: { uuid: proposalUuid } });
      expect(submittedDesigns).toEqual(["doc/a", "doc/b", "doc/c", "doc/d"].map((frame) => (
        { linkUuid: links[frame], title: `Fake frame ${frame}`, kind: "frame", providerId: "fake" }
      )));
      for (const frame of ["doc/b", "doc/c", "doc/d"]) await kit.unlink(links[frame]);
      // "doc/c": its tool is no longer installed. "doc/d": submitted before the tool was stored.
      await db.proposal.update({ where: { uuid: proposalUuid }, data: { submittedDesigns: (submittedDesigns as { linkUuid: string; providerId?: string }[]).map((entry) => {
        if (entry.linkUuid === links["doc/c"]) return { ...entry, providerId: "retired-tool" };
        if (entry.linkUuid === links["doc/d"]) return { ...entry, providerId: undefined };
        return entry;
      }) } });

      const found = await kit.check(proposalUuid);
      expect(found.submittedAt).toBe(submittedAt!.toISOString());
      expect(found.designs.map((one) => [one.linkUuid, one.result, one.providerName])).toEqual([
        [links["doc/a"], "same", "Fake design provider"], [links["doc/b"], "removed", "Fake design provider"],
        [links["doc/c"], "removed", "retired-tool"], [links["doc/d"], "removed", null],
      ]);
    });

    it("a proposal pending since before the migration compares with its newest pinned picture, whatever its save time", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      await db.proposal.update({ where: { uuid: proposalUuid }, data: { submittedAt: null, submittedDesigns: undefined } });
      await db.$executeRaw`UPDATE "Proposal" SET "submittedDesigns" = NULL WHERE "uuid" = ${proposalUuid}`;
      await db.designSnapshot.updateMany({ where: { linkUuid: links["doc/a"] }, data: { sourceSavedAt: new Date("2031-01-01T00:00:00Z") } });
      kit.fake.setPicture("doc/later", picture("later"));
      const later = await kit.link(proposalUuid, "doc/later");

      const found = await kit.check(proposalUuid);
      // Nothing can count as added or removed: nobody stored the links of that submission.
      expect(kit.results(found)).toEqual({ [links["doc/a"]]: "same", [later]: "same" });
      expect(design(found, later)).toMatchObject({ submitted: null });
      expect(found.needsConfirmation).toBe(false);

      kit.save("doc", { "doc/a": picture("edited") });
      expect(kit.results(await kit.check(proposalUuid))).toMatchObject({ [links["doc/a"]]: "changed" });
    });
  });

  describe("when the design tool does not answer", () => {
    it.each<DesignProviderErrorCode>(["auth", "timeout", "upstream", "unsupported"])("%s: unchecked, with the newest stored picture and no error row", async (code) => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      kit.fake.setFailureMode(code);

      const found = await kit.check(proposalUuid);
      expect(found.needsConfirmation).toBe(false);
      const a = design(found, links["doc/a"]);
      expect(a).toMatchObject({ result: "unchecked", checked: false, failure: code });
      expect(a.current).toEqual(a.submitted);
      expect(await errorRows(proposalUuid)).toBe(0);
      expect((await listLinks(w.person, { proposalUuid }))[0].latestSnapshot).toMatchObject({ error: null });
    });

    it("editor_not_open: the saved version is known, its drawing fails, and the design is unchecked", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      kit.save("doc", { "doc/a": picture("edited") });
      kit.fake.setFailureMode("editor_not_open");
      expect(design(await kit.check(proposalUuid), links["doc/a"])).toMatchObject({ result: "unchecked", checked: false, failure: "editor_not_open" });
      expect(await errorRows(proposalUuid)).toBe(0);
    });

    it("not_found is the design tool's own answer: missing, not unchecked", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      kit.fake.setFailureMode("not_found");
      expect(design(await kit.check(proposalUuid), links["doc/a"])).toMatchObject({ result: "missing", checked: true, failure: null });
    });

    it("an outage does not hide a change that is already known", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b");
      kit.save("doc", { "doc/a": picture("edited") });
      expect(kit.results(await kit.check(proposalUuid))).toEqual({ [links["doc/a"]]: "changed", [links["doc/b"]]: "same" });

      kit.fake.setFailureMode("upstream");
      const found = await kit.check(proposalUuid);
      expect(found.needsConfirmation).toBe(true);
      expect(design(found, links["doc/a"])).toMatchObject({ result: "changed", checked: false, failure: "upstream" });
      expect(await kit.bytesOf(design(found, links["doc/a"]).current!.snapshotUuid)).toBe("picture edited");
      expect(design(found, links["doc/b"])).toMatchObject({ result: "unchecked", checked: false, failure: "upstream" });
    });

    it("a change that a refresh by hand stored is known too, and an added design stays added", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      kit.save("doc", { "doc/a": picture("edited") });
      expect(await refreshLink(w.person, links["doc/a"])).toMatchObject({ ok: true });
      const added = await kit.link(proposalUuid, "doc/new");
      kit.fake.setFailureMode("timeout");

      const found = await kit.check(proposalUuid);
      expect(design(found, links["doc/a"])).toMatchObject({ result: "changed", checked: false, failure: "timeout" });
      expect(design(found, added)).toEqual({ linkUuid: added, title: "Fake frame doc/new", kind: "frame", providerName: "Fake design provider", result: "added", checked: false, failure: "timeout", submitted: null, current: null });
    });

    it("an unknown provider counts as a failure, not as missing", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      await db.designLink.update({ where: { uuid: links["doc/a"] }, data: { providerId: "retired-tool" } });
      expect(design(await kit.check(proposalUuid), links["doc/a"])).toMatchObject({ result: "unchecked", checked: false, failure: "unsupported" });
    });

    it("a late drawing of an older version, stored last, does not win against the newer version", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      const newer = new Date();
      kit.save("doc", { "doc/a": picture("newer version") }, newer);
      expect(await refreshLink(w.person, links["doc/a"])).toMatchObject({ ok: true });
      await db.designSnapshot.create({ data: {
        linkUuid: links["doc/a"], trigger: "manual", pinned: false, createdByUuid: w.person.actorUuid, createdAt: new Date(Date.now() + 60_000),
        imageMime: "image/png", image: picture("older version, drawn late"), sourceRevision: "saved-before", sourceSavedAt: new Date(newer.getTime() - 60_000),
      } });
      kit.fake.setFailureMode("upstream");

      const a = design(await kit.check(proposalUuid), links["doc/a"]);
      expect(a).toMatchObject({ result: "changed", checked: false, failure: "upstream" });
      expect(await kit.bytesOf(a.current!.snapshotUuid)).toBe("picture newer version");
    });

    it("a copy that another approval made is never the current picture", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      await db.designSnapshot.create({ data: {
        linkUuid: links["doc/a"], trigger: "proposal_approve", pinned: false, createdByUuid: w.person.actorUuid,
        imageMime: "image/png", image: picture("copy of an approval that failed"), sourceRevision: "saved-9", sourceSavedAt: new Date("2031-01-01T00:00:00Z"),
      } });
      kit.fake.setFailureMode("upstream");
      const a = design(await kit.check(proposalUuid), links["doc/a"]);
      expect(a.result).toBe("unchecked");
      expect(await kit.bytesOf(a.current!.snapshotUuid)).toBe("picture doc/a");
    });
  });

  describe("drawing", () => {
    it("a provider that cannot tell its saved version is drawn at every check", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      const provider = customProvider({ currentRevision: undefined, snapshot: vi.fn(async () => ({ image: { mime: "image/png" as const, bytes: picture("doc/a") } })) });

      expect(design(await kit.check(proposalUuid), links["doc/a"])).toMatchObject(SAME);
      expect(design(await kit.check(proposalUuid), links["doc/a"])).toMatchObject(SAME);
      expect(provider.snapshot).toHaveBeenCalledTimes(2);
      expect(await kit.stored(proposalUuid, "approval_check")).toBe(2);

      // Two checks at the same time share no drawing either: one that is already running can be older than a save.
      await Promise.all([kit.check(proposalUuid), kit.check(proposalUuid)]);
      expect(provider.snapshot).toHaveBeenCalledTimes(4);
    });

    it("snapshots without a picture compare as equal, and one that gains a picture as changed", async () => {
      const { proposalUuid } = await kit.draft();
      const source = { revision: "r1", savedAt: new Date("2026-01-01T00:00:00Z") };
      customProvider({ currentRevision: undefined, snapshot: async () => ({ code: { lang: "html", text: "A" }, source }) });
      const linkUuid = await kit.link(proposalUuid, "doc/a");
      await kit.submit(proposalUuid);
      const first = await kit.check(proposalUuid);
      expect(design(first, linkUuid)).toMatchObject({ ...SAME, submitted: { imageUrl: null }, current: { imageUrl: null } });

      customProvider({ currentRevision: undefined, snapshot: async () => ({ image: { mime: "image/png" as const, bytes: picture("now drawn") }, source }) });
      expect(design(await kit.check(proposalUuid), linkUuid)).toMatchObject({ result: "changed", current: { imageUrl: expect.stringContaining("/image") } });
    });

    it("a drawing that ends after the wait is not checked, and the next check finds its picture", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      kit.save("doc", { "doc/a": picture("edited") });
      const release = Promise.withResolvers<void>();
      const snapshot = kit.fake.snapshot.bind(kit.fake);
      const draw = vi.spyOn(kit.fake, "snapshot").mockImplementation(async (ctx, ref) => { await release.promise; return snapshot(ctx, ref); });
      designCheckLimits.waitMs = 100;

      expect(design(await kit.check(proposalUuid), links["doc/a"])).toMatchObject({ result: "unchecked", checked: false, failure: "timeout" });
      expect(await kit.stored(proposalUuid, "approval_check")).toBe(0);

      release.resolve();
      await vi.waitFor(async () => expect(await kit.stored(proposalUuid, "approval_check")).toBe(1));
      expect(design(await kit.check(proposalUuid), links["doc/a"])).toMatchObject({ result: "changed", checked: true });
      expect(draw).toHaveBeenCalledTimes(1);
    });

    it("two checks at the same time share the drawing, and each asks for the saved version itself", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      kit.save("doc", { "doc/a": picture("edited") });
      const release = Promise.withResolvers<void>();
      const snapshot = kit.fake.snapshot.bind(kit.fake);
      const draw = vi.spyOn(kit.fake, "snapshot").mockImplementation(async (ctx, ref) => { await release.promise; return snapshot(ctx, ref); });
      const ask = vi.spyOn(kit.fake, "currentRevision");

      const first = kit.check(proposalUuid);
      await vi.waitFor(() => expect(draw).toHaveBeenCalledTimes(1));
      const second = kit.check(proposalUuid);
      await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
      release.resolve();
      const [one, other] = await Promise.all([first, second]);

      expect(draw).toHaveBeenCalledTimes(1);
      expect(design(one, links["doc/a"])).toMatchObject({ result: "changed" });
      expect(design(other, links["doc/a"]).current).toEqual(design(one, links["doc/a"]).current);
      expect(await kit.stored(proposalUuid, "approval_check")).toBe(1);
    });

    it("an answer that is no saved version counts as a failure of the design tool", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      customProvider({ currentRevision: async () => 42 as never });
      expect(design(await kit.check(proposalUuid), links["doc/a"])).toMatchObject({ result: "unchecked", checked: false, failure: "upstream" });
    });

    it("a design that is unlinked while it is drawn is not taken as missing", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b");
      kit.save("doc");
      const snapshot = kit.fake.snapshot.bind(kit.fake);
      vi.spyOn(kit.fake, "snapshot").mockImplementation(async (ctx, ref) => {
        if (ref.externalId === "doc/b") await kit.unlink(links["doc/b"]);
        return snapshot(ctx, ref);
      });
      const found = await kit.check(proposalUuid);
      expect(design(found, links["doc/a"])).toMatchObject(SAME);
      // The design tool still has it. Only Chorus's link is gone, which the approval finds when it compares the links.
      expect(design(found, links["doc/b"])).toMatchObject({ result: "unchecked", checked: false, failure: "upstream", current: null });
    });

    it("a picture that cannot be read leaves its design unchecked, and the others of the file are still compared", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b");
      const drawn = kit.fake.snapshot.bind(kit.fake);
      customProvider({
        currentRevision: async () => "saved-again",
        snapshotBatch: {
          groupKey: () => "doc",
          capture: async (ctx, refs) => ({
            read: async (index) => {
              if (refs[index].externalId === "doc/b") throw new Error("broken file");
              return { ok: true, artifacts: await drawn(ctx, refs[index]) };
            },
            dispose: async () => { throw new Error("cannot clean up"); },
          }),
        },
      });
      const found = await kit.check(proposalUuid);
      expect(design(found, links["doc/a"])).toMatchObject(SAME);
      expect(design(found, links["doc/b"])).toMatchObject({ result: "unchecked", checked: false, failure: "upstream" });
      expect(await errorRows(proposalUuid)).toBe(0);
    });

    it("asks once per file and link creator, and draws each creator's links with that creator's token only", async () => {
      const second = { ...w.person, actorUuid: (await db.user.create({ data: { companyUuid: w.companyUuid, oidcSub: `second-${w.companyUuid}`, name: "second", designer: true } })).uuid };
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: second.actorUuid, role: "admin" } });
      vi.stubEnv("DESIGN_CREDENTIALS_KEY", Buffer.alloc(32, 7).toString("base64"));
      await setOwnCredential({ ...w.person, workspaceAdmin: true } as AuthContext, "fake", { token: "token-of-the-first", scope: "read" });
      await setOwnCredential({ ...second, workspaceAdmin: true } as AuthContext, "fake", { token: "token-of-the-second", scope: "read" });
      const asked: (string | undefined)[] = [];
      const drawn: [string | undefined, string[]][] = [];
      const fake = createFakeProvider();
      customProvider({
        currentRevision: async (ctx, ref) => { asked.push(ctx.credential); return fake.currentRevision!(ctx, ref); },
        snapshotBatch: {
          groupKey: (ref) => ref.externalId.split("/")[0],
          capture: async (ctx, refs) => {
            drawn.push([ctx.credential, refs.map((ref) => ref.externalId)]);
            const artifacts = await Promise.all(refs.map((ref) => fake.snapshot(ctx, ref)));
            return { read: async (index) => ({ ok: true, artifacts: artifacts[index] }), dispose: async () => {} };
          },
        },
      });
      const { proposalUuid } = await kit.draft();
      const mine = [await kit.link(proposalUuid, "doc/a"), await kit.link(proposalUuid, "doc/b")];
      const theirs = [await kit.link(proposalUuid, "doc/c", second), await kit.link(proposalUuid, "doc/d", second)];
      await kit.submit(proposalUuid);
      fake.setFile("doc", { revision: "saved-again", savedAt: new Date() });
      asked.length = drawn.length = 0;

      const found = await kit.check(proposalUuid);
      expect(found.designs.map((one) => one.result)).toEqual(["same", "same", "same", "same"]);
      expect(asked.sort()).toEqual(["token-of-the-first", "token-of-the-second"]);
      expect(drawn.sort()).toEqual([["token-of-the-first", ["doc/a", "doc/b"]], ["token-of-the-second", ["doc/c", "doc/d"]]]);
      for (const [creator, links] of [[w.person.actorUuid, mine], [second.actorUuid, theirs]] as const) {
        expect(await db.designSnapshot.count({ where: { linkUuid: { in: [...links] }, trigger: "approval_check", createdByUuid: w.person.actorUuid } })).toBe(2);
        expect(await db.designLink.count({ where: { uuid: { in: [...links] }, createdByUuid: creator } })).toBe(2);
      }
    });
  });

  describe("what is not checked", () => {
    it("a proposal without designs asks no design tool", async () => {
      const proposalUuid = await w.newProposal([], { status: "pending" });
      const ask = vi.spyOn(kit.fake, "currentRevision");
      expect(await kit.check(proposalUuid)).toEqual({ needsConfirmation: false, submittedAt: null, designs: [] });
      expect(ask).not.toHaveBeenCalled();
    });

    it("a link of a provider without pictures is listed only when it was added or removed", async () => {
      registerDesignProvider({ ...createFakeProvider(), id: "preview", capabilities: { embed: true, liveSession: false, create: false, snapshot: [] } });
      const preview = (title: string) => db.designLink.create({ data: {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, providerId: "preview", externalId: title, kind: "file", title, createdByUuid: w.person.actorUuid,
      } });
      const { proposalUuid } = await kit.draft();
      const kept = await preview("Kept");
      const dropped = await preview("Dropped");
      await db.designLink.updateMany({ where: { uuid: { in: [kept.uuid, dropped.uuid] } }, data: { proposalUuid } });
      await kit.submit(proposalUuid, 0);
      const ask = vi.spyOn(kit.fake, "currentRevision");
      expect(await kit.check(proposalUuid)).toEqual({ needsConfirmation: false, submittedAt: expect.any(String), designs: [] });

      await db.designLink.delete({ where: { uuid: dropped.uuid } });
      const added = await preview("Added");
      await db.designLink.update({ where: { uuid: added.uuid }, data: { proposalUuid } });
      const found = await kit.check(proposalUuid);
      expect(found.needsConfirmation).toBe(true);
      expect(found.designs).toEqual([
        { linkUuid: added.uuid, title: "Added", kind: "file", providerName: "Fake design provider", result: "added", checked: true, failure: null, submitted: null, current: null },
        { linkUuid: dropped.uuid, title: "Dropped", kind: "file", providerName: "Fake design provider", result: "removed", checked: true, failure: null, submitted: null, current: null },
      ]);
      expect(ask).not.toHaveBeenCalled();
    });
  });

  describe("who may run the check", () => {
    const as = <T extends AuthContext>(auth: T) => { state.auth = { ...auth }; };
    const call = (proposalUuid: string) => callRoute(checkRoute, { uuid: proposalUuid });

    it("a person who can approve, and an agent with proposal:admin and design:read", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      as(w.person);
      const reply = await call(proposalUuid);
      expect(reply).toMatchObject({ status: 200, body: { success: true, data: { needsConfirmation: false, designs: [{ linkUuid: links["doc/a"], result: "same" }] } } });
      as(await adminAgent(w));
      expect((await call(proposalUuid)).status).toBe(200);
    });

    it("refuses without the right to approve, without design:read, without access, and for a proposal that is not pending", async () => {
      const { proposalUuid } = await kit.pending("doc/a");
      const ask = vi.spyOn(kit.fake, "currentRevision");
      const admin = await adminAgent(w);
      as({ ...admin, permissions: admin.permissions.filter((permission) => permission !== "proposal:admin") });
      expect(await call(proposalUuid)).toMatchObject({ status: 403, body: { error: { message: "Missing permission: proposal:admin" } } });
      as({ ...admin, permissions: admin.permissions.filter((permission) => !permission.startsWith("design:")) });
      expect(await call(proposalUuid)).toMatchObject({ status: 403, body: { error: { message: "Missing permission: design:read" } } });
      as(w.outsider);
      expect((await call(proposalUuid)).status).toBe(404);
      state.auth = null;
      expect((await call(proposalUuid)).status).toBe(401);

      as(w.person);
      const draft = await kit.draft("doc/b");
      expect(await call(draft.proposalUuid)).toMatchObject({ status: 400 });
      expect(ask).not.toHaveBeenCalled();
    });
  });
});
