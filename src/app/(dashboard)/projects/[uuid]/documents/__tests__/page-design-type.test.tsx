// @vitest-environment jsdom
//
// The Documents page with designs as a document type: one card per proposal or document under "All", the previews under
// "Design". The page, the grid with both kinds of card, the list of designs and the design card are real, and so are the
// permission checks. The services, the "New Document" dialog and what a document card loads (presence, export, open
// questions) are stubbed.

import "@testing-library/jest-dom/vitest";
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../messages/en.json";
import ja from "../../../../../../../messages/ja.json";
import ko from "../../../../../../../messages/ko.json";
import zh from "../../../../../../../messages/zh.json";

// The cards write local times; the tests read them in UTC.
process.env.TZ = "UTC";

const mocks = vi.hoisted(() => ({
  pageAccess: vi.fn(),
  listDocuments: vi.fn(),
  listDesigns: vi.fn(),
  listSources: vi.fn(),
  authFetch: vi.fn(),
  refresh: vi.fn(),
  warn: vi.fn(),
  translator: { t: null as unknown },
}));

vi.mock("next-intl/server", () => ({ getTranslations: async () => mocks.translator.t }));
vi.mock("next/link", () => import("@/__test-utils__/next-link"));
vi.mock("../../access-guard", () => ({ requireProjectPageAccess: mocks.pageAccess }));
vi.mock("@/lib/logger", () => ({ default: { child: () => ({ warn: mocks.warn }) } }));
vi.mock("@/services/document.service", () => ({ listDocuments: mocks.listDocuments }));
vi.mock("@/services/design-plugins/project-designs.service", () => ({
  listProjectDesigns: mocks.listDesigns,
  listProjectDesignSources: mocks.listSources,
  PROJECT_DESIGNS_LIMIT: 500,
}));
vi.mock("../create-document-dialog", () => ({ CreateDocumentDialog: () => <button type="button">New Document</button> }));
vi.mock("@/components/ui/presence-indicator", () => ({
  PresenceIndicator: ({ children }: { children: React.ReactNode }) => <div data-testid="presence">{children}</div>,
}));
vi.mock("@/components/export-dropdown", () => ({ ExportDropdown: () => <button type="button">Export</button> }));
vi.mock("@/hooks/use-open-question-targets", () => ({ useOpenQuestionTargets: () => new Set<string>() }));
vi.mock("@/components/animated-empty-state", () => ({ AnimatedEmptyState: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
// What the design card would use to reach the design API.
vi.mock("@/lib/auth-client", () => ({ authFetch: mocks.authFetch }));
vi.mock("sonner", () => ({ toast: { success: () => {}, error: () => {} } }));

import { linkPush } from "@/__test-utils__/next-link";
import DocumentsPage from "../page";

const PROJECT = "00000000-0000-4000-8000-0000000000aa";
const BASE = `/projects/${PROJECT}/documents`;
const messages = { en, zh, ja, ko };

// Newest first, as the service returns them. "Checkout visual design" is a written document of the type "Design".
const DOCUMENTS = [
  { uuid: "doc-1", title: "PRD: Order export", type: "prd", version: 3, updatedAt: "2026-12-24T16:05:00.000Z" },
  { uuid: "doc-2", title: "Spec: CSV export format", type: "spec", version: 2, updatedAt: "2026-12-24T11:40:00.000Z" },
  { uuid: "doc-4", title: "Checkout visual design", type: "design", version: 4, updatedAt: "2026-12-23T16:18:00.000Z" },
  { uuid: "doc-3", title: "PRD: Saved filters", type: "prd", version: 1, updatedAt: "2026-12-22T09:25:00.000Z" },
];
/** What "All" and the other filters read: a proposal with two designs and a document with one. */
const SOURCES = {
  total: 3,
  newestOnly: false,
  sources: [
    { type: "proposal", uuid: "prop-1", title: "Order export: CSV and PDF downloads", count: 2, newestAt: "2026-12-24T15:20:00.000Z" },
    { type: "document", uuid: "doc-2", title: "Spec: CSV export format", count: 1, newestAt: "2026-12-23T11:34:00.000Z" },
  ],
};

const snapshot = (uuid: string, over: Record<string, unknown> = {}) => ({
  uuid, linkUuid: "l", trigger: "manual", pinned: false, createdAt: "2026-12-24T15:12:00.000Z", sourceRevision: "r", sourceSavedAt: "2026-12-24T15:12:00.000Z",
  createdByUuid: "u", error: null, imageMime: "image/png", imageUrl: `/api/design/snapshots/${uuid}/image`, imageReduced: false, ...over,
});
const design = (uuid: string, title: string, over: Record<string, unknown> = {}, alsoOnDocument: { uuid: string; title: string } | null = null) => ({
  link: {
    uuid, projectUuid: PROJECT, proposalUuid: null, documentUuid: null, providerId: "openpencil", externalId: `ext-${uuid}`, kind: "frame",
    url: null, title, createdByUuid: "u", createdAt: "2026-12-24T15:00:00.000Z", latestSnapshot: snapshot(`snap-${uuid}`), pinnedSnapshot: null, ...over,
  },
  providerName: "OpenPencil",
  alsoOnDocument,
});
/** What "Design" reads: the same two groups, with their links. One design of the proposal is also on a document. */
const DESIGNS = {
  total: 3,
  newestOnly: false,
  groups: [
    { type: "proposal", uuid: "prop-1", title: "Order export: CSV and PDF downloads", designs: [
      design("l1", "Export dialog", { proposalUuid: "prop-1", documentUuid: "doc-4" }, { uuid: "doc-4", title: "Checkout visual design" }),
      design("l2", "Orders list with the Export button", { proposalUuid: "prop-1" }),
    ] },
    { type: "document", uuid: "doc-2", title: "Spec: CSV export format", designs: [
      design("l3", "Export file layouts", { documentUuid: "doc-2", kind: "file", latestSnapshot: null }),
    ] },
  ],
};
const NO_DESIGNS = { total: 0, newestOnly: false };

// A person who is a designer and an editor of the project may open a design in the editor.
const designer = { type: "user", companyUuid: "company", actorUuid: "viewer", designer: true };
const reader = { ...designer, designer: false };
// The one kind of caller that holds no design permission at all.
const noDesignRead = { type: "super_admin", companyUuid: "company", actorUuid: "root" };

interface Visit {
  search?: { type?: string; tab?: string };
  auth?: Record<string, unknown>;
  accessLevel?: "viewer" | "editor" | "admin";
  locale?: keyof typeof messages;
}
/** The page as the server builds it for this visit. */
async function page({ search = {}, auth = designer, accessLevel = "editor", locale = "en" }: Visit = {}) {
  mocks.translator.t = createTranslator({ locale, messages: messages[locale] });
  mocks.pageAccess.mockResolvedValue({ auth, project: { uuid: PROJECT }, accessLevel });
  return (
    <NextIntlClientProvider locale={locale} messages={messages[locale]} timeZone="UTC">
      {await DocumentsPage({ params: Promise.resolve({ uuid: PROJECT }), searchParams: Promise.resolve(search) })}
    </NextIntlClientProvider>
  );
}
const visit = async (v: Visit = {}) => render(await page(v));
const DESIGN = { search: { type: "design" } };

/** The filter row: each filter's text and address, from the left. */
const filterRow = () => screen.getByRole("link", { name: /^All/ }).parentElement!;
const filters = () => within(filterRow()).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]);
const filterNames = () => filters().map(([name]) => name);
const chosen = () => within(filterRow()).getAllByRole("link").filter((link) => link.hasAttribute("aria-current")).map((link) => link.textContent);
const cards = () => Array.from(document.querySelectorAll<HTMLElement>(".grid [data-slot=card]"));
/** The grid as it reads: the title of each card from the top, a design card with its kind in front. */
const grid = () => cards().map((card) => (card.closest("[data-testid=designs-card]") ? `${card.querySelector("span")!.textContent}: ` : "") + card.querySelector("h3")!.textContent);
const designCards = () => screen.getAllByTestId("designs-card");
const groups = () => screen.getAllByTestId("design-group");
const failed = () => screen.getByTestId("designs-load-failed");
const empty = () => screen.queryByText("No documents yet");
const follows = (first: Element, second: Element) => !!(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
const away = () => new Error("database is away");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listDocuments.mockResolvedValue({ documents: DOCUMENTS, total: DOCUMENTS.length });
  mocks.listDesigns.mockResolvedValue(DESIGNS);
  mocks.listSources.mockResolvedValue(SOURCES);
  mocks.authFetch.mockRejectedValue(new Error("no request is expected"));
});
afterEach(cleanup);

