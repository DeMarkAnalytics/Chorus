import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";
import type { AgentAuthContext, AuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  return { getTranslations: async (namespace: string) => createTranslator({
    locale: "en", messages: (await import("../../../../messages/en.json")).default, namespace: namespace as never,
  }) };
});
vi.mock("@/lib/auth", async (original) => ({ ...await original<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth }));

import { approveProposalFromPending } from "@/app/(dashboard)/pending/actions";
import { approveProposalAction } from "@/app/(dashboard)/projects/[uuid]/proposals/[proposalUuid]/actions";
import { POST as approveRoute } from "@/app/api/proposals/[uuid]/approve/route";
import { POST as checkRoute } from "@/app/api/proposals/[uuid]/design-check/route";
import { registerAdminTools } from "@/mcp/tools/admin";
import { approveProposal, revokeProposal } from "@/services/proposal.service";
import messages from "../../../../messages/en.json";
import { moveIdea } from "../../idea.service";
import type { CheckedDesign, DesignCheck, ShownDesigns } from "../design-check.service";
import { setOwnCredential } from "../credential.service";
import { listLinks } from "../link.service";
import { adminAgent, callRoute, createWorld, mcpTools, pauseAtQuery, startDatabase, type World } from "./design-database-kit";
import { designCheckKit, picture } from "./design-check-kit";
import { customProvider, resetWorld } from "./design-test-kit";

const REFUSED = messages.proposalValidation.DESIGN_CHANGED;
type Settled<T> = { value?: T; error?: unknown };
const settle = <T>(call: Promise<T>): Promise<Settled<T>> => call.then((value) => ({ value }), (error: unknown) => ({ error }));

