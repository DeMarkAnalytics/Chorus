import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";
import type { AuthContext } from "@/types/auth";
import { moveIdea } from "@/services/idea.service";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
// Every module's warnings land in `warn`, so a test can tell what was logged.
const warn = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/logger")>();
  const child = actual.default.child.bind(actual.default);
  actual.default.child = ((...args: Parameters<typeof child>) => Object.assign(child(...args), { warn })) as typeof child;
  return actual;
});

import * as links from "../link.service";
import { listProjectDesigns, listProjectDesignSources, PROJECT_DESIGNS_LIMIT, type ProjectDesigns } from "../project-designs.service";
import { adminAgent, createWorld, startDatabase, type World } from "./design-database-kit";
import { fakeProvider, resetWorld } from "./design-test-kit";

// Designs as a document type on the Documents page (PRD FR-5 to FR-13): every link of the project once, grouped by its
// proposal, otherwise by its document. The group with the newest link comes first, and so does the newest link in a group.
// `listProjectDesigns` gives the groups with their links for the "Design" filter; `listProjectDesignSources` gives one
// entry per group for the cards under "All". Every test that lists also checks that the two agree.
describe("designs of a project, for the Documents page", () => {
  let db: PrismaClient;
  let stop: (() => Promise<void>) | undefined;
  let w: World;

  beforeAll(async () => {
    ({ db, stop } = await startDatabase());
    state.db = db;
  }, 60_000);
  afterAll(() => stop?.());
  beforeEach(async () => {
    resetWorld();
    warn.mockClear();
    fakeProvider();
    w = await createWorld(db);
  });

  const newDocument = (title: string, projectUuid?: string) => w.newDocument(title, projectUuid);
  const newProposal = (title: string) => w.newProposal([], { title });
  const newLink: World["newLink"] = (...args) => w.newLink(...args);
  /** The warnings about links that were left out, whatever else was logged on the way. */
  const lostWarnings = () => warn.mock.calls.map(([fields]) => fields).filter((fields) => fields?.linkUuids);
  /** A fresh auth object per call, like a request: project access is cached per auth object. */
  const sources = (auth: AuthContext = w.person, projectUuid = w.projectUuid) => listProjectDesignSources({ ...auth }, projectUuid);
  /** The groups with their links. The entries for the cards must be those groups: same order, titles and numbers. */
  const list = async (auth: AuthContext = w.person, projectUuid = w.projectUuid) => {
    const designs = await listProjectDesigns({ ...auth }, projectUuid);
    expect(await sources(auth, projectUuid)).toEqual({
      sources: designs.groups.map(({ designs: links, ...owner }) => ({ ...owner, count: links.length, newestAt: links[0].link.createdAt })),
      total: designs.total,
      newestOnly: designs.newestOnly,
    });
    return designs;
  };
  /** The list as a reader sees it: each group's heading, then its designs from the top. */
  const shape = (designs: ProjectDesigns) =>
    designs.groups.map((group) => [`${group.type}: ${group.title}`, ...group.designs.map((design) => design.link.title)]);

  it("has no groups and the number 0 for a project without designs", async () => {
    expect(await list()).toEqual({ groups: [], total: 0, newestOnly: false });
    expect(await sources()).toEqual({ sources: [], total: 0, newestOnly: false });
  });

  it("puts the group with the newest link first, and the newest link first inside each group", async () => {
    const [exportProposal, refunds] = [await newProposal("Order export"), await newProposal("Refunds")];
    const spec = await newDocument("Spec: CSV format");
    await newLink("Export dialog", { proposalUuid: exportProposal });
    await newLink("File layouts", { documentUuid: spec });
    await newLink("Refund summary", { proposalUuid: refunds });
    await newLink("Orders list", { proposalUuid: exportProposal });
    await newLink("Column table", { documentUuid: spec });

    const designs = await list();
    expect(shape(designs)).toEqual([
      ["document: Spec: CSV format", "Column table", "File layouts"],
      ["proposal: Order export", "Orders list", "Export dialog"],
      ["proposal: Refunds", "Refund summary"],
    ]);
    expect(designs.total).toBe(5);
    expect(designs.groups.map((group) => group.uuid)).toEqual([spec, exportProposal, refunds]);
    // The cards of the same project: a card counts its designs and carries the date of its newest link.
    const cards = await sources();
    expect(cards.sources.map((source) => [`${source.type}: ${source.title}`, source.uuid, source.count])).toEqual([
      ["document: Spec: CSV format", spec, 2], ["proposal: Order export", exportProposal, 2], ["proposal: Refunds", refunds, 1],
    ]);
    expect(cards.sources.map((source) => source.newestAt)).toEqual(designs.groups.map((group) => group.designs[0].link.createdAt));
    expect(cards.sources[0].newestAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    // Each design carries what the card draws: the link as the links API gives it, and the design tool by name.
    const [newest] = designs.groups[0].designs;
    expect(newest).toMatchObject({ providerName: "Fake design provider", alsoOnDocument: null, link: { documentUuid: spec, proposalUuid: null, kind: "frame", latestSnapshot: null, pinnedSnapshot: null } });
  });

  it("orders links stored at the same instant the same way every time", async () => {
    const proposal = await newProposal("Order export");
    const createdAt = new Date(Date.UTC(2026, 11, 2));
    const uuids = [];
    for (const title of ["a", "b", "c", "d"]) uuids.push(await newLink(title, { proposalUuid: proposal }, { createdAt }));
    const expected = [...uuids].sort().reverse();
    for (let run = 0; run < 3; run++) {
      expect((await list()).groups[0].designs.map((design) => design.link.uuid)).toEqual(expected);
    }
  });

  it("shows a link that belongs to a proposal and a document once, under the proposal, and names the document", async () => {
    const proposal = await newProposal("Checkout: new address form");
    const document = await newDocument("Checkout visual design");
    await newLink("Address form", { proposalUuid: proposal, documentUuid: document });

    const designs = await list();
    expect(shape(designs)).toEqual([["proposal: Checkout: new address form", "Address form"]]);
    expect(designs.groups[0].designs[0].alsoOnDocument).toEqual({ uuid: document, title: "Checkout visual design" });
    expect(designs.total).toBe(1);
    // One card, for the proposal. The document gets none for this link.
    expect((await sources()).sources).toEqual([expect.objectContaining({ type: "proposal", uuid: proposal, count: 1 })]);
  });

  it("shows a design that is linked in two places in both groups, and counts both links", async () => {
    const proposal = await newProposal("Order export");
    const document = await newDocument("Spec: CSV format");
    // The same file of the design tool, linked the way a person links it.
    for (const target of [{ proposalUuid: proposal }, { documentUuid: document }]) {
      expect(await links.linkDesign({ ...w.person }, { ...target, providerId: "fake", urlOrId: "shared-file" })).toMatchObject({ ok: true });
    }
    const designs = await list();
    expect(designs.groups.map((group) => [group.type, group.designs.map((design) => design.link.externalId)]).sort())
      .toEqual([["document", ["shared-file"]], ["proposal", ["shared-file"]]]);
    expect(designs.total).toBe(2);
    expect((await sources()).sources.map((source) => [source.type, source.count]).sort()).toEqual([["document", 1], ["proposal", 1]]);
  });

  it("lists a moved design under its document when its linked proposal stays behind", async () => {
    const proposal = await newProposal("Source-only proposal");
    const idea = await w.newIdea();
    const documentProposal = await w.newProposal([idea], { status: "approved" });
    const document = await newDocument("Address form spec");
    await db.document.update({ where: { uuid: document }, data: { proposalUuid: documentProposal } });
    const linked = await links.linkDesign(await adminAgent(w), {
      proposalUuid: proposal, documentUuid: document, providerId: "fake", urlOrId: "address-form",
    });
    if (!linked.ok) throw new Error(linked.message);
    const destination = await w.newProject("destination");

    await moveIdea(w.companyUuid, idea, destination, w.person.actorUuid);

    const movedLink = { ...linked.link, projectUuid: destination };
    const designs = await list(w.person, destination);
    expect(designs).toEqual({
      groups: [{
        type: "document",
        uuid: document,
        title: "Address form spec",
        designs: [{ link: movedLink, providerName: "Fake design provider", alsoOnDocument: null }],
      }],
      total: 1,
      newestOnly: false,
    });
    expect(lostWarnings()).toEqual([]);
    expect(await links.listLinks({ ...w.person }, { proposalUuid: proposal })).toEqual([movedLink]);
  });

  it("has every link of this project and none of another project or another company", async () => {
    const proposal = await newProposal("Order export");
    const document = await newDocument("Spec: CSV format");
    const mine = [await newLink("Export dialog", { proposalUuid: proposal }), await newLink("File layouts", { documentUuid: document })];

    // Another project of the same company, which the same person can open.
    const otherProject = await w.newProject("other");
    const otherDocument = await newDocument("Other project's spec", otherProject);
    await newLink("Other project's design", { documentUuid: otherDocument }, { projectUuid: otherProject });
    // Another company. Its link even claims this project and this proposal, as a broken row could.
    const other = await createWorld(db);
    await newLink("Other company's design", { proposalUuid: proposal }, { companyUuid: other.companyUuid });
    await db.designLink.create({ data: {
      companyUuid: other.companyUuid, projectUuid: other.projectUuid, proposalUuid: await other.newProposal([]), providerId: "fake",
      externalId: "x", kind: "file", title: "Other company's own design", createdByUuid: other.person.actorUuid,
    } });

    const designs = await list();
    expect(designs.groups.flatMap((group) => group.designs.map((design) => design.link.uuid)).sort()).toEqual([...mine].sort());
    expect(designs.total).toBe(2);
    // The other project has its own list.
    expect(shape(await list(w.person, otherProject))).toEqual([["document: Other project's spec", "Other project's design"]]);
    // The other company's person can't open this project at all.
    await expect(listProjectDesigns({ ...other.person }, w.projectUuid)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sources(other.person)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("gives each design its newest snapshot, and the pinned one", async () => {
    const proposal = await newProposal("Saved filters");
    const pinnedThenNewer = await newLink("Filter bar", { proposalUuid: proposal });
    const failed = await newLink("Refund summary", { proposalUuid: proposal });
    const snapshot = (linkUuid: string, at: number, over: Record<string, unknown>) => db.designSnapshot.create({ data: {
      linkUuid, trigger: "manual", createdByUuid: w.person.actorUuid, createdAt: new Date(Date.UTC(2026, 11, 3, 0, at)), ...over,
    } });
    const pin = await snapshot(pinnedThenNewer, 0, { pinned: true, trigger: "proposal_approve", imageMime: "image/png" });
    const newer = await snapshot(pinnedThenNewer, 1, { imageMime: "image/png", imageReduced: true });
    const failedPin = await snapshot(failed, 0, { pinned: true, trigger: "proposal_submit", imageMime: "image/png" });
    const error = await snapshot(failed, 1, { error: "timeout: the design tool timed out" });

    const byTitle = new Map((await list()).groups[0].designs.map((design) => [design.link.title, design.link]));
    expect(byTitle.get("Filter bar")).toMatchObject({
      latestSnapshot: { uuid: newer.uuid, imageReduced: true, imageUrl: `/api/design/snapshots/${newer.uuid}/image` },
      pinnedSnapshot: { uuid: pin.uuid, trigger: "proposal_approve" },
    });
    expect(byTitle.get("Refund summary")).toMatchObject({
      latestSnapshot: { uuid: error.uuid, error: "timeout: the design tool timed out", imageUrl: null },
      pinnedSnapshot: { uuid: failedPin.uuid, trigger: "proposal_submit" },
    });
  });

  it("gives each link its newest snapshot and newest successful pin from a long history, and fetches only those rows", async () => {
    const proposal = await newProposal("Saved filters");
    const [busy, quiet] = [await newLink("Filter bar", { proposalUuid: proposal }), await newLink("Filter menu", { proposalUuid: proposal })];
    await newLink("No snapshot yet", { proposalUuid: proposal });
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 3, 0, minute));
    const row = (linkUuid: string, minute: number, over: Record<string, unknown> = {}) =>
      ({ linkUuid, trigger: "manual", createdByUuid: w.person.actorUuid, createdAt: at(minute), imageMime: "image/png", ...over });
    // 60 snapshots of one link: refreshes, three pins, a failed pin after them and failed refreshes at the end.
    await db.designSnapshot.createMany({ data: [
      ...Array.from({ length: 50 }, (_, minute) => row(busy, minute, minute % 20 === 5 ? { pinned: true, trigger: "proposal_submit" } : {})),
      row(busy, 50, { pinned: true, trigger: "proposal_approve", imageMime: null, error: "timeout: the design tool timed out" }),
      ...Array.from({ length: 9 }, (_, index) => row(busy, 51 + index, { imageMime: null, error: `failed refresh ${index}` })),
      row(quiet, 0),
    ] });
    const read = vi.spyOn(db.designSnapshot, "findMany");
    try {
      const byTitle = new Map((await list()).groups[0].designs.map((design) => [design.link.title, design.link]));
      // The newest row, also a failed one; and the newest pin that worked, not the failed one after it.
      expect(byTitle.get("Filter bar")).toMatchObject({
        latestSnapshot: { createdAt: at(59).toISOString(), error: "failed refresh 8" },
        pinnedSnapshot: { createdAt: at(45).toISOString(), trigger: "proposal_submit", error: null },
      });
      expect(byTitle.get("Filter menu")).toMatchObject({ latestSnapshot: { createdAt: at(0).toISOString() }, pinnedSnapshot: null });
      expect(byTitle.get("No snapshot yet")).toMatchObject({ latestSnapshot: null, pinnedSnapshot: null });
      // Three rows came back for 61 stored: the database picked them. (That it probes the index once per link, and does
      // not sort a link's history, shows in the query plan, not here.)
      expect(read).toHaveBeenCalledTimes(1);
      expect(await read.mock.results[0].value).toHaveLength(3);
      // The links API reads its summaries the same way and gives the same snapshots.
      read.mockClear();
      const api = new Map((await links.listLinks({ ...w.person }, { projectUuid: w.projectUuid })).map((link) => [link.title, link]));
      expect(await read.mock.results[0].value).toHaveLength(3);
      for (const [title, link] of byTitle) expect(api.get(title!)).toEqual(link);
    } finally {
      read.mockRestore();
    }
  });

  it("reads no snapshot for the cards", async () => {
    const proposal = await newProposal("Saved filters");
    const link = await newLink("Filter bar", { proposalUuid: proposal });
    await db.designSnapshot.create({ data: { linkUuid: link, trigger: "manual", createdByUuid: w.person.actorUuid, imageMime: "image/png" } });
    const [read, picked] = [vi.spyOn(db.designSnapshot, "findMany"), vi.spyOn(db, "$queryRaw")];
    try {
      expect((await sources()).sources).toEqual([expect.objectContaining({ uuid: proposal, count: 1 })]);
      expect(read).not.toHaveBeenCalled();
      expect(picked).not.toHaveBeenCalled();
      // The previews do read them.
      expect((await listProjectDesigns({ ...w.person }, w.projectUuid)).groups[0].designs[0].link.latestSnapshot).not.toBeNull();
      expect(read).toHaveBeenCalledTimes(1);
      expect(picked).toHaveBeenCalledTimes(2);
    } finally {
      read.mockRestore();
      picked.mockRestore();
    }
  });

  it("stops at the newest 500 links and still gives the full number", async () => {
    const [old, recent] = [await newProposal("Old proposal"), await newProposal("Recent proposal")];
    const document = await newDocument("Spec in the middle");
    const extra = 112;
    // The oldest 112 links belong to the old proposal: all of them fall off the list.
    await w.newFrameLinks(PROJECT_DESIGNS_LIMIT + extra, (index) => (index < extra ? { proposalUuid: old } : index % 2 ? { proposalUuid: recent } : { documentUuid: document }));

    const designs = await list();
    expect(designs.total).toBe(PROJECT_DESIGNS_LIMIT + extra);
    expect(designs.newestOnly).toBe(true);
    // A card counts its designs among those 500: the old proposal has no card, and the two others share the 500.
    expect((await sources()).sources.map((source) => [source.title, source.count])).toEqual([["Recent proposal", 250], ["Spec in the middle", 250]]);
    const shown = designs.groups.flatMap((group) => group.designs.map((design) => design.link.title));
    expect(shown).toHaveLength(PROJECT_DESIGNS_LIMIT);
    // Exactly the newest 500: frames 112 to 611, and none of the old proposal's.
    expect([...shown].sort()).toEqual(Array.from({ length: PROJECT_DESIGNS_LIMIT }, (_, index) => `Frame ${index + extra}`).sort());
    expect(designs.groups.map((group) => group.title)).toEqual(["Recent proposal", "Spec in the middle"]);
    for (const group of designs.groups) {
      const times = group.designs.map((design) => design.link.createdAt);
      expect(times).toEqual([...times].sort().reverse());
    }
    expect(designs.groups[0].designs[0].link.title).toBe(`Frame ${PROJECT_DESIGNS_LIMIT + extra - 1}`);

    // What the links API and the agent tool give for the project is unchanged: the oldest 500, oldest first.
    const api = await links.listLinks({ ...w.person }, { projectUuid: w.projectUuid });
    expect(api.map((link) => link.title)).toEqual(Array.from({ length: 500 }, (_, index) => `Frame ${index}`));
  }, 60_000);

  it("says nothing was cut when the project has exactly 500 links", async () => {
    const proposal = await newProposal("Order export");
    await w.newFrameLinks(PROJECT_DESIGNS_LIMIT, () => ({ proposalUuid: proposal }));
    const designs = await list();
    expect(designs.groups[0].designs).toHaveLength(PROJECT_DESIGNS_LIMIT);
    expect([designs.total, designs.newestOnly]).toEqual([PROJECT_DESIGNS_LIMIT, false]);
  }, 60_000);

  it("never gives a number below the links it lists, when a link is deleted between the two reads", async () => {
    const proposal = await newProposal("Order export");
    await w.newFrameLinks(PROJECT_DESIGNS_LIMIT, () => ({ proposalUuid: proposal }));
    const counted = vi.spyOn(db.designLink, "count").mockResolvedValue(PROJECT_DESIGNS_LIMIT - 1 as never);
    try {
      const designs = await list();
      // Once for the groups and once for the cards.
      expect(counted).toHaveBeenCalledTimes(2);
      expect([designs.total, designs.newestOnly]).toEqual([PROJECT_DESIGNS_LIMIT, false]);
    } finally {
      counted.mockRestore();
    }
  }, 60_000);

  it("leaves out a link whose proposal or document no longer exists, and logs it", async () => {
    const proposal = await newProposal("Order export");
    const kept = await newLink("Export dialog", { proposalUuid: proposal });
    const lostProposal = await newLink("Design of a deleted proposal", { proposalUuid: "00000000-0000-4000-8000-000000000001" });
    const lostDocument = await newLink("Design of a deleted document", { documentUuid: "00000000-0000-4000-8000-000000000002" });
    // A proposal that still exists keeps its design; only the note about the missing document is dropped.
    const halfLost = await newLink("Design with a deleted document", { proposalUuid: proposal, documentUuid: "00000000-0000-4000-8000-000000000003" });

    const designs = await list();
    expect(designs.groups).toHaveLength(1);
    expect(designs.groups[0].designs.map((design) => [design.link.uuid, design.alsoOnDocument])).toEqual([[halfLost, null], [kept, null]]);
    // The number in the filter row counts links, as the number on the proposal page does. Nothing was cut at the limit.
    expect(designs.total).toBe(4);
    expect(designs.newestOnly).toBe(false);
    // Both lists leave the same links out, and each logs them.
    expect(lostWarnings()).toHaveLength(2);
    for (const warning of lostWarnings()) {
      expect(warning).toMatchObject({ projectUuid: w.projectUuid });
      expect([...warning.linkUuids].sort()).toEqual([lostProposal, lostDocument].sort());
    }
    expect((await sources()).sources).toEqual([expect.objectContaining({ uuid: proposal, count: 2 })]);
  });

  it("never gives the title of a proposal or document outside this project, also when a link of this project points at one", async () => {
    const proposal = await newProposal("Order export");
    // Another project of the same company, which the same person can open, and another company.
    const otherProject = await w.newProject("other");
    const otherDocument = await newDocument("Secret spec of another project", otherProject);
    const otherProposal = await newProposal("Secret proposal of another project");
    await db.proposal.update({ where: { uuid: otherProposal }, data: { projectUuid: otherProject } });
    const other = await createWorld(db);
    const foreignProposal = await other.newProposal([], { title: "Secret proposal of another company" });
    const foreignDocument = await other.newDocument("Secret spec of another company");

    // Broken rows: links of this project whose targets are somewhere else.
    const lost = [
      await newLink("Points at another project's document", { documentUuid: otherDocument }),
      await newLink("Points at another project's proposal", { proposalUuid: otherProposal }),
      await newLink("Points at another company's proposal", { proposalUuid: foreignProposal }),
      await newLink("Points at another company's document", { documentUuid: foreignDocument }),
    ];
    await newLink("Own proposal, another project's document", { proposalUuid: proposal, documentUuid: otherDocument });
    await newLink("Own proposal, another company's document", { proposalUuid: proposal, documentUuid: foreignDocument });

    const designs = await list();
    expect(shape(designs)).toEqual([["proposal: Order export", "Own proposal, another company's document", "Own proposal, another project's document"]]);
    expect(designs.groups[0].designs.map((design) => design.alsoOnDocument)).toEqual([null, null]);
    expect(JSON.stringify(designs)).not.toContain("Secret");
    expect(JSON.stringify(await sources())).not.toContain("Secret");
    expect(designs.total).toBe(6);
    expect([...lostWarnings()[0].linkUuids].sort()).toEqual([...lost].sort());
  });

  it("shows the ID of a design tool that is not registered", async () => {
    const proposal = await newProposal("Order export");
    await newLink("From a removed plugin", { proposalUuid: proposal }, { providerId: "sketchbook" });
    expect((await list()).groups[0].designs[0].providerName).toBe("sketchbook");
  });

  describe("who may read them", () => {
    it("refuses a viewer without design read permission before it looks at the project", async () => {
      const proposal = await newProposal("Order export");
      await newLink("Export dialog", { proposalUuid: proposal });
      const everything = await adminAgent(w);
      const noDesignRead = { ...everything, permissions: everything.permissions.filter((permission) => !permission.startsWith("design:")) };
      const superAdmin = { type: "super_admin", companyUuid: w.companyUuid, actorUuid: "root" } as AuthContext;

      for (const viewer of [noDesignRead, superAdmin]) {
        for (const read of [listProjectDesigns, listProjectDesignSources]) {
          await expect(read({ ...viewer }, w.projectUuid)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
          // Also for a project that does not exist: the answer does not tell which projects exist.
          await expect(read({ ...viewer }, "00000000-0000-4000-8000-00000000dead")).rejects.toMatchObject({ code: "FORBIDDEN" });
        }
      }
      // The same agent with design read gets what a person gets.
      expect((await list(everything)).total).toBe(1);
    });

    it("refuses someone who can't open the project, as if the project did not exist", async () => {
      const proposal = await newProposal("Order export");
      await newLink("Export dialog", { proposalUuid: proposal });
      for (const read of [listProjectDesigns, listProjectDesignSources]) {
        await expect(read({ ...w.outsider }, w.projectUuid)).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
      }
    });

    it("lets a viewer of the project read them", async () => {
      const proposal = await newProposal("Order export");
      await newLink("Export dialog", { proposalUuid: proposal });
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
      expect(shape(await list(w.outsider))).toEqual([["proposal: Order export", "Export dialog"]]);
    });
  });
});