describe("Documents page: designs as a document type", () => {
  describe("the filter row", () => {
    it("counts the linked designs under \"Design\" and under \"All\", and keeps every address", async () => {
      await visit();
      // 4 documents and 3 designs. "Design" is the written document of that type and the 3 designs.
      expect(filters()).toEqual([
        ["All (7)", BASE], ["PRD (2)", `${BASE}?type=prd`], ["Spec (1)", `${BASE}?type=spec`], ["Design (4)", `${BASE}?type=design`],
      ]);
      expect(chosen()).toEqual(["All (7)"]);
      expect(screen.getByRole("button", { name: "New Document" })).toBeInTheDocument();
      expect(mocks.listDocuments).toHaveBeenCalledWith({ companyUuid: "company", projectUuid: PROJECT, skip: 0, take: 1000 });
    });

    it("has no tabs, and an address of the old Designs tab opens \"All\"", async () => {
      await visit({ search: { tab: "designs" } });
      expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
      expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
      expect(chosen()).toEqual(["All (7)"]);
      expect(screen.queryByTestId("design-group")).not.toBeInTheDocument();
    });

    it.each([["prd", "PRD (2)"], ["spec", "Spec (1)"], ["design", "Design (4)"]])("marks only the chosen filter for the address ?type=%s", async (type, name) => {
      await visit({ search: { type } });
      expect(chosen()).toEqual([name]);
      // The numbers are the same under every filter.
      expect(filterNames()).toEqual(["All (7)", "PRD (2)", "Spec (1)", "Design (4)"]);
    });

    it("shows \"Design\" for linked designs alone, and for a written document alone", async () => {
      mocks.listDocuments.mockResolvedValue({ documents: DOCUMENTS.filter((doc) => doc.type !== "design"), total: 3 });
      await visit();
      expect(filterNames()).toEqual(["All (6)", "PRD (2)", "Spec (1)", "Design (3)"]);
      cleanup();

      mocks.listDocuments.mockResolvedValue({ documents: DOCUMENTS, total: 4 });
      mocks.listSources.mockResolvedValue({ ...NO_DESIGNS, sources: [] });
      await visit();
      expect(filterNames()).toEqual(["All (4)", "PRD (2)", "Spec (1)", "Design (1)"]);
    });

    it("has no \"Design\" in a project without designs and without such a document", async () => {
      mocks.listDocuments.mockResolvedValue({ documents: DOCUMENTS.filter((doc) => doc.type !== "design"), total: 3 });
      mocks.listSources.mockResolvedValue({ ...NO_DESIGNS, sources: [] });
      await visit();
      expect(filterNames()).toEqual(["All (3)", "PRD (2)", "Spec (1)"]);
      expect(grid()).toEqual(["PRD: Order export", "Spec: CSV export format", "PRD: Saved filters"]);
    });

    it("takes the focus with the Tab key and opens with Enter, and focus alone opens nothing", async () => {
      const user = userEvent.setup();
      await visit();
      // A link opens when it is clicked, by the mouse or by Enter. jsdom does not navigate, so the stand-in link records it.
      const opened = () => linkPush.mock.calls.map(([href]) => href);
      const design = screen.getByRole("link", { name: "Design (4)" });

      design.focus();
      expect(opened()).toEqual([]);
      await user.keyboard("{Enter}");
      expect(opened()).toEqual([`${BASE}?type=design`]);
      // Each filter is one stop: a link, with no button inside it.
      expect(within(filterRow()).queryByRole("button")).not.toBeInTheDocument();
      await user.tab({ shift: true });
      expect(screen.getByRole("link", { name: "Spec (1)" })).toHaveFocus();
      await user.tab();
      expect(design).toHaveFocus();
      // The next stop after the filter row is the first card.
      await user.tab();
      expect(document.activeElement?.closest("[data-slot=card]")).toHaveTextContent("PRD: Order export");
    });
  });

  describe("under \"All\"", () => {
    it("has one card for each proposal or document with designs, sorted with the documents by date", async () => {
      await visit();
      // The proposal's newest link is from the 24th at 15:20, the document's from the 23rd at 11:34.
      expect(grid()).toEqual([
        "PRD: Order export",
        "Proposal: Order export: CSV and PDF downloads",
        "Spec: CSV export format",
        "Checkout visual design",
        "Document: Spec: CSV export format",
        "PRD: Saved filters",
      ]);
      expect(mocks.listSources).toHaveBeenCalledTimes(1);
      expect(mocks.listSources).toHaveBeenCalledWith(designer, PROJECT);
      // The previews are not read, and not drawn.
      expect(mocks.listDesigns).not.toHaveBeenCalled();
      expect(screen.queryByTestId("design-group")).not.toBeInTheDocument();
      expect(screen.queryByTestId("design-link")).not.toBeInTheDocument();
    });

    it("puts a design card after a document of the same moment", async () => {
      mocks.listSources.mockResolvedValue({ ...SOURCES, sources: [{ ...SOURCES.sources[0], newestAt: DOCUMENTS[0].updatedAt }] });
      await visit();
      expect(grid().slice(0, 2)).toEqual(["PRD: Order export", "Proposal: Order export: CSV and PDF downloads"]);
    });

    it("shows on a design card the kind, the title, the number of designs, the date of the newest link and the \"Design\" badge", async () => {
      await visit();
      const [proposal, ofDocument] = designCards();
      expect(proposal).toHaveTextContent(/^ProposalOrder export: CSV and PDF downloads2 designs · Added 2026-12-24 15:20Design$/);
      expect(ofDocument).toHaveTextContent(/^DocumentSpec: CSV export format1 design · Added 2026-12-23 11:34Design$/);
      expect(within(proposal).getByRole("heading", { level: 3 })).toHaveTextContent("Order export: CSV and PDF downloads");
      // The same badge as the written document of the type "Design".
      const badge = within(proposal).getByText("Design");
      const written = cards().find((card) => card.textContent!.startsWith("Checkout visual design"))!;
      expect(badge.className).toBe(within(written).getByText("Design").className);
    });

    it("leaves out of a design card what only a document has: version, export, presence", async () => {
      await visit();
      for (const card of designCards()) {
        expect(card).not.toHaveTextContent(/v\d/);
        expect(within(card).queryByRole("button")).not.toBeInTheDocument();
        expect(card.closest("[data-testid=presence]")).toBeNull();
      }
      // Document cards keep all three.
      const document = cards()[0];
      expect(document).toHaveTextContent("v3·Updated 2026-12-24 16:05");
      expect(within(document).getByRole("button", { name: "Export" })).toBeInTheDocument();
      expect(document.closest("[data-testid=presence]")).not.toBeNull();
      expect(screen.getAllByRole("button", { name: "Export" })).toHaveLength(4);
    });

    it("makes each design card one link, which opens \"Design\" at its group", async () => {
      const user = userEvent.setup();
      await visit();
      const [proposal, ofDocument] = designCards();
      expect(proposal.tagName).toBe("A");
      expect(proposal).toHaveAttribute("href", `${BASE}?type=design#designs-proposal-prop-1`);
      expect(ofDocument).toHaveAttribute("href", `${BASE}?type=design#designs-document-doc-2`);
      // A screen reader reads the card's text as the link's name.
      expect(screen.getByRole("link", { name: "Proposal Order export: CSV and PDF downloads 2 designs · Added 2026-12-24 15:20 Design" })).toBe(proposal);
      expect(within(proposal).queryByRole("link")).not.toBeInTheDocument();

      // The Tab key reaches it after the document before it, and Enter opens it.
      screen.getByRole("link", { name: /^PRD: Order export/ }).focus();
      await user.tab();
      expect(screen.getAllByRole("button", { name: "Export" })[0]).toHaveFocus();
      await user.tab();
      expect(proposal).toHaveFocus();
      expect(linkPush).not.toHaveBeenCalled();
      await user.keyboard("{Enter}");
      expect(linkPush.mock.calls).toEqual([[`${BASE}?type=design#designs-proposal-prop-1`]]);

      // That address is the "Design" filter, and the group there has the id the card points at.
      cleanup();
      await visit(DESIGN);
      expect(document.getElementById("designs-proposal-prop-1")).toBe(groups()[0]);
      expect(document.getElementById("designs-document-doc-2")).toBe(groups()[1]);
    });
  });

  describe.each(["prd", "spec", "note", "unknown"])("under the filter %s", (type) => {
    it("shows the documents of that type only, without design cards or previews", async () => {
      await visit({ search: { type } });
      expect(grid()).toEqual(DOCUMENTS.filter((doc) => doc.type === type).map((doc) => doc.title));
      expect(screen.queryByTestId("designs-card")).not.toBeInTheDocument();
      expect(screen.queryByTestId("design-group")).not.toBeInTheDocument();
      // A type without documents says so, as before.
      if (type === "note" || type === "unknown") expect(empty()).toBeInTheDocument();
      else expect(empty()).not.toBeInTheDocument();
      // Only the number of designs is used, for the filter row.
      expect(filterNames()).toEqual(["All (7)", "PRD (2)", "Spec (1)", "Design (4)"]);
      expect(mocks.listDesigns).not.toHaveBeenCalled();
    });
  });

  describe("under \"Design\"", () => {
    it("shows the written documents of that type first, then the groups, and reads the previews", async () => {
      await visit(DESIGN);
      expect(grid()).toEqual(["Checkout visual design"]);
      expect(groups()).toHaveLength(2);
      expect(follows(cards()[0], groups()[0])).toBe(true);
      expect(screen.queryByTestId("designs-card")).not.toBeInTheDocument();
      expect(empty()).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "New Document" })).toBeInTheDocument();

      expect(mocks.listDesigns).toHaveBeenCalledTimes(1);
      expect(mocks.listDesigns).toHaveBeenCalledWith(designer, PROJECT);
      expect(mocks.listSources).not.toHaveBeenCalled();
    });

    it("scrolls to the group of the address when the page has just loaded, as after a reload", async () => {
      // A browser page that has just loaded: the page and what it draws are read anew.
      vi.resetModules();
      const { default: LoadedPage } = await import("../page");
      const scrolled: string[] = [];
      // jsdom has no layout, so it has no scrollIntoView.
      Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this.id); };
      window.history.replaceState(null, "", `${BASE}?type=design#designs-document-doc-2`);
      try {
        mocks.pageAccess.mockResolvedValue({ auth: designer, project: { uuid: PROJECT }, accessLevel: "editor" });
        mocks.translator.t = createTranslator({ locale: "en", messages: en });
        render(
          <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
            {await LoadedPage({ params: Promise.resolve({ uuid: PROJECT }), searchParams: Promise.resolve({ type: "design" }) })}
          </NextIntlClientProvider>,
        );
        expect(scrolled).toEqual(["designs-document-doc-2"]);
        expect(document.getElementById(scrolled[0])).toBe(groups()[1]);
      } finally {
        window.history.replaceState(null, "", "/");
      }
    });

    it("shows the groups alone when no document has that type, and the documents alone when nothing is linked", async () => {
      mocks.listDocuments.mockResolvedValue({ documents: DOCUMENTS.filter((doc) => doc.type !== "design"), total: 3 });
      await visit(DESIGN);
      expect(grid()).toEqual([]);
      expect(groups()).toHaveLength(2);
      expect(empty()).not.toBeInTheDocument();
      expect(chosen()).toEqual(["Design (3)"]);
      cleanup();

      mocks.listDocuments.mockResolvedValue({ documents: DOCUMENTS, total: 4 });
      mocks.listDesigns.mockResolvedValue({ ...NO_DESIGNS, groups: [] });
      await visit(DESIGN);
      expect(grid()).toEqual(["Checkout visual design"]);
      expect(screen.queryByTestId("design-group")).not.toBeInTheDocument();
      expect(chosen()).toEqual(["Design (1)"]);
    });

    it("says \"No documents yet\", as other types do, when there is neither", async () => {
      mocks.listDocuments.mockResolvedValue({ documents: DOCUMENTS.filter((doc) => doc.type !== "design"), total: 3 });
      mocks.listDesigns.mockResolvedValue({ ...NO_DESIGNS, groups: [] });
      await visit(DESIGN);
      expect(empty()).toBeInTheDocument();
      expect(filterNames()).toEqual(["All (3)", "PRD (2)", "Spec (1)"]);
    });

    it("draws each group with its kind, its title as a link to the proposal or document, and its number of designs", async () => {
      await visit(DESIGN);
      const [proposal, document] = groups();

      const proposalHeading = within(proposal).getByRole("heading", { level: 2 });
      expect(proposalHeading).toHaveTextContent(/^ProposalOrder export: CSV and PDF downloads$/);
      expect(within(proposalHeading).getByRole("link", { name: "Order export: CSV and PDF downloads" })).toHaveAttribute("href", `/projects/${PROJECT}/proposals/prop-1`);
      expect(within(proposal).getByText("2 designs")).toBeInTheDocument();
      expect(within(proposal).getAllByTestId("design-link").map((card) => card.querySelector("p")!.textContent)).toEqual(["Export dialog", "Orders list with the Export button"]);

      const documentHeading = within(document).getByRole("heading", { level: 2 });
      expect(documentHeading).toHaveTextContent(/^DocumentSpec: CSV export format$/);
      expect(within(documentHeading).getByRole("link", { name: "Spec: CSV export format" })).toHaveAttribute("href", `${BASE}/doc-2`);
      expect(within(document).getByText("1 design")).toBeInTheDocument();
      expect(within(document).getAllByTestId("design-link")).toHaveLength(1);
    });

    it("names the document of a design that is also on a document, as a link to that document", async () => {
      await visit(DESIGN);
      const notes = screen.getAllByTestId("also-on-document");
      // Only the one design that has both.
      expect(notes).toHaveLength(1);
      const [first] = within(groups()[0]).getAllByTestId("design-link");
      expect(first).toContainElement(notes[0]);
      expect(notes[0]).toHaveTextContent(/^Also on document: Checkout visual design$/);
      expect(within(notes[0]).getByRole("link", { name: "Checkout visual design" })).toHaveAttribute("href", `${BASE}/doc-4`);
    });

    it("shows each design as on the proposal page: tool and kind, the stored picture or \"No preview yet\", and the save time", async () => {
      await visit(DESIGN);
      const [first, , third] = screen.getAllByTestId("design-link");
      expect(within(first).getByText("OpenPencil · frame")).toBeInTheDocument();
      expect(within(first).getByRole("img", { name: "Latest snapshot of Export dialog" })).toHaveAttribute("src", "/api/design/snapshots/snap-l1/image");
      expect(within(first).getByText(/^Design saved Dec 24, 2026/)).toBeInTheDocument();
      expect(within(third).getByText("OpenPencil · file")).toBeInTheDocument();
      expect(within(third).getByTestId("design-placeholder")).toHaveTextContent("No preview yet");
      // A frame's "snapshots only" note says nothing here, where every design is a picture.
      expect(screen.queryByText(en.designLinks.embedReasons.frame)).not.toBeInTheDocument();
    });

    it("contacts no design tool and starts no session, and loads its pictures lazily", async () => {
      await visit(DESIGN);
      // Let any effect that would ask for a preview or a session run.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(mocks.authFetch).not.toHaveBeenCalled();
      expect(document.querySelector("iframe")).toBeNull();
      const pictures = screen.getAllByRole("img");
      expect(pictures).toHaveLength(2);
      for (const picture of pictures) expect(picture).toHaveAttribute("loading", "lazy");
    });

    it("offers \"Open in editor\" as the only button on a design, and only to someone who may change designs", async () => {
      const designButtons = () => screen.getAllByTestId("design-link").flatMap((card) => within(card).queryAllByRole("button"));
      await visit(DESIGN);
      expect(designButtons().map((button) => button.textContent)).toEqual(["Open in editor", "Open in editor", "Open in editor"]);
      // The groups hold no other button either.
      for (const group of groups()) expect(within(group).getAllByRole("button")).toHaveLength(within(group).getAllByTestId("design-link").length);
      cleanup();

      // A designer who can only view the project, and an editor who is not a designer: the same rows without the button.
      for (const viewer of [{ auth: designer, accessLevel: "viewer" as const }, { auth: reader, accessLevel: "editor" as const }]) {
        await visit({ ...DESIGN, ...viewer });
        expect(screen.getAllByTestId("design-link")).toHaveLength(3);
        for (const group of groups()) expect(within(group).queryByRole("button")).not.toBeInTheDocument();
        // The group titles are still links.
        expect(within(groups()[0]).getByRole("link", { name: "Order export: CSV and PDF downloads" })).toBeInTheDocument();
        cleanup();
      }
    });

    it("opens the editor through a session only when the button is pressed", async () => {
      const opened = { opener: {} as unknown, location: { href: "" }, close: vi.fn() };
      const open = vi.spyOn(window, "open").mockReturnValue(opened as unknown as Window);
      mocks.authFetch.mockResolvedValue(new Response(JSON.stringify({ success: true, data: { editorUrl: "https://design.example/file/1/edit", embedUrl: null } }), { status: 200 }));
      const user = userEvent.setup();
      await visit(DESIGN);
      expect(mocks.authFetch).not.toHaveBeenCalled();

      await user.click(within(screen.getAllByTestId("design-link")[1]).getByRole("button", { name: "Open in editor" }));
      expect(mocks.authFetch).toHaveBeenCalledTimes(1);
      expect(mocks.authFetch.mock.calls[0][0]).toBe("/api/design/links/l2/session");
      expect(mocks.authFetch.mock.calls[0][1]).toMatchObject({ method: "POST" });
      expect(opened.location.href).toBe("https://design.example/file/1/edit");
      open.mockRestore();
    });
  });

  describe("with more designs than the page uses", () => {
    // 612 links in the project. The page has the newest 500, and the numbers in the filter row are still the full ones.
    const cut = { total: 612, newestOnly: true };

    it("says so under \"All\", directly under the filter row, and keeps the full numbers", async () => {
      mocks.listSources.mockResolvedValue({ ...SOURCES, ...cut });
      await visit();
      expect(filterNames()).toEqual(["All (616)", "PRD (2)", "Spec (1)", "Design (613)"]);
      const line = screen.getByTestId("designs-newest-only");
      expect(line).toHaveTextContent(/^Showing the 500 newest of 612 designs\.$/);
      expect(follows(filterRow(), line)).toBe(true);
      expect(follows(line, cards()[0])).toBe(true);
      // A card counts its designs among those 500.
      expect(designCards()[0]).toHaveTextContent("2 designs");
    });

    it("says so under \"Design\", above the written documents", async () => {
      mocks.listDesigns.mockResolvedValue({ ...DESIGNS, ...cut });
      await visit(DESIGN);
      expect(filterNames()).toEqual(["All (616)", "PRD (2)", "Spec (1)", "Design (613)"]);
      const line = screen.getByTestId("designs-newest-only");
      expect(line).toHaveTextContent(/^Showing the 500 newest of 612 designs\.$/);
      expect(follows(filterRow(), line)).toBe(true);
      expect(follows(line, cards()[0])).toBe(true);
      expect(within(groups()[0]).getByText("2 designs")).toBeInTheDocument();
    });

    it("does not say so under another filter", async () => {
      mocks.listSources.mockResolvedValue({ ...SOURCES, ...cut });
      await visit({ search: { type: "prd" } });
      expect(filterNames()).toEqual(["All (616)", "PRD (2)", "Spec (1)", "Design (613)"]);
      expect(screen.queryByTestId("designs-newest-only")).not.toBeInTheDocument();
    });

    it.each([{}, { type: "design" }])("has no such line when nothing was cut, also at exactly 500 or with a link that can't be listed, for %o", async (search) => {
      // 500 links, of which the lists hold 3: counted, but not cut at the limit.
      mocks.listSources.mockResolvedValue({ ...SOURCES, total: 500 });
      mocks.listDesigns.mockResolvedValue({ ...DESIGNS, total: 500 });
      await visit({ search });
      expect(screen.queryByTestId("designs-newest-only")).not.toBeInTheDocument();
      expect(filterNames()).toContain("Design (501)");
    });
  });

  describe("when the designs can't be read", () => {
    beforeEach(() => {
      mocks.listSources.mockRejectedValue(away());
      mocks.listDesigns.mockRejectedValue(away());
    });

    it("still shows the documents under \"All\", says so with \"Retry\" under the filter row, and has no number on \"All\" and \"Design\"", async () => {
      await visit();
      expect(filters()).toEqual([["All", BASE], ["PRD (2)", `${BASE}?type=prd`], ["Spec (1)", `${BASE}?type=spec`], ["Design", `${BASE}?type=design`]]);
      expect(chosen()).toEqual(["All"]);
      expect(failed()).toHaveTextContent(/^The designs could not be loaded\.Retry$/);
      expect(within(failed()).getByRole("button", { name: "Retry" })).toBeInTheDocument();
      expect(follows(filterRow(), failed())).toBe(true);
      expect(follows(failed(), cards()[0])).toBe(true);
      expect(grid()).toEqual(DOCUMENTS.map((doc) => doc.title));
      expect(screen.getByRole("button", { name: "New Document" })).toBeInTheDocument();
      expect(mocks.warn).toHaveBeenCalledTimes(1);
      expect(mocks.warn.mock.calls[0][0]).toMatchObject({ projectUuid: PROJECT });
    });

    it("shows the line and the written documents under \"Design\", without previews", async () => {
      await visit(DESIGN);
      expect(filterNames()).toEqual(["All", "PRD (2)", "Spec (1)", "Design"]);
      expect(chosen()).toEqual(["Design"]);
      expect(follows(filterRow(), failed())).toBe(true);
      expect(grid()).toEqual(["Checkout visual design"]);
      expect(screen.queryByTestId("design-group")).not.toBeInTheDocument();
      expect(mocks.warn).toHaveBeenCalledTimes(1);
    });

    it.each([{}, { type: "design" }])("keeps \"Design\" in the filter row and does not say \"No documents yet\" when it has no document to show, for %o", async (search) => {
      mocks.listDocuments.mockResolvedValue({ documents: [], total: 0 });
      await visit({ search });
      expect(filterNames()).toEqual(["All", "Design"]);
      expect(failed()).toBeInTheDocument();
      expect(empty()).not.toBeInTheDocument();
      expect(grid()).toEqual([]);
    });

    it("leaves the other filters as they are, without the line", async () => {
      await visit({ search: { type: "prd" } });
      expect(filterNames()).toEqual(["All", "PRD (2)", "Spec (1)", "Design"]);
      expect(grid()).toEqual(["PRD: Order export", "PRD: Saved filters"]);
      expect(screen.queryByTestId("designs-load-failed")).not.toBeInTheDocument();
      cleanup();
      // A type without documents still says so there: designs would not show under it anyway.
      await visit({ search: { type: "note" } });
      expect(empty()).toBeInTheDocument();
    });

    it.each([[{}, 1, 0], [{ type: "design" }, 0, 2]] as const)("reads the designs again on \"Retry\", and shows them once they can be read, for %o", async (search, cardCount, groupCount) => {
      // Only the form this filter reads fails once. A "once" left unused would fail a later test.
      if ("type" in search) mocks.listDesigns.mockReset().mockRejectedValueOnce(away()).mockResolvedValue(DESIGNS);
      else mocks.listSources.mockReset().mockRejectedValueOnce(away()).mockResolvedValue({ ...SOURCES, sources: SOURCES.sources.slice(0, 1) });
      const user = userEvent.setup();
      const view = await visit({ search });
      const read = () => ("type" in search ? mocks.listDesigns : mocks.listSources).mock.calls.length;
      expect(read()).toBe(1);
      // What the router's refresh does: the server builds the page again.
      mocks.refresh.mockImplementation(async () => view.rerender(await page({ search })));

      await user.click(screen.getByRole("button", { name: "Retry" }));
      expect(mocks.refresh).toHaveBeenCalledTimes(1);
      expect(await screen.findByRole("link", { name: "Design (4)" })).toBeInTheDocument();
      expect(read()).toBe(2);
      expect(screen.queryByTestId("designs-load-failed")).not.toBeInTheDocument();
      expect(screen.queryAllByTestId("designs-card")).toHaveLength(cardCount);
      expect(screen.queryAllByTestId("design-group")).toHaveLength(groupCount);
    });
  });

  describe("a viewer without design read permission", () => {
    it.each([{}, { type: "prd" }, { type: "design" }])("sees documents only, with numbers that count documents only, for the address %o", async (search) => {
      await visit({ search, auth: noDesignRead });
      expect(filterNames()).toEqual(["All (4)", "PRD (2)", "Spec (1)", "Design (1)"]);
      expect(grid()).toEqual(DOCUMENTS.filter((doc) => !search.type || doc.type === search.type).map((doc) => doc.title));
      expect(screen.queryByTestId("designs-card")).not.toBeInTheDocument();
      expect(screen.queryByTestId("design-group")).not.toBeInTheDocument();
      expect(screen.queryByTestId("designs-load-failed")).not.toBeInTheDocument();
      // Neither form of the designs is asked for.
      expect(mocks.listDesigns).not.toHaveBeenCalled();
      expect(mocks.listSources).not.toHaveBeenCalled();
      expect(mocks.warn).not.toHaveBeenCalled();
    });
  });

  describe.each(["zh", "ja", "ko"] as const)("in %s", (locale) => {
    const text = messages[locale].documents;
    const english = Object.values(en.documents.designs).map((value) => value.split("{")[0].split("<")[0].trim()).filter(Boolean);

    it("has its own text on a design card and for the line for more than 500", async () => {
      mocks.listSources.mockResolvedValue({ ...SOURCES, total: 612, newestOnly: true });
      await visit({ locale });
      const [proposal, ofDocument] = designCards();
      expect(proposal).toHaveTextContent(text.designs.proposal);
      expect(ofDocument).toHaveTextContent(text.designs.document);
      expect(proposal).toHaveTextContent(text.designs.added.replace("{date}", "2026-12-24 15:20"));
      expect(proposal).toHaveTextContent(text.designs.designCount.replace("{count}", "2"));
      expect(proposal).toHaveTextContent(text.typeDesign);
      expect(screen.getByTestId("designs-newest-only")).toHaveTextContent(text.designs.showingNewest.replace("{total}", "612").replace("{shown}", "500"));
      // No English is left over, and no key shows through.
      for (const part of [proposal, ofDocument, screen.getByTestId("designs-newest-only")]) {
        for (const words of english) expect(part).not.toHaveTextContent(words);
        expect(part).not.toHaveTextContent("documents.");
      }
      for (const value of Object.values(text.designs)) expect(Object.values(en.documents.designs)).not.toContain(value);
    });

    it("has its own text for the groups and the note under \"Design\"", async () => {
      await visit({ ...DESIGN, locale });
      expect(within(groups()[0]).getByRole("heading", { level: 2 })).toHaveTextContent(text.designs.proposal);
      expect(within(groups()[1]).getByRole("heading", { level: 2 })).toHaveTextContent(text.designs.document);
      expect(screen.getByTestId("also-on-document")).toHaveTextContent(text.designs.alsoOnDocument.replace("<link>{title}</link>", "Checkout visual design"));
      expect(within(groups()[0]).getByText(text.designs.designCount.replace("{count}", "2"))).toBeInTheDocument();
      for (const group of groups()) for (const words of english) expect(within(group).getByRole("heading", { level: 2 })).not.toHaveTextContent(words);
    });

    it("has its own text for designs that can't be read", async () => {
      mocks.listSources.mockRejectedValue(away());
      await visit({ locale });
      expect(failed()).toHaveTextContent(text.designs.loadFailed);
      expect(within(failed()).getByRole("button", { name: messages[locale].designLinks.retry })).toBeInTheDocument();
      expect(failed()).not.toHaveTextContent(en.documents.designs.loadFailed);
    });
  });
});
