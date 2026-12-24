import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";
import type { AuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
// Every module's warnings land in `warn`, so a test can tell an expected refusal from a failure worth a log line.
const warn = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/logger")>();
  const child = actual.default.child.bind(actual.default);
  actual.default.child = ((...args: Parameters<typeof child>) => Object.assign(child(...args), { warn })) as typeof child;
  return actual;
});

import { ApiError } from "@/lib/api-handler";
import { getProposal } from "@/services/proposal.service";
import { deleteIdea } from "../../idea.service";
import * as designGate from "../design-gate.service";
import { designsSectionStart, designsSectionStartsOpen } from "../designs-section.service";
import * as links from "../link.service";
import { adminAgent, createWorld, startDatabase, type World } from "./design-database-kit";
import { fakeProvider, resetWorld } from "./design-test-kit";

const FRAME = "https://fake-design.example/frame/f1/edit";
const UNDECIDED = ["draft", "pending"];
const DECIDED = ["approved", "rejected", "revised", "closed"];
const EVERY_STATUS = [...UNDECIDED, ...DECIDED];

// How the Designs section of the proposal page starts (PRD FR-4), read by the page on the server:
//
// | Linked designs          | Proposal                           | Starts |
// | 1 or more, of any kind  | Any status                         | Open   |
// | None                    | Draft or pending, needs a design   | Open   |
// | None                    | Draft or pending, needs no design  | Closed |
// | None                    | Any other status                   | Closed |
describe("Designs section of the proposal page: how it starts", () => {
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
    await db.project.update({ where: { uuid: w.projectUuid }, data: { requireDesign: true } });
  });

  /** What the page gets. A fresh auth object per call, like a request: project access is cached per auth object. */
  const start = async (proposalUuid: string, auth: AuthContext = w.person) => {
    const project = await db.project.findUniqueOrThrow({ where: { uuid: w.projectUuid } });
    const { readAt, ...shown } = await designsSectionStart({ ...auth }, project, (await getProposal(w.companyUuid, proposalUuid))!);
    expect(readAt).toBeGreaterThan(Date.now() - 60_000);
    return shown;
  };
  const link = async (proposalUuid: string, urlOrId: string) => {
    expect(await links.linkDesign(w.person, { proposalUuid, providerId: "fake", urlOrId })).toMatchObject({ ok: true });
  };
  const setStatus = (uuid: string, status: string) => db.proposal.update({ where: { uuid }, data: { status } });
  const requireDesign = (on: boolean) => db.project.update({ where: { uuid: w.projectUuid }, data: { requireDesign: on } });
  /** A proposal whose only input idea was deleted after it was written. */
  const withDeletedIdea = async () => {
    const idea = await w.newIdea({ includesUi: false });
    const proposal = await w.newProposal([idea]);
    await deleteIdea(idea);
    return proposal;
  };

  describe.each(EVERY_STATUS)("with a design linked, status %s", (status) => {
    it("starts open with a whole file only, which the design check does not count, and counts every link", async () => {
      const proposal = await w.newProposal([await w.newIdea({ includesUi: true })]);
      await link(proposal, "abc");
      await setStatus(proposal, status);
      expect(await db.designLink.findMany({ where: { proposalUuid: proposal }, select: { kind: true } })).toEqual([{ kind: "file" }]);
      expect(await start(proposal)).toEqual({ open: true, count: 1 });

      await setStatus(proposal, "draft");
      await link(proposal, FRAME);
      await setStatus(proposal, status);
      expect(await start(proposal)).toEqual({ open: true, count: 2 });
    });

    it("starts open whether or not a design is needed", async () => {
      const noUi = await w.newProposal([await w.newIdea({ includesUi: false })]);
      await link(noUi, "abc");
      const waived = await w.newProposal([await w.newIdea({ includesUi: true })]);
      await link(waived, "abc");
      await designGate.waiveDesign(w.person, waived, "Copy change");
      await setStatus(noUi, status);
      await setStatus(waived, status);
      expect(await start(noUi)).toEqual({ open: true, count: 1 });
      expect(await start(waived)).toEqual({ open: true, count: 1 });

      await requireDesign(false);
      expect(await start(noUi)).toEqual({ open: true, count: 1 });
    });
  });

  describe.each(UNDECIDED)("with nothing linked, status %s", (status) => {
    it("starts open while a design is needed: an input idea includes UI, or was deleted", async () => {
      const ui = await w.newProposal([await w.newIdea({ includesUi: false }), await w.newIdea({ includesUi: true })]);
      const deleted = await withDeletedIdea();
      await setStatus(ui, status);
      await setStatus(deleted, status);
      expect(await start(ui)).toEqual({ open: true, count: 0 });
      expect(await start(deleted)).toEqual({ open: true, count: 0 });
    });

    it("starts closed once a person chose \"No design needed\", and open again after Undo", async () => {
      const ui = await w.newProposal([await w.newIdea({ includesUi: true })]);
      const deleted = await withDeletedIdea();
      await designGate.waiveDesign(w.person, ui, "Copy change");
      await designGate.waiveDesign(w.person, deleted, "The idea was a duplicate");
      await setStatus(ui, status);
      await setStatus(deleted, status);
      expect(await start(ui)).toEqual({ open: false, count: 0 });
      expect(await start(deleted)).toEqual({ open: false, count: 0 });

      await setStatus(ui, "draft");
      await designGate.removeDesignWaiver(w.person, ui);
      await setStatus(ui, status);
      expect(await start(ui)).toEqual({ open: true, count: 0 });
    });

    it("starts closed when no input idea includes UI, and for a proposal made from a document", async () => {
      const noUi = await w.newProposal([await w.newIdea({ includesUi: false }), await w.newIdea()], { status });
      const { uuid: document } = await db.document.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, type: "prd", title: "D", createdByUuid: w.person.actorUuid } });
      const fromDocument = await w.newProposal([document], { inputType: "document", status });
      expect(await start(noUi)).toEqual({ open: false, count: 0 });
      expect(await start(fromDocument)).toEqual({ open: false, count: 0 });
    });

    it("starts closed in a project without the setting, also for a UI idea and a deleted idea", async () => {
      const ui = await w.newProposal([await w.newIdea({ includesUi: true })], { status });
      const deleted = await withDeletedIdea();
      await setStatus(deleted, status);
      await requireDesign(false);
      expect(await start(ui)).toEqual({ open: false, count: 0 });
      expect(await start(deleted)).toEqual({ open: false, count: 0 });
    });
  });

  it.each(DECIDED)("starts closed with nothing linked in status %s, even for a UI idea or a deleted idea", async (status) => {
    const ui = await w.newProposal([await w.newIdea({ includesUi: true })], { status });
    const deleted = await withDeletedIdea();
    await setStatus(deleted, status);
    const needed = vi.spyOn(designGate, "proposalNeedsDesign");
    expect(await start(ui)).toEqual({ open: false, count: 0 });
    expect(await start(deleted)).toEqual({ open: false, count: 0 });
    // Nothing to ask: the status alone decides.
    expect(needed).not.toHaveBeenCalled();
    needed.mockRestore();
  });

  describe("for a viewer who can't open every input idea that still exists", () => {
    /** A second member of the project, and a proposal with one idea that now sits in a project they are not in. */
    const withHiddenIdea = async (includesUi: boolean, more: string[] = []) => {
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
      const hidden = await w.newIdea({ includesUi });
      const proposal = await w.newProposal([hidden, ...more]);
      await db.idea.update({ where: { uuid: hidden }, data: { projectUuid: await w.newProject("elsewhere") } });
      return proposal;
    };

    it.each([true, false])("starts closed with 0 and nothing linked, whether or not the hidden idea includes UI (%s), without a log line", async (includesUi) => {
      const proposal = await withHiddenIdea(includesUi, [await w.newIdea({ includesUi: false })]);
      for (const status of UNDECIDED) {
        await setStatus(proposal, status);
        expect(await start(proposal, w.outsider)).toEqual({ open: false, count: 0 });
      }
      expect(warn).not.toHaveBeenCalled();
      // The person who sees every idea gets the table as written.
      expect(await start(proposal)).toEqual({ open: includesUi, count: 0 });
    });

    it("starts closed even when an idea they can see includes UI, as the waiver button is kept from them", async () => {
      const proposal = await withHiddenIdea(false, [await w.newIdea({ includesUi: true })]);
      expect(await start(proposal, w.outsider)).toEqual({ open: false, count: 0 });
      expect(await start(proposal)).toEqual({ open: true, count: 0 });
    });

    it("starts open with a design linked, and with only a deleted idea, like everybody else", async () => {
      const linked = await withHiddenIdea(true);
      await link(linked, "abc");
      expect(await start(linked, w.outsider)).toEqual({ open: true, count: 1 });

      // A deleted idea is not a hidden one: nobody can open it, and it still counts as needing a design.
      expect(await start(await withDeletedIdea(), w.outsider)).toEqual({ open: true, count: 0 });
    });

    it("gets the table as written once they can open every idea", async () => {
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
      const ui = await w.newProposal([await w.newIdea({ includesUi: true }), await w.newIdea({ includesUi: false })]);
      const noUi = await w.newProposal([await w.newIdea({ includesUi: false })]);
      expect(await start(ui, w.outsider)).toEqual({ open: true, count: 0 });
      expect(await start(noUi, w.outsider)).toEqual({ open: false, count: 0 });
    });
  });

  describe("when the number can't be read", () => {
    it("gives a viewer without design read no number and starts closed, whatever is linked or needed", async () => {
      const linked = await w.newProposal([await w.newIdea({ includesUi: true })]);
      await link(linked, FRAME);
      const needsOne = await w.newProposal([await w.newIdea({ includesUi: true })]);
      const everything = await adminAgent(w);
      const noDesignRead = { ...everything, permissions: everything.permissions.filter((permission) => !permission.startsWith("design:")) };
      const superAdmin = { type: "super_admin", companyUuid: w.companyUuid, actorUuid: "root" } as AuthContext;

      for (const viewer of [noDesignRead, superAdmin]) {
        await expect(links.listLinks({ ...viewer }, { proposalUuid: linked })).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await start(linked, viewer)).toEqual({ open: false, count: null });
        expect(await start(needsOne, viewer)).toEqual({ open: false, count: null });
      }
      // The same agent with design read gets what a person gets.
      expect(await start(linked, everything)).toEqual({ open: true, count: 1 });
      expect(await start(needsOne, everything)).toEqual({ open: true, count: 0 });
    });

    it("gives a viewer who can't open the proposal no number, as the links API refuses them", async () => {
      const proposal = await w.newProposal([await w.newIdea({ includesUi: true })]);
      await link(proposal, FRAME);
      await expect(links.listLinks({ ...w.outsider }, { proposalUuid: proposal })).rejects.toBeInstanceOf(ApiError);
      expect(await start(proposal, w.outsider)).toEqual({ open: false, count: null });
      // A refusal is expected, so it leaves no log line.
      expect(warn).not.toHaveBeenCalled();
    });

    it("starts closed without a number when the count fails, and does not ask whether a design is needed", async () => {
      const proposal = await w.newProposal([await w.newIdea({ includesUi: true })]);
      await link(proposal, FRAME);
      const count = vi.spyOn(links, "countLinks").mockRejectedValueOnce(new Error("database is down"));
      const needed = vi.spyOn(designGate, "proposalNeedsDesign");
      expect(await start(proposal)).toEqual({ open: false, count: null });
      expect(needed).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      count.mockRestore();
      needed.mockRestore();
      expect(await start(proposal)).toEqual({ open: true, count: 1 });
    });

    it("starts closed with its number when the design check fails, instead of failing the page", async () => {
      const proposal = await w.newProposal([await w.newIdea({ includesUi: true })]);
      const needed = vi.spyOn(designGate, "proposalNeedsDesign").mockRejectedValueOnce(new Error("database is down"));
      expect(await start(proposal)).toEqual({ open: false, count: 0 });
      expect(warn).toHaveBeenCalledTimes(1);
      needed.mockRestore();
      expect(await start(proposal)).toEqual({ open: true, count: 0 });
    });
  });

  it("counts the designs of this proposal only", async () => {
    const proposal = await w.newProposal([await w.newIdea({ includesUi: false })]);
    const other = await w.newProposal([await w.newIdea({ includesUi: false })]);
    await link(other, "abc");
    await link(other, FRAME);
    expect(await start(proposal)).toEqual({ open: false, count: 0 });
    expect(await links.countLinks({ ...w.person }, { proposalUuid: other })).toBe((await links.listLinks({ ...w.person }, { proposalUuid: other })).length);
    expect(await start(other)).toEqual({ open: true, count: 2 });
  });
});

describe("designsSectionStartsOpen: every row of the table", () => {
  it.each(EVERY_STATUS)("1 or more linked, status %s: open", (status) => {
    expect(designsSectionStartsOpen(1, status, false)).toBe(true);
    expect(designsSectionStartsOpen(3, status, true)).toBe(true);
  });
  it.each(UNDECIDED)("none linked, status %s: open only while a design is needed", (status) => {
    expect(designsSectionStartsOpen(0, status, true)).toBe(true);
    expect(designsSectionStartsOpen(0, status, false)).toBe(false);
  });
  it.each(DECIDED)("none linked, status %s: closed", (status) => {
    expect(designsSectionStartsOpen(0, status, true)).toBe(false);
    expect(designsSectionStartsOpen(0, status, false)).toBe(false);
  });
  it.each(EVERY_STATUS)("number unknown, status %s: closed", (status) => {
    expect(designsSectionStartsOpen(null, status, true)).toBe(false);
  });
});