describe("approving a proposal with linked designs, on a real database", () => {
  let db: PrismaClient;
  let stop: (() => Promise<void>) | undefined;
  let w: World;
  let kit: ReturnType<typeof designCheckKit>;
  let agent: AgentAuthContext;
  // Set by `duringCheck`: the next question for a saved version waits until the test lets it go on.
  let hold: { asked: () => void; release: Promise<void> } | null = null;

  beforeAll(async () => {
    ({ db, stop } = await startDatabase());
    state.db = db;
  }, 60_000);
  afterAll(() => stop?.());
  beforeEach(async () => {
    resetWorld();
    w = await createWorld(db);
    kit = designCheckKit(db, w);
    agent = await adminAgent(w);
    as(w.person);
    hold = null;
    const answer = kit.fake.currentRevision!.bind(kit.fake);
    vi.spyOn(kit.fake, "currentRevision").mockImplementation(async (ctx, ref) => {
      const held = hold;
      hold = null;
      if (held) {
        held.asked();
        await held.release;
      }
      return answer(ctx, ref);
    });
  });
  afterEach(() => { state.db = db; });

  // A fresh object per call, like a request: project access is cached per auth object.
  const as = <T extends AuthContext>(auth: T): T => (state.auth = { ...auth }) as T;
  const viaRest = (proposalUuid: string, designs?: unknown) => callRoute(approveRoute, { uuid: proposalUuid }, designs === undefined ? {} : { designs });
  const viaPage = (proposalUuid: string, designs?: ShownDesigns) => approveProposalAction(proposalUuid, undefined, designs);
  const version = async (uuid: string) => (await db.proposal.findUniqueOrThrow({ where: { uuid } })).updatedAt.toISOString();
  const viaPending = async (proposalUuid: string, designs?: ShownDesigns) => approveProposalFromPending(proposalUuid, await version(proposalUuid), undefined, designs);
  const viaMcp = async (by: AgentAuthContext, proposalUuid: string, confirmedDesigns?: ShownDesigns["seen"]) => {
    const { isError, text } = await mcpTools((server) => registerAdminTools(server, by)).call("chorus_admin_approve_proposal", {
      proposalUuid, ...(confirmedDesigns && { confirmedDesigns }),
    });
    return { isError, body: JSON.parse(text) };
  };
  /** The service call of a person, as the route and the page make it. */
  const approve = (proposalUuid: string, designs?: ShownDesigns, auth: AuthContext = w.person) =>
    approveProposal(proposalUuid, w.companyUuid, auth.actorUuid, null, auth.type, { ...auth }, designs);
  /** The check of the approve window, over REST. */
  const windowCheck = async (proposalUuid: string): Promise<DesignCheck> => (await callRoute(checkRoute, { uuid: proposalUuid })).body.data;
  const design = (found: { designs: CheckedDesign[] }, linkUuid: string) => found.designs.find((one) => one.linkUuid === linkUuid)!;
  const copies = (proposalUuid: string) => kit.stored(proposalUuid, "proposal_approve");
  const approvedActivity = async (proposalUuid: string) =>
    (await db.activity.findMany({ where: { targetUuid: proposalUuid, action: "approved" }, select: { actorType: true, value: true } }));
  const failureActivities = (proposalUuid: string) => db.activity.findMany({ where: { targetUuid: proposalUuid, action: "design_snapshot_failed" }, select: { value: true } });

  /** Holds the design tool's first answer to the approval's own check, so the test can act while the approval waits. */
  const duringCheck = async <T>(approving: () => Promise<T>, act: () => Promise<unknown>) => {
    const [asked, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    hold = { asked: asked.resolve, release: release.promise };
    const settled = settle(approving());
    try {
      await Promise.race([asked.promise, settled.then((result) => { throw new Error("The approval asked no design tool", { cause: result.error }); })]);
      await act();
    } finally {
      release.resolve();
    }
    return settled;
  };
  /** Stops the approval after it copied the pictures and before its transaction, so the test can act in between. */
  const afterCopies = async <T>(approving: () => Promise<T>, act: () => Promise<unknown>) => {
    const { client, reached, resume } = pauseAtQuery(db, { after: ({ sql }) => sql.includes('INSERT INTO "DesignSnapshot"') });
    state.db = client;
    const settled = settle(approving());
    try {
      await Promise.race([reached, settled.then((result) => { throw new Error("The approval made no copies", { cause: result.error }); })]);
      state.db = db;
      await act();
    } finally {
      state.db = db;
      resume();
    }
    return settled;
  };

  describe("a proposal whose designs look as they did at the submission", () => {
    it("is approved without `designs`, and the approved pictures are copies of the pictures that were checked", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b");
      const draw = vi.spyOn(kit.fake, "snapshot");

      const { status, body } = await viaRest(proposalUuid);
      expect(status).toBe(200);
      expect(body.data).not.toHaveProperty("designCheck");
      expect(await kit.status(proposalUuid)).toBe("approved");
      expect(await kit.approved(proposalUuid)).toEqual({
        [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture doc/a" },
        [links["doc/b"]]: { trigger: "proposal_approve", picture: "picture doc/b" },
      });
      // Nothing is drawn after an approval any more, and nothing failed.
      expect(draw).not.toHaveBeenCalled();
      expect(await approvedActivity(proposalUuid)).toEqual([{ actorType: "user", value: null }]);
      expect(await failureActivities(proposalUuid)).toEqual([]);
      const copy = await db.designSnapshot.findFirstOrThrow({ where: { linkUuid: links["doc/a"], trigger: "proposal_approve" } });
      expect(copy).toMatchObject({ pinned: true, error: null, sourceRevision: "fake-v1", createdByUuid: w.person.actorUuid, imageMime: "image/png" });
      expect(copy.sourceSavedAt).toEqual(new Date("2026-01-01T00:00:00.000Z"));
    });

    it.each(["the proposal page", "the Pending page", "an agent over MCP"])("is approved from %s", async (way) => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      if (way === "the proposal page") expect(await viaPage(proposalUuid)).toEqual({ success: true });
      else if (way === "the Pending page") expect(await viaPending(proposalUuid)).toEqual({ success: true });
      else expect(await viaMcp(agent, proposalUuid)).toMatchObject({ isError: false, body: { status: "approved" } });
      expect(await kit.approved(proposalUuid)).toEqual({ [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture doc/a" } });
    });

    it("a save without a visible change needs no confirmation, and the new picture is the approved one", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b");
      kit.save("doc");
      expect((await viaRest(proposalUuid)).status).toBe(200);
      const approved = await db.designSnapshot.findFirstOrThrow({ where: { linkUuid: links["doc/a"], trigger: "proposal_approve" } });
      expect(approved).toMatchObject({ pinned: true, sourceRevision: "saved-2" });
      expect(await kit.stored(proposalUuid, "approval_check")).toBe(2);
    });

    it("the picture that was checked is approved, also when the design changes right after", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      const result = await afterCopies(() => approve(proposalUuid), async () => kit.save("doc", { "doc/a": picture("edited after the click") }));
      expect(result.error).toBeUndefined();
      expect(await kit.approved(proposalUuid)).toEqual({ [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture doc/a" } });
    });

    it("a submission picture stored during the approval does not take the place of the approved one", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      // A late picture of the submission, pinned, with a time from a clock that runs ahead of the database's.
      const late = () => db.designSnapshot.create({ data: {
        linkUuid: links["doc/a"], trigger: "proposal_submit", pinned: true, createdByUuid: w.person.actorUuid,
        imageMime: "image/png", image: picture("late"), createdAt: new Date(Date.now() + 60_000),
      } });
      const result = await afterCopies(() => approve(proposalUuid), late);
      expect(result.error).toBeUndefined();
      expect(await kit.approved(proposalUuid)).toEqual({ [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture doc/a" } });
      const [link] = await listLinks(w.person, { proposalUuid });
      expect(link.latestSnapshot).toMatchObject({ uuid: link.pinnedSnapshot!.uuid });
    });

    it("two links to one file by different creators never share a picture", async () => {
      const second = { ...w.person, actorUuid: (await db.user.create({ data: { companyUuid: w.companyUuid, oidcSub: `second-${w.companyUuid}`, name: "second", designer: true } })).uuid };
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: second.actorUuid, role: "admin" } });
      await setOwnCredential({ ...w.person, workspaceAdmin: true } as AuthContext, "fake", { token: "first", scope: "read" });
      await setOwnCredential({ ...second, workspaceAdmin: true } as AuthContext, "fake", { token: "second", scope: "read" });
      const source = { revision: "r1", savedAt: new Date("2026-01-01T00:00:00Z") };
      customProvider({
        currentRevision: async () => source.revision,
        // What each creator's token may see of the frame.
        snapshot: async (ctx, ref) => ({ image: { mime: "image/png" as const, bytes: picture(`${ref.externalId} for ${ctx.credential}`) }, source: { ...source } }),
      });
      const { proposalUuid } = await kit.draft();
      const mine = await kit.link(proposalUuid, "doc/a");
      const theirs = await kit.link(proposalUuid, "doc/b", second);
      await kit.submit(proposalUuid);
      source.revision = "r2";

      expect((await viaRest(proposalUuid)).status).toBe(200);
      expect(await kit.approved(proposalUuid)).toEqual({
        [mine]: { trigger: "proposal_approve", picture: "picture doc/a for first" },
        [theirs]: { trigger: "proposal_approve", picture: "picture doc/b for second" },
      });
      expect(await db.designSnapshot.findMany({ where: { trigger: "approval_check", link: { proposalUuid } }, select: { sourceRevision: true } }))
        .toEqual([{ sourceRevision: "r2" }, { sourceRevision: "r2" }]);
    });

    it("a proposal without designs is approved as before, and asks no design tool", async () => {
      const { proposalUuid } = await kit.pending();
      const ask = vi.spyOn(kit.fake, "currentRevision").mockClear();
      const { status, body } = await viaRest(proposalUuid);
      expect(status).toBe(200);
      expect(body.data).toMatchObject({ status: "approved" });
      expect(body.data).not.toHaveProperty("designCheck");
      expect(ask).not.toHaveBeenCalled();
      expect(await db.designSnapshot.count()).toBe(await db.designSnapshot.count({ where: { link: { proposalUuid: { not: proposalUuid } } } }));
    });

    it("can be revoked, submitted and approved again, with new approved pictures", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      await approve(proposalUuid);
      await revokeProposal(proposalUuid, w.companyUuid, w.person.actorUuid, "once more", w.person);
      expect(await kit.approved(proposalUuid)).toEqual({ [links["doc/a"]]: null });

      kit.save("doc", { "doc/a": picture("second round") });
      await kit.submit(proposalUuid);
      expect(kit.results(await kit.check(proposalUuid))).toEqual({ [links["doc/a"]]: "same" });
      await approve(proposalUuid);
      expect(await kit.approved(proposalUuid)).toEqual({ [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture second round" } });
      // The copy of the first approval is still stored, unpinned.
      expect(await db.designSnapshot.count({ where: { linkUuid: links["doc/a"], trigger: "proposal_approve", pinned: false } })).toBe(1);
    });
  });

  describe("a design that needs a confirmation", () => {
    const changedPlan = async () => {
      const plan = await kit.pending("doc/a", "doc/b");
      kit.save("doc", { "doc/a": picture("a, edited") });
      return plan;
    };
    const REFUSAL = (links: Record<string, string>) => ({
      needsConfirmation: true,
      designs: [
        { linkUuid: links["doc/a"], result: "changed", checked: true, submitted: { snapshotUuid: expect.any(String) }, current: { snapshotUuid: expect.any(String) } },
        { linkUuid: links["doc/b"], result: "same", checked: true },
      ],
    });

    it("is refused with DESIGN_CHANGED over REST, and the proposal stays pending", async () => {
      const { proposalUuid, links } = await changedPlan();
      const { status, body } = await viaRest(proposalUuid);
      expect(status).toBe(409);
      expect(body).toMatchObject({ success: false, error: { code: "DESIGN_CHANGED", details: REFUSAL(links) } });
      // Without named pictures nothing can differ from what was shown.
      expect(body.error.details.designs[0]).not.toHaveProperty("changedSinceShown");
      expect(await kit.status(proposalUuid)).toBe("pending");
      expect(await copies(proposalUuid)).toBe(0);
      expect(await approvedActivity(proposalUuid)).toEqual([]);
    });

    it("is refused over MCP, from the proposal page and from the Pending page", async () => {
      const { proposalUuid, links } = await changedPlan();
      expect(await viaMcp(agent, proposalUuid)).toMatchObject({ isError: true, body: { error: { code: "DESIGN_CHANGED", message: expect.stringContaining("confirm"), details: REFUSAL(links) } } });
      expect(await viaPage(proposalUuid)).toMatchObject({ success: false, error: REFUSED, designChanged: true, designCheck: REFUSAL(links) });
      expect(await viaPending(proposalUuid)).toMatchObject({ success: false, error: REFUSED, designCheck: REFUSAL(links) });
      expect(await kit.status(proposalUuid)).toBe("pending");
      expect(await copies(proposalUuid)).toBe(0);
    });

    it("is approved once the pictures that were shown are named and confirmed, over each way", async () => {
      for (const way of [viaRest, viaPage, viaPending] as const) {
        const { proposalUuid, links } = await changedPlan();
        const shown = kit.shown(await windowCheck(proposalUuid));
        const result = await way(proposalUuid, shown);
        expect(result).toMatchObject(way === viaRest ? { status: 200 } : { success: true });
        expect(await kit.approved(proposalUuid)).toEqual({
          [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture a, edited" },
          [links["doc/b"]]: { trigger: "proposal_approve", picture: "picture doc/b" },
        });
        expect(await approvedActivity(proposalUuid)).toEqual([{ actorType: "user", value: { designCheck: { changed: 1 } } }]);
        kit.save("doc", { "doc/a": picture("doc/a"), "doc/b": picture("doc/b") });
      }
    });

    it("is refused when the pictures are named without a confirmation", async () => {
      const { proposalUuid, links } = await changedPlan();
      const { status, body } = await viaRest(proposalUuid, kit.shown(await windowCheck(proposalUuid), false));
      expect(status).toBe(409);
      // Nothing differs from what was shown: the confirmation is what is missing.
      expect(body.error.details.designs.map((one: CheckedDesign) => [one.linkUuid, one.changedSinceShown])).toEqual([[links["doc/a"], false], [links["doc/b"], false]]);
      expect(await kit.status(proposalUuid)).toBe("pending");
    });

    it("an edit after the window was shown marks only the design that differs from what was shown", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b", "doc/c");
      kit.save("doc", { "doc/a": picture("a, edited") });
      const shown = kit.shown(await windowCheck(proposalUuid));
      // The same file is saved again: every frame gets a new snapshot, and only one looks different.
      kit.save("doc", { "doc/b": picture("b, edited while the window was open") });

      const { status, body } = await viaRest(proposalUuid, shown);
      expect(status).toBe(409);
      expect(body.error.details.designs.map((one: CheckedDesign) => [one.linkUuid, one.result, one.changedSinceShown])).toEqual([
        [links["doc/a"], "changed", false], [links["doc/b"], "changed", true], [links["doc/c"], "same", false],
      ]);
      expect(await copies(proposalUuid)).toBe(0);

      // The window shows the new check, and that one can be confirmed.
      expect((await viaRest(proposalUuid, kit.shown(body.error.details))).status).toBe(200);
      expect((await kit.approved(proposalUuid))[links["doc/b"]]).toEqual({ trigger: "proposal_approve", picture: "picture b, edited while the window was open" });
    });

    it("a confirmation covers only what was shown: a design deleted in the file meanwhile is refused", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b");
      kit.save("doc", { "doc/a": picture("a, edited") });
      kit.fake.setPicture("doc/new", picture("new"));
      const added = await kit.link(proposalUuid, "doc/new");
      const shown = kit.shown(await windowCheck(proposalUuid));
      expect(shown.seen.map((one) => one.result)).toEqual(["changed", "same", "added"]);

      // Deleted in the design tool while the window is open: an unchanged design and the added one.
      kit.save("doc", { "doc/b": null, "doc/new": null });
      const { status, body } = await viaRest(proposalUuid, shown);
      expect(status).toBe(409);
      expect(body.error.details.designs.map((one: CheckedDesign) => [one.linkUuid, one.result, one.changedSinceShown])).toEqual([
        [links["doc/a"], "changed", false], [links["doc/b"], "missing", true], [added, "missing", true],
      ]);
      expect(await kit.status(proposalUuid)).toBe("pending");
    });

    it("every result that needs one is refused without it and approved with it, and the counts are recorded", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b", "doc/c", "doc/d");
      kit.save("doc", { "doc/a": picture("a, edited"), "doc/b": null });
      await kit.unlink(links["doc/c"]);
      kit.fake.setPicture("doc/new", picture("new"));
      const added = await kit.link(proposalUuid, "doc/new");

      const refused = await viaRest(proposalUuid);
      expect(refused.status).toBe(409);
      const found: DesignCheck = refused.body.error.details;
      expect(kit.results(found)).toEqual({ [links["doc/a"]]: "changed", [links["doc/b"]]: "missing", [links["doc/d"]]: "same", [added]: "added", [links["doc/c"]]: "removed" });

      const { status, body } = await viaRest(proposalUuid, kit.shown(found));
      expect(status).toBe(200);
      const counts = { changed: 1, missing: 1, added: 1, removed: 1 };
      expect(body.data.designCheck).toEqual(counts);
      expect(await approvedActivity(proposalUuid)).toEqual([{ actorType: "user", value: { designCheck: counts } }]);
      expect(await kit.approved(proposalUuid)).toEqual({
        [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture a, edited" },
        // What Chorus last had of the missing design.
        [links["doc/b"]]: { trigger: "proposal_approve", picture: "picture doc/b" },
        [links["doc/d"]]: { trigger: "proposal_approve", picture: "picture doc/d" },
        [added]: { trigger: "proposal_approve", picture: "picture new" },
      });
    });

    it("a picture that was not the submission's own needs a confirmation, and gets one", async () => {
      const { proposalUuid, links } = await kit.draft("doc/a");
      kit.save("doc", {}, null);
      await kit.submit(proposalUuid);
      expect((await viaRest(proposalUuid)).body).toMatchObject({ error: { code: "DESIGN_CHANGED", details: { designs: [{ result: "no_submitted_picture" }] } } });
      const { status, body } = await viaRest(proposalUuid, kit.shown(await windowCheck(proposalUuid)));
      expect(status).toBe(200);
      expect(body.data.designCheck).toEqual({ no_submitted_picture: 1 });
      expect(await kit.approved(proposalUuid)).toEqual({ [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture doc/a" } });
    });
  });

  describe("the pictures that a caller names", () => {
    const refusedFor = async (proposalUuid: string, seen: ShownDesigns["seen"]) => {
      const { status, body } = await viaRest(proposalUuid, { seen, confirmed: true });
      expect(status).toBe(409);
      expect(body.error.code).toBe("DESIGN_CHANGED");
      expect(await kit.status(proposalUuid)).toBe("pending");
      expect(await copies(proposalUuid)).toBe(0);
      return (body.error.details as DesignCheck).designs.map((one) => one.changedSinceShown);
    };

    it("must belong to the design: another link's, another company's, a failed or an unknown snapshot is refused", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b");
      kit.save("doc", { "doc/a": picture("a, edited") });
      const found = await windowCheck(proposalUuid);
      const [a, b] = kit.shown(found).seen;

      // The picture of the other link, which is a real snapshot that this caller can read.
      expect(await refusedFor(proposalUuid, [{ ...a, snapshotUuid: b.snapshotUuid }, b])).toEqual([true, false]);
      expect(await refusedFor(proposalUuid, [{ ...a, snapshotUuid: randomUUID() }, b])).toEqual([true, false]);
      // The picture of the submission: a snapshot of this link, which no longer looks like the design.
      expect(await refusedFor(proposalUuid, [{ ...a, snapshotUuid: design(found, links["doc/a"]).submitted!.snapshotUuid }, b])).toEqual([true, false]);
      expect(await refusedFor(proposalUuid, [{ ...a, snapshotUuid: null }, b])).toEqual([true, false]);

      // A failed snapshot of this very link has no picture, as the current one of a design without picture would.
      const failed = await db.designSnapshot.create({ data: { linkUuid: links["doc/a"], trigger: "manual", error: "upstream: down", createdByUuid: w.person.actorUuid } });
      expect(await refusedFor(proposalUuid, [{ ...a, snapshotUuid: failed.uuid }, b])).toEqual([true, false]);

      // The same bytes in another company.
      const other = await createWorld(db);
      const theirs = designCheckKit(db, other);
      theirs.fake.setPicture("doc/a", picture("a, edited"));
      const foreign = await theirs.pending("doc/a");
      const { uuid } = await db.designSnapshot.findFirstOrThrow({ where: { linkUuid: foreign.links["doc/a"] } });
      expect(await refusedFor(proposalUuid, [{ ...a, snapshotUuid: uuid }, b])).toEqual([true, false]);

      // A link that is neither on the proposal nor removed from it.
      expect(await refusedFor(proposalUuid, [a, b, { linkUuid: foreign.links["doc/a"], snapshotUuid: uuid, result: "same" }])).toEqual([false, false]);
      // A result other than the one that was found: the caller confirms something else than the window showed.
      expect(await refusedFor(proposalUuid, [{ ...a, result: "added" }, b])).toEqual([true, false]);

      expect((await viaRest(proposalUuid, { seen: [a, b], confirmed: true })).status).toBe(200);
    });

    it("may be an older snapshot with the same picture, and the approved one is the server's current picture", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      kit.save("doc", { "doc/a": picture("a, edited") });
      const shown = kit.shown(await windowCheck(proposalUuid));
      // Saved again without a visible change: the current snapshot is a new one.
      kit.save("doc");
      expect((await viaRest(proposalUuid, shown)).status).toBe(200);
      const approved = await db.designSnapshot.findFirstOrThrow({ where: { linkUuid: links["doc/a"], trigger: "proposal_approve" } });
      expect(approved.sourceRevision).toBe("saved-3");
      expect(await kit.approved(proposalUuid)).toEqual({ [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture a, edited" } });
    });

    it("may leave out the unchanged designs, and must not leave out one that needs a confirmation", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b", "doc/c");
      kit.save("doc", { "doc/a": picture("a, edited"), "doc/b": picture("b, edited") });
      const [a, b] = kit.shown(await windowCheck(proposalUuid)).seen;
      expect(await refusedFor(proposalUuid, [a])).toEqual([false, true, false]);
      expect((await viaRest(proposalUuid, { seen: [a, b], confirmed: true })).status).toBe(200);
      expect((await kit.approved(proposalUuid))[links["doc/c"]]).toEqual({ trigger: "proposal_approve", picture: "picture doc/c" });
    });

    it("are refused when `designs` has another form", async () => {
      const { proposalUuid } = await kit.pending("doc/a");
      const notAnId = { seen: [{ linkUuid: randomUUID(), snapshotUuid: "\u0000", result: "same" }], confirmed: true };
      for (const designs of [null, [], { seen: [] }, { seen: [{ linkUuid: "x", result: "same" }], confirmed: true }, notAnId, { seen: "all", confirmed: true }, { seen: [], confirmed: "yes" }]) {
        expect(await viaRest(proposalUuid, designs)).toMatchObject({ status: 400, body: { success: false } });
        expect(await approveProposalAction(proposalUuid, undefined, designs as never)).toMatchObject({ success: false });
      }
      await expect(viaMcp(agent, proposalUuid, [{ linkUuid: "x" }] as never)).rejects.toThrow();
      expect(await kit.status(proposalUuid)).toBe("pending");
    });
  });

  describe("changes while an approval runs", () => {
    it("a design linked or unlinked between the check and the commit refuses the approval and leaves no copies", async () => {
      const linked = await kit.pending("doc/a");
      let added = "";
      const first = await afterCopies(() => viaRest(linked.proposalUuid), async () => { added = await kit.link(linked.proposalUuid, "doc/new"); });
      expect(first.value).toMatchObject({ status: 409, body: { error: { code: "DESIGN_CHANGED" } } });
      expect(kit.results(first.value!.body.error.details)).toEqual({ [linked.links["doc/a"]]: "same", [added]: "added" });
      expect(await kit.status(linked.proposalUuid)).toBe("pending");
      expect(await copies(linked.proposalUuid)).toBe(0);

      const unlinked = await kit.pending("two/a", "two/b");
      const second = await afterCopies(() => viaPage(unlinked.proposalUuid), () => kit.unlink(unlinked.links["two/b"]));
      expect(second.value).toMatchObject({ success: false, designChanged: true });
      expect(kit.results((second.value as { designCheck: DesignCheck }).designCheck)).toEqual({ [unlinked.links["two/a"]]: "same", [unlinked.links["two/b"]]: "removed" });
      expect(await kit.status(unlinked.proposalUuid)).toBe("pending");
      expect(await copies(unlinked.proposalUuid)).toBe(0);
    });

    it("a named design that is unlinked while the window is open is refused, also when it was only added", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      const added = await kit.link(proposalUuid, "doc/new");
      const shown = kit.shown(await windowCheck(proposalUuid));
      await kit.unlink(added);
      // Nothing needs a confirmation any more, but the approver confirmed a plan with one design more.
      const { status, body } = await viaRest(proposalUuid, shown);
      expect(status).toBe(409);
      expect(body.error.details).toMatchObject({ needsConfirmation: false, designs: [{ linkUuid: links["doc/a"], result: "same", changedSinceShown: false }] });
      expect((await viaRest(proposalUuid, kit.shown(body.error.details))).status).toBe(200);
    });

    it("a proposal rejected and submitted again during the check is not approved, over each way", async () => {
      const rejectAndSubmit = (proposalUuid: string, redraw: boolean) => async () => {
        await kit.reject(proposalUuid);
        if (redraw) kit.save("doc", { "doc/a": picture("redrawn") });
        await kit.submit(proposalUuid);
      };
      for (const redraw of [false, true]) {
        const rest = await kit.pending("doc/a");
        const overRest = await duringCheck(() => viaRest(rest.proposalUuid), rejectAndSubmit(rest.proposalUuid, redraw));
        expect(overRest.value).toMatchObject({ status: 409, body: { error: { code: "CONFLICT" } } });

        const page = await kit.pending("doc/a");
        const fromPage = await duringCheck(() => viaPage(page.proposalUuid), rejectAndSubmit(page.proposalUuid, redraw));
        expect(fromPage.value).toEqual({ success: false, error: "Proposal is no longer pending review. Refresh and try again.", conflict: true });

        const pending = await kit.pending("doc/a");
        const fromPending = await duringCheck(() => viaPending(pending.proposalUuid), rejectAndSubmit(pending.proposalUuid, redraw));
        expect(fromPending.value).toEqual({ success: false, code: "stale" });

        const mcp = await kit.pending("doc/a");
        const overMcp = await duringCheck(() => viaMcp(agent, mcp.proposalUuid), rejectAndSubmit(mcp.proposalUuid, redraw));
        expect(overMcp.error).toMatchObject({ code: "CONFLICT" });

        for (const { proposalUuid } of [rest, page, pending, mcp]) {
          expect(await kit.status(proposalUuid)).toBe("pending");
          expect(await copies(proposalUuid)).toBe(0);
        }
        kit.save("doc", { "doc/a": picture("doc/a") });
      }
    });

    it("a proposal that is only rejected during the check is not approved", async () => {
      const { proposalUuid } = await kit.pending("doc/a");
      const result = await duringCheck(() => approve(proposalUuid), () => kit.reject(proposalUuid));
      expect(result.error).toMatchObject({ code: "CONFLICT" });
      expect(await kit.status(proposalUuid)).toBe("draft");
      expect(await copies(proposalUuid)).toBe(0);
    });

    it("copies that cannot be removed after a refusal stay unpinned, and no reader takes them as approved", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      state.db = db.$extends({ query: { $executeRaw: async ({ args, query }) => {
        if (String((args as unknown as { sql?: string }).sql).includes('DELETE FROM "DesignSnapshot"')) throw new Error("connection lost");
        return query(args);
      } } });
      const result = await duringCheck(() => approve(proposalUuid), () => kit.reject(proposalUuid));
      state.db = db;
      // The answer is still the one of the approval, not the failed cleanup.
      expect(result.error).toMatchObject({ code: "CONFLICT" });
      expect(await db.designSnapshot.findMany({ where: { linkUuid: links["doc/a"], trigger: "proposal_approve" }, select: { pinned: true } })).toEqual([{ pinned: false }]);
      const [link] = await listLinks(w.person, { proposalUuid });
      expect(link.pinnedSnapshot?.trigger).not.toBe("proposal_approve");
      // The next check does not take the copy as the design's current picture either.
      await kit.submit(proposalUuid);
      const found = await kit.check(proposalUuid);
      expect(found.designs[0]).toMatchObject({ result: "same" });
      expect((await db.designSnapshot.findUniqueOrThrow({ where: { uuid: found.designs[0].current!.snapshotUuid } })).trigger).toBe("proposal_submit");
    });

    it("a move of its idea during the check: the proposal is approved in the project it is in now, with its pictures", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      const [ideaUuid] = (await db.proposal.findUniqueOrThrow({ where: { uuid: proposalUuid } })).inputUuids as string[];
      const elsewhere = await w.newProject("elsewhere");

      const result = await duringCheck(() => approve(proposalUuid), () => moveIdea(w.companyUuid, ideaUuid, elsewhere, w.person.actorUuid, "user"));
      expect(result.value).toMatchObject({ status: "approved", project: { uuid: elsewhere } });
      expect(await db.designLink.findUniqueOrThrow({ where: { uuid: links["doc/a"] }, select: { projectUuid: true } })).toEqual({ projectUuid: elsewhere });
      expect(await kit.approved(proposalUuid)).toEqual({ [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture doc/a" } });
    });

    it("a move of its idea, during the check, into a project that requires a design refuses the approval", async () => {
      const { proposalUuid } = await kit.pending("doc/a");
      const [ideaUuid] = (await db.proposal.findUniqueOrThrow({ where: { uuid: proposalUuid } })).inputUuids as string[];
      const strict = await w.newProject("requires a design");
      await db.project.update({ where: { uuid: strict }, data: { requireDesign: true } });

      // The check for a missing design passed before the move: the first project requires no design, so nobody
      // said whether the idea includes UI. The transaction repeats it for the project the proposal is in then.
      const result = await duringCheck(() => approve(proposalUuid), () => moveIdea(w.companyUuid, ideaUuid, strict, w.person.actorUuid, "user"));
      expect(result.error).toMatchObject({ code: "DESIGN_CHECK_FAILED", status: 409, details: { issues: [{ id: "E-UI-MARK" }] } });
      expect(await db.proposal.findUniqueOrThrow({ where: { uuid: proposalUuid }, select: { status: true, projectUuid: true } }))
        .toEqual({ status: "pending", projectUuid: strict });
      expect(await copies(proposalUuid)).toBe(0);
    });

    it("a database error in the check fails the approval, and a proposal that is not pending is not checked", async () => {
      const { proposalUuid } = await kit.pending("doc/a");
      const failing = db.$extends({ query: { $queryRaw: async ({ args, query }) => {
        if (String((args as unknown as { sql?: string }).sql).includes("LEFT JOIN LATERAL")) throw new Error("connection lost");
        return query(args);
      } } });
      state.db = failing;
      await expect(approve(proposalUuid)).rejects.toThrow("connection lost");
      state.db = db;
      expect(await kit.status(proposalUuid)).toBe("pending");

      await approve(proposalUuid);
      const ask = vi.spyOn(kit.fake, "currentRevision").mockClear();
      kit.save("doc", { "doc/a": picture("edited after the approval") });
      await expect(approve(proposalUuid)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(ask).not.toHaveBeenCalled();
      expect(await copies(proposalUuid)).toBe(1);
    });
  });

  describe("when the design tool does not answer", () => {
    it.each(["upstream", "timeout"] as const)("%s: an unchanged proposal is approved with the newest stored picture, by a person and by an agent", async (code) => {
      for (const by of ["person", "agent"]) {
        const { proposalUuid, links } = await kit.pending("doc/a", "doc/b");
        kit.fake.setFailureMode(code);
        const result = by === "person" ? await viaRest(proposalUuid) : await viaMcp(agent, proposalUuid);
        kit.fake.setFailureMode(null);
        expect(result).toMatchObject(by === "person" ? { status: 200, body: { data: { designCheck: { unchecked: 2 } } } } : { isError: false, body: { designCheck: { unchecked: 2 } } });
        expect(await kit.approved(proposalUuid)).toEqual({
          [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture doc/a" },
          [links["doc/b"]]: { trigger: "proposal_approve", picture: "picture doc/b" },
        });
        expect(await approvedActivity(proposalUuid)).toEqual([{ actorType: by === "person" ? "user" : "agent", value: { designCheck: { unchecked: 2 } } }]);
        expect(await db.designSnapshot.count({ where: { error: { not: null }, link: { proposalUuid } } })).toBe(0);
        expect(await failureActivities(proposalUuid)).toEqual([]);
      }
    });

    it("a change that is already known still needs its confirmation, from a person and from an agent", async () => {
      for (const by of ["person", "agent"]) {
        const { proposalUuid, links } = await kit.pending("doc/a", "doc/b");
        kit.save("doc", { "doc/a": picture("a, edited") });
        const before = await windowCheck(proposalUuid);
        kit.fake.setFailureMode("upstream");

        const refused = by === "person" ? (await viaRest(proposalUuid)).body : (await viaMcp(agent, proposalUuid)).body;
        expect(refused.error).toMatchObject({ code: "DESIGN_CHANGED", details: { designs: [
          { linkUuid: links["doc/a"], result: "changed", checked: false, failure: "upstream", current: design(before, links["doc/a"]).current },
          { linkUuid: links["doc/b"], result: "unchecked", checked: false, failure: "upstream" },
        ] } });
        expect(await kit.status(proposalUuid)).toBe("pending");

        const shown = kit.shown(refused.error.details as DesignCheck);
        const result = by === "person" ? await viaRest(proposalUuid, shown) : await viaMcp(agent, proposalUuid, shown.seen);
        kit.fake.setFailureMode(null);
        expect(result).toMatchObject(by === "person" ? { status: 200 } : { isError: false });
        expect(await kit.approved(proposalUuid)).toMatchObject({ [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture a, edited" } });
        expect((await approvedActivity(proposalUuid))[0].value).toEqual({ designCheck: { changed: 1, unchecked: 1 } });
        kit.save("doc", { "doc/a": picture("doc/a") });
      }
    });

    it("the design tool is switched off for the workspace: approved with the stored pictures, and no request is made", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      await db.designPluginConfig.updateMany({ where: { companyUuid: w.companyUuid, providerId: "fake" }, data: { enabled: false } });
      const ask = vi.spyOn(kit.fake, "currentRevision").mockClear();
      const { status, body } = await viaRest(proposalUuid);
      expect(status).toBe(200);
      expect(body.data.designCheck).toEqual({ unchecked: 1 });
      expect(ask).not.toHaveBeenCalled();
      expect((await db.designSnapshot.findFirstOrThrow({ where: { linkUuid: links["doc/a"], trigger: "proposal_approve" } })).pinned).toBe(true);
    });

    it("a newer stored picture without a save time is the current one: changed, and refused without a confirmation", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      // Stored after the submission picture, by a design tool that told no save time for it.
      const later = await db.designSnapshot.create({ data: {
        linkUuid: links["doc/a"], trigger: "manual", pinned: false, createdByUuid: w.person.actorUuid,
        imageMime: "image/png", image: picture("a, edited"), sourceRevision: "saved-later", sourceSavedAt: null,
      } });
      kit.fake.setFailureMode("upstream");

      const refused = await viaRest(proposalUuid);
      expect(refused.status).toBe(409);
      expect(refused.body.error).toMatchObject({ code: "DESIGN_CHANGED", details: { needsConfirmation: true, designs: [
        { linkUuid: links["doc/a"], result: "changed", checked: false, failure: "upstream", current: { snapshotUuid: later.uuid } },
      ] } });
      expect(await kit.status(proposalUuid)).toBe("pending");
      expect(await kit.stored(proposalUuid, "proposal_approve")).toBe(0);

      expect((await viaRest(proposalUuid, kit.shown(refused.body.error.details))).status).toBe(200);
      expect(await kit.approved(proposalUuid)).toEqual({ [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture a, edited" } });
    });

    it("a design added while the tool is off has no picture: approved with a confirmation, and recorded", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      kit.fake.setFailureMode("upstream");
      const added = await db.designLink.create({ data: {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid, providerId: "fake", externalId: "doc/new", kind: "frame", title: "New", createdByUuid: w.person.actorUuid,
      } });
      const refused = await viaRest(proposalUuid);
      expect(design(refused.body.error.details, added.uuid)).toMatchObject({ result: "added", checked: false, failure: "upstream", current: null });

      expect((await viaRest(proposalUuid, kit.shown(refused.body.error.details))).status).toBe(200);
      expect(await kit.approved(proposalUuid)).toEqual({ [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture doc/a" }, [added.uuid]: null });
      expect(await failureActivities(proposalUuid)).toEqual([{ value: expect.objectContaining({
        trigger: "proposal_approve", failures: [expect.objectContaining({ linkUuid: added.uuid, code: "upstream" })],
      }) }]);
      // Still no error row: the link shows what it showed before.
      expect(await db.designSnapshot.count({ where: { linkUuid: added.uuid } })).toBe(0);
    });
  });

  describe("an agent", () => {
    it("confirms one changed, one added and one removed design among unchanged ones", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b", "doc/c", "doc/d");
      kit.save("doc", { "doc/a": picture("a, edited") });
      await kit.unlink(links["doc/b"]);
      kit.fake.setPicture("doc/new", picture("new"));
      const added = await kit.link(proposalUuid, "doc/new");

      const refused = await viaMcp(agent, proposalUuid);
      expect(refused.isError).toBe(true);
      const found: DesignCheck = refused.body.error.details;
      expect(kit.results(found)).toEqual({ [links["doc/a"]]: "changed", [links["doc/c"]]: "same", [links["doc/d"]]: "same", [added]: "added", [links["doc/b"]]: "removed" });
      expect(design(found, links["doc/a"]).current!.imageUrl).toBe(`/api/design/snapshots/${design(found, links["doc/a"]).current!.snapshotUuid}/image`);

      // As the tool's description says: only the designs that need a confirmation, copied from the refusal.
      const confirmed = kit.shown(found).seen.filter((one) => one.result !== "same");
      expect(confirmed).toHaveLength(3);
      const result = await viaMcp(agent, proposalUuid, confirmed);
      expect(result).toMatchObject({ isError: false, body: { status: "approved", designCheck: { changed: 1, added: 1, removed: 1 } } });
      expect(await approvedActivity(proposalUuid)).toEqual([{ actorType: "agent", value: { designCheck: { changed: 1, added: 1, removed: 1 } } }]);
      expect(await kit.approved(proposalUuid)).toEqual({
        [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture a, edited" },
        [links["doc/c"]]: { trigger: "proposal_approve", picture: "picture doc/c" },
        [links["doc/d"]]: { trigger: "proposal_approve", picture: "picture doc/d" },
        [added]: { trigger: "proposal_approve", picture: "picture new" },
      });
      const copy = await db.designSnapshot.findFirstOrThrow({ where: { linkUuid: added, trigger: "proposal_approve" } });
      expect(copy.createdByUuid).toBe(agent.actorUuid);
    });

    it("takes the list as a JSON string too, and is refused again when a design changed once more", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a");
      kit.save("doc", { "doc/a": picture("a, edited") });
      const { seen } = kit.shown((await viaMcp(agent, proposalUuid)).body.error.details);
      kit.save("doc", { "doc/a": picture("a, edited twice") });
      const again = await viaMcp(agent, proposalUuid, JSON.stringify(seen) as never);
      expect(again).toMatchObject({ isError: true, body: { error: { code: "DESIGN_CHANGED", details: { designs: [{ linkUuid: links["doc/a"], changedSinceShown: true }] } } } });
      expect((await viaMcp(agent, proposalUuid, JSON.stringify(kit.shown(again.body.error.details).seen) as never)).isError).toBe(false);
    });

    it("without design:read gets a refusal without snapshot IDs or addresses, over MCP and REST, and cannot confirm any design", async () => {
      const { proposalUuid, links } = await kit.pending("doc/a", "doc/b");
      kit.save("doc", { "doc/a": picture("a, edited") });
      const blind = { ...agent, permissions: agent.permissions.filter((permission) => !permission.startsWith("design:")) };
      const expected = { needsConfirmation: true, submittedAt: expect.any(String), designs: [
        { linkUuid: links["doc/a"], title: "Fake frame doc/a", kind: "frame", providerName: "Fake design provider", result: "changed", checked: true, failure: null },
        { linkUuid: links["doc/b"], title: "Fake frame doc/b", kind: "frame", providerName: "Fake design provider", result: "same", checked: true, failure: null },
      ] };

      const overMcp = await viaMcp(blind, proposalUuid);
      expect(overMcp.body.error).toEqual({ code: "DESIGN_CHANGED", message: expect.stringContaining("needs the design:read permission"), details: expected });
      as(blind);
      const overRest = await viaRest(proposalUuid);
      expect(overRest.body.error.details).toEqual(expected);
      for (const reply of [overMcp.body, overRest.body]) {
        const text = JSON.stringify(reply);
        expect(text).not.toMatch(/snapshot|imageUrl|\/api\/design|fake-design/i);
      }
      // The same proposal tells an agent that can read designs to look and confirm.
      expect((await viaMcp(agent, proposalUuid)).body.error.message).not.toContain("design:read");
      // It cannot name the pictures, and the right ID from elsewhere does not help either.
      const unseen = expected.designs.map(({ linkUuid, result }) => ({ linkUuid, result, snapshotUuid: null }));
      expect((await viaMcp(blind, proposalUuid, unseen)).body.error.details.designs.map((one: CheckedDesign) => one.changedSinceShown)).toEqual([true, true]);
      const seen = kit.shown((await viaMcp(agent, proposalUuid)).body.error.details).seen;
      const known = await viaMcp(blind, proposalUuid, seen);
      expect(known.body.error).toMatchObject({ code: "DESIGN_CHANGED", message: expect.stringContaining("needs the design:read permission") });
      expect(known.body.error.details.designs.map((one: CheckedDesign) => one.changedSinceShown)).toEqual([false, false]);
      expect(await kit.status(proposalUuid)).toBe("pending");
      expect(await db.designSnapshot.count({ where: { trigger: "proposal_approve", linkUuid: { in: Object.values(links) } } })).toBe(0);
      // An unchanged proposal needs no confirmation, so it is approved.
      kit.save("doc", { "doc/a": picture("doc/a") });
      expect((await viaMcp(blind, proposalUuid)).isError).toBe(false);
      expect(await kit.status(proposalUuid)).toBe("approved");
    });

    it("without design:read cannot confirm a design without a picture either: a removed one, and an added one", async () => {
      const blind = { ...agent, permissions: agent.permissions.filter((permission) => !permission.startsWith("design:")) };
      // A removed design has no picture to name, so the entry below is the correct one.
      const gone = await kit.pending("gone/a", "gone/b");
      await kit.unlink(gone.links["gone/b"]);
      const removed = [{ linkUuid: gone.links["gone/b"], result: "removed", snapshotUuid: null }];
      const refused = await viaMcp(blind, gone.proposalUuid, removed);
      expect(refused.body.error).toMatchObject({ code: "DESIGN_CHANGED", message: expect.stringContaining("needs the design:read permission") });
      expect(kit.results(refused.body.error.details)).toEqual({ [gone.links["gone/a"]]: "same", [gone.links["gone/b"]]: "removed" });
      expect(JSON.stringify(refused.body)).not.toMatch(/snapshot|imageUrl/i);
      expect(await kit.status(gone.proposalUuid)).toBe("pending");
      // With design:read the same entry is enough.
      expect((await viaMcp(agent, gone.proposalUuid, removed)).isError).toBe(false);

      // A design added while the tool is off has no picture either.
      const more = await kit.pending("more/a");
      kit.fake.setFailureMode("upstream");
      const added = await db.designLink.create({ data: {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid: more.proposalUuid, providerId: "fake", externalId: "more/new", kind: "frame", title: "New", createdByUuid: w.person.actorUuid,
      } });
      const entry = [{ linkUuid: added.uuid, result: "added", snapshotUuid: null }];
      as(blind);
      const overRest = await viaRest(more.proposalUuid, { seen: entry, confirmed: true });
      expect(overRest.status).toBe(409);
      expect(overRest.body.error).toMatchObject({ code: "DESIGN_CHANGED", message: expect.stringContaining("needs the design:read permission") });
      expect((await viaMcp(blind, more.proposalUuid, entry)).isError).toBe(true);
      expect(await kit.status(more.proposalUuid)).toBe("pending");
      expect(await db.designSnapshot.count({ where: { trigger: "proposal_approve", link: { proposalUuid: more.proposalUuid } } })).toBe(0);
      expect((await viaMcp(agent, more.proposalUuid, entry)).isError).toBe(false);
    });

    it("without the right to approve is refused before any design is checked", async () => {
      const { proposalUuid } = await kit.pending("doc/a");
      const ask = vi.spyOn(kit.fake, "currentRevision").mockClear();
      const developer = await w.newAgent("Developer", ["developer_agent"]);
      as(developer);
      expect((await viaRest(proposalUuid)).status).toBe(403);
      expect((await callRoute(checkRoute, { uuid: proposalUuid })).status).toBe(403);
      as(w.outsider);
      expect((await viaRest(proposalUuid)).status).toBe(404);
      expect(await viaPage(proposalUuid)).toMatchObject({ success: false });
      expect(ask).not.toHaveBeenCalled();
      expect(await kit.status(proposalUuid)).toBe("pending");
    });
  });

  describe("a proposal that was pending before the migration", () => {
    const old = async (...ids: string[]) => {
      const plan = await kit.pending(...ids);
      await db.$executeRaw`UPDATE "Proposal" SET "submittedAt" = NULL, "submittedDesigns" = NULL WHERE "uuid" = ${plan.proposalUuid}`;
      return plan;
    };

    it("is approved without a confirmation while its pictures are the same", async () => {
      const { proposalUuid, links } = await old("doc/a");
      const added = await kit.link(proposalUuid, "doc/later");
      const { status, body } = await viaRest(proposalUuid);
      expect(status).toBe(200);
      expect(body.data).not.toHaveProperty("designCheck");
      expect(await kit.approved(proposalUuid)).toEqual({
        [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture doc/a" },
        [added]: { trigger: "proposal_approve", picture: expect.any(String) },
      });
    });

    it("needs a confirmation when a picture differs, and is approved with it", async () => {
      const { proposalUuid, links } = await old("doc/a");
      kit.save("doc", { "doc/a": picture("a, edited") });
      const refused = await viaRest(proposalUuid);
      expect(refused).toMatchObject({ status: 409, body: { error: { code: "DESIGN_CHANGED", details: { designs: [{ result: "changed" }] } } } });
      expect((await viaRest(proposalUuid, kit.shown(refused.body.error.details))).status).toBe(200);
      expect(await kit.approved(proposalUuid)).toEqual({ [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture a, edited" } });
    });
  });
});
