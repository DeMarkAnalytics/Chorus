// @vitest-environment jsdom
//
// The Documents page with its two tabs, Documents and Designs. The page, the tabs, the list of designs and the design
// card are real, and so are the permission checks. The services, the document grid and the "New Document" dialog are stubbed.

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

const mocks = vi.hoisted(() => ({
  pageAccess: vi.fn(),
  listDocuments: vi.fn(),
  listDesigns: vi.fn(),
  countDesigns: vi.fn(),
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
vi.mock("@/services/design-plugins/project-designs.service", () => ({ listProjectDesigns: mocks.listDesigns, countProjectDesigns: mocks.countDesigns }));
vi.mock("../create-document-dialog", () => ({ CreateDocumentDialog: () => <button type="button">New Document</button> }));
vi.mock("../document-grid", () => ({
  DocumentGrid: ({ documents }: { documents: { uuid: string; title: string }[] }) => (
    <ul data-testid="document-grid">{documents.map((doc) => <li key={doc.uuid}>{doc.title}</li>)}</ul>
  ),
}));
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

const DOCUMENTS = [
  { uuid: "doc-1", title: "PRD: Order export", type: "prd", version: 3, updatedAt: "2026-12-24T15:02:00.000Z" },
  { uuid: "doc-2", title: "Spec: CSV export format", type: "spec", version: 2, updatedAt: "2026-12-24T11:40:00.000Z" },
  { uuid: "doc-3", title: "PRD: Saved filters", type: "prd", version: 1, updatedAt: "2026-12-22T09:25:00.000Z" },
];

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
/** Two groups: a proposal with two designs, one of them also on a document, and a document with one. */
const DESIGNS = {
  total: 3,
  newestOnly: false,
  groups: [
    { type: "proposal", uuid: "prop-1", title: "Order export: CSV and PDF downloads", designs: [
      design("l1", "Export dialog", { proposalUuid: "prop-1", documentUuid: "doc-9" }, { uuid: "doc-9", title: "Checkout visual design" }),
      design("l2", "Orders list with the Export button", { proposalUuid: "prop-1" }),
    ] },
    { type: "document", uuid: "doc-2", title: "Spec: CSV export format", designs: [
      design("l3", "Export file layouts", { documentUuid: "doc-2", kind: "file", latestSnapshot: null }),
    ] },
  ],
};

// A person who is a designer and an editor of the project may open a design in the editor.
const designer = { type: "user", companyUuid: "company", actorUuid: "viewer", designer: true };
const reader = { ...designer, designer: false };
// The one kind of caller that holds no design permission at all.
const noDesignRead = { type: "super_admin", companyUuid: "company", actorUuid: "root" };

interface Visit {
  search?: { tab?: string; type?: string };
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

const nav = () => screen.getByRole("navigation", { name: "Documents and designs" });
const tab = (name: RegExp) => within(nav()).getByRole("link", { name });
const documentsTab = () => tab(/^Documents/);
const designsTab = () => tab(/^Designs/);
const groups = () => screen.getAllByTestId("design-group");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listDocuments.mockImplementation(async ({ take }: { take: number }) => ({ documents: DOCUMENTS.slice(0, take), total: DOCUMENTS.length }));
  mocks.listDesigns.mockResolvedValue(DESIGNS);
  mocks.countDesigns.mockResolvedValue(3);
  mocks.authFetch.mockRejectedValue(new Error("no request is expected"));
});
afterEach(cleanup);

describe("Documents page: the Documents and Designs tabs", () => {
  describe("Documents tab", () => {
    it("opens first, with both tabs and their numbers, and reads the number of designs only", async () => {
      await visit();
      expect(documentsTab()).toHaveTextContent(/^Documents3$/);
      expect(designsTab()).toHaveTextContent(/^Designs3$/);
      expect(documentsTab()).toHaveAttribute("aria-current", "page");
      expect(designsTab()).not.toHaveAttribute("aria-current");
      expect(within(screen.getByTestId("document-grid")).getAllByRole("listitem")).toHaveLength(3);
      expect(screen.getByRole("button", { name: "New Document" })).toBeInTheDocument();

      expect(mocks.countDesigns).toHaveBeenCalledTimes(1);
      expect(mocks.countDesigns).toHaveBeenCalledWith(designer, PROJECT);
      expect(mocks.listDesigns).not.toHaveBeenCalled();
      expect(screen.queryByTestId("design-group")).not.toBeInTheDocument();
    });

    it("keeps the type filter and its addresses as they were", async () => {
      await visit({ search: { type: "prd" } });
      // The filter still filters, and its buttons still link to the same addresses.
      expect(within(screen.getByTestId("document-grid")).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["PRD: Order export", "PRD: Saved filters"]);
      const filter = screen.getByRole("link", { name: "All (3)" }).parentElement!;
      expect(within(filter).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
        ["All (3)", BASE], ["PRD (2)", `${BASE}?type=prd`], ["Spec (1)", `${BASE}?type=spec`],
      ]);
      // The tabs sit above the filter, and Documents is the open one.
      expect(nav().compareDocumentPosition(filter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(documentsTab()).toHaveAttribute("aria-current", "page");
      expect(mocks.listDocuments).toHaveBeenCalledWith({ companyUuid: "company", projectUuid: PROJECT, skip: 0, take: 1000 });
    });

    it.each([{ tab: "documents" }, { tab: "design" }, { tab: "DESIGNS" }, { tab: "" }, { tab: "tasks", type: "spec" }])("opens for the address %o", async (search) => {
      await visit({ search });
      expect(documentsTab()).toHaveAttribute("aria-current", "page");
      expect(designsTab()).not.toHaveAttribute("aria-current");
      expect(screen.getByTestId("document-grid")).toBeInTheDocument();
      expect(mocks.listDesigns).not.toHaveBeenCalled();
    });

    it("still works, with no number on the Designs tab, when the number of designs can't be read", async () => {
      mocks.countDesigns.mockRejectedValue(new Error("database is away"));
      await visit();
      expect(designsTab()).toHaveTextContent(/^Designs$/);
      expect(documentsTab()).toHaveTextContent(/^Documents3$/);
      expect(within(screen.getByTestId("document-grid")).getAllByRole("listitem")).toHaveLength(3);
      expect(screen.getByRole("button", { name: "New Document" })).toBeInTheDocument();
      expect(mocks.warn).toHaveBeenCalledTimes(1);
      expect(mocks.warn.mock.calls[0][0]).toMatchObject({ projectUuid: PROJECT });
    });
  });

  describe("Designs tab", () => {
    it("opens from its address, with the number of links, and reads the designs and the number of documents only", async () => {
      await visit({ search: { tab: "designs" } });
      expect(designsTab()).toHaveAttribute("aria-current", "page");
      expect(documentsTab()).not.toHaveAttribute("aria-current");
      expect(designsTab()).toHaveTextContent(/^Designs3$/);
      expect(documentsTab()).toHaveTextContent(/^Documents3$/);
      expect(groups()).toHaveLength(2);

      // Nothing is created here, and the Documents tab's content is not drawn.
      expect(screen.queryByRole("button", { name: "New Document" })).not.toBeInTheDocument();
      expect(screen.queryByTestId("document-grid")).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /^All \(/ })).not.toBeInTheDocument();

      expect(mocks.listDesigns).toHaveBeenCalledTimes(1);
      expect(mocks.listDesigns).toHaveBeenCalledWith(designer, PROJECT);
      expect(mocks.countDesigns).not.toHaveBeenCalled();
      // No document is read for the list, only their number.
      expect(mocks.listDocuments).toHaveBeenCalledWith({ companyUuid: "company", projectUuid: PROJECT, skip: 0, take: 0 });
    });

    it("stays open when the address also has a type filter", async () => {
      await visit({ search: { tab: "designs", type: "prd" } });
      expect(designsTab()).toHaveAttribute("aria-current", "page");
      expect(groups()).toHaveLength(2);
    });

    it("draws each group with its kind, its title as a link to the proposal or document, and its number of designs", async () => {
      await visit({ search: { tab: "designs" } });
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
      await visit({ search: { tab: "designs" } });
      const notes = screen.getAllByTestId("also-on-document");
      // Only the one design that has both.
      expect(notes).toHaveLength(1);
      const [first] = within(groups()[0]).getAllByTestId("design-link");
      expect(first).toContainElement(notes[0]);
      expect(notes[0]).toHaveTextContent(/^Also on document: Checkout visual design$/);
      expect(within(notes[0]).getByRole("link", { name: "Checkout visual design" })).toHaveAttribute("href", `${BASE}/doc-9`);
    });

    it("shows each design as on the proposal page: tool and kind, the stored picture or \"No preview yet\", and the save time", async () => {
      await visit({ search: { tab: "designs" } });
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
      await visit({ search: { tab: "designs" } });
      // Let any effect that would ask for a preview or a session run.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(mocks.authFetch).not.toHaveBeenCalled();
      expect(document.querySelector("iframe")).toBeNull();
      const pictures = screen.getAllByRole("img");
      expect(pictures).toHaveLength(2);
      for (const picture of pictures) expect(picture).toHaveAttribute("loading", "lazy");
    });

    it("offers \"Open in editor\" as the only button, and only to someone who may change designs", async () => {
      await visit({ search: { tab: "designs" } });
      const buttons = screen.getAllByRole("button");
      expect(buttons.map((button) => button.textContent)).toEqual(["Open in editor", "Open in editor", "Open in editor"]);
      for (const button of buttons) expect(screen.getAllByTestId("design-link").some((card) => card.contains(button))).toBe(true);
      cleanup();

      // A designer who can only view the project, and an editor who is not a designer: the same rows without the button.
      for (const viewer of [{ auth: designer, accessLevel: "viewer" as const }, { auth: reader, accessLevel: "editor" as const }]) {
        await visit({ search: { tab: "designs" }, ...viewer });
        expect(screen.getAllByTestId("design-link")).toHaveLength(3);
        expect(screen.queryByRole("button")).not.toBeInTheDocument();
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
      await visit({ search: { tab: "designs" } });
      expect(mocks.authFetch).not.toHaveBeenCalled();

      await user.click(within(screen.getAllByTestId("design-link")[1]).getByRole("button", { name: "Open in editor" }));
      expect(mocks.authFetch).toHaveBeenCalledTimes(1);
      expect(mocks.authFetch.mock.calls[0][0]).toBe("/api/design/links/l2/session");
      expect(mocks.authFetch.mock.calls[0][1]).toMatchObject({ method: "POST" });
      expect(opened.location.href).toBe("https://design.example/file/1/edit");
      open.mockRestore();
    });

    it("shows with the number 0 and says where designs are linked when the project has none", async () => {
      mocks.listDesigns.mockResolvedValue({ groups: [], total: 0, newestOnly: false });
      await visit({ search: { tab: "designs" } });
      expect(designsTab()).toHaveAttribute("aria-current", "page");
      expect(designsTab()).toHaveTextContent(/^Designs0$/);
      const empty = screen.getByTestId("designs-empty");
      expect(empty).toHaveTextContent("No designs are linked yet.");
      expect(empty).toHaveTextContent("Designs are linked on a proposal or a document. They show up here once they are linked.");
      // Nothing can be created here.
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });

    it("also shows the number 0 on the Documents tab", async () => {
      mocks.countDesigns.mockResolvedValue(0);
      await visit();
      expect(designsTab()).toHaveTextContent(/^Designs0$/);
    });

    it("shows the same card, not an empty list, when none of the links can be listed", async () => {
      // Links whose proposal or document is gone are counted but left out of the list.
      mocks.listDesigns.mockResolvedValue({ groups: [], total: 2, newestOnly: false });
      await visit({ search: { tab: "designs" } });
      expect(designsTab()).toHaveTextContent(/^Designs2$/);
      expect(screen.getByTestId("designs-empty")).toHaveTextContent("No designs are linked yet.");
    });

    it("says that it shows the newest 500 when there are more, and keeps the full number on the tab", async () => {
      const many = Array.from({ length: 500 }, (_, index) => design(`m${index}`, `Frame ${611 - index}`, { proposalUuid: "prop-1", latestSnapshot: null }));
      mocks.listDesigns.mockResolvedValue({ total: 612, newestOnly: true, groups: [{ type: "proposal", uuid: "prop-1", title: "Order export", designs: many }] });
      await visit({ search: { tab: "designs" } });
      expect(designsTab()).toHaveTextContent(/^Designs612$/);
      const line = screen.getByTestId("designs-newest-only");
      expect(line).toHaveTextContent(/^Showing the 500 newest of 612 designs\.$/);
      // The line stands above the list.
      expect(line.compareDocumentPosition(groups()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getAllByTestId("design-link")).toHaveLength(500);
      expect(within(groups()[0]).getByText("500 designs")).toBeInTheDocument();
    });

    it("has no such line when a link is counted but can't be listed", async () => {
      // 4 links, one of them without its proposal: the tab counts 4, the list has 3, and nothing was cut at the limit.
      mocks.listDesigns.mockResolvedValue({ ...DESIGNS, total: 4 });
      await visit({ search: { tab: "designs" } });
      expect(designsTab()).toHaveTextContent(/^Designs4$/);
      expect(screen.getAllByTestId("design-link")).toHaveLength(3);
      expect(screen.queryByTestId("designs-newest-only")).not.toBeInTheDocument();
    });

    it("has no such line when the list was not cut, and shows 500 on the tab", async () => {
      mocks.listDesigns.mockResolvedValue({ ...DESIGNS, total: 500 });
      await visit({ search: { tab: "designs" } });
      expect(screen.queryByTestId("designs-newest-only")).not.toBeInTheDocument();
      expect(designsTab()).toHaveTextContent(/^Designs500$/);
    });
  });

  describe("when the designs can't be read", () => {
    it("still opens, says so with \"Retry\", and has no number on the Designs tab", async () => {
      mocks.listDesigns.mockRejectedValue(new Error("database is away"));
      await visit({ search: { tab: "designs" } });
      expect(designsTab()).toHaveAttribute("aria-current", "page");
      expect(designsTab()).toHaveTextContent(/^Designs$/);
      const failed = screen.getByTestId("designs-load-failed");
      expect(failed).toHaveTextContent("The designs could not be loaded.");
      expect(within(failed).getByRole("button", { name: "Retry" })).toBeInTheDocument();
      expect(screen.queryByTestId("design-group")).not.toBeInTheDocument();
      expect(screen.queryByTestId("designs-empty")).not.toBeInTheDocument();
      // The Documents tab is still there, with its number and its address.
      expect(documentsTab()).toHaveTextContent(/^Documents3$/);
      expect(documentsTab()).toHaveAttribute("href", BASE);
      expect(mocks.warn).toHaveBeenCalledTimes(1);
    });

    it("leaves the Documents tab working", async () => {
      mocks.listDesigns.mockRejectedValue(new Error("database is away"));
      mocks.countDesigns.mockRejectedValue(new Error("database is away"));
      await visit();
      expect(documentsTab()).toHaveAttribute("aria-current", "page");
      expect(within(screen.getByTestId("document-grid")).getAllByRole("listitem")).toHaveLength(3);
      expect(screen.queryByTestId("designs-load-failed")).not.toBeInTheDocument();
    });

    it("reads the designs again on \"Retry\", and shows them once they can be read", async () => {
      mocks.listDesigns.mockRejectedValueOnce(new Error("database is away"));
      const user = userEvent.setup();
      const view = await visit({ search: { tab: "designs" } });
      expect(mocks.listDesigns).toHaveBeenCalledTimes(1);
      // What the router's refresh does: the server builds the page again.
      mocks.refresh.mockImplementation(async () => view.rerender(await page({ search: { tab: "designs" } })));

      await user.click(screen.getByRole("button", { name: "Retry" }));
      expect(mocks.refresh).toHaveBeenCalledTimes(1);
      expect(await screen.findAllByTestId("design-group")).toHaveLength(2);
      expect(mocks.listDesigns).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId("designs-load-failed")).not.toBeInTheDocument();
      expect(designsTab()).toHaveTextContent(/^Designs3$/);
    });
  });

  describe("a viewer without design read permission", () => {
    it.each([{}, { tab: "designs" }, { tab: "designs", type: "prd" }])("sees the page as it was, without tabs or a number, for the address %o", async (search) => {
      await visit({ search, auth: noDesignRead });
      expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
      expect(screen.queryByTestId("documents-page-tabs")).not.toBeInTheDocument();
      expect(screen.queryByText("Designs")).not.toBeInTheDocument();
      // The Documents content, with its button and its filter.
      expect(screen.getByRole("button", { name: "New Document" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "All (3)" })).toHaveAttribute("href", BASE);
      expect(screen.getByTestId("document-grid")).toBeInTheDocument();
      // Neither the designs nor their number are asked for.
      expect(mocks.listDesigns).not.toHaveBeenCalled();
      expect(mocks.countDesigns).not.toHaveBeenCalled();
      expect(mocks.warn).not.toHaveBeenCalled();
    });
  });

  describe("the tabs", () => {
    it("are two links in a labelled nav, each to its own address", async () => {
      await visit();
      expect(nav().tagName).toBe("NAV");
      const links = within(nav()).getAllByRole("link");
      expect(links.map((link) => link.getAttribute("href"))).toEqual([BASE, `${BASE}?tab=designs`]);
      // Links, not Radix tabs: nothing here has a tab role, which would open on arrow-key focus.
      expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
      expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    });

    it.each([[{}, "Documents"], [{ tab: "designs" }, "Designs"]] as const)("mark only the open tab with aria-current=\"page\" for the address %o", async (search, open) => {
      await visit({ search });
      const current = within(nav()).getAllByRole("link").filter((link) => link.hasAttribute("aria-current"));
      expect(current).toHaveLength(1);
      expect(current[0]).toHaveAttribute("aria-current", "page");
      expect(current[0]).toHaveTextContent(open);
    });

    it("take the focus with the Tab key and open with Enter, and focus alone opens nothing", async () => {
      const user = userEvent.setup();
      await visit();
      // A link opens when it is clicked, by the mouse or by Enter. jsdom does not navigate, so the stand-in link records it.
      const opened = () => linkPush.mock.calls.map(([href]) => href);

      screen.getByRole("button", { name: "New Document" }).focus();
      await user.tab();
      expect(documentsTab()).toHaveFocus();
      await user.tab();
      expect(designsTab()).toHaveFocus();
      // Arrow keys are not tab keys here: the focus stays, and nothing opens.
      await user.keyboard("{ArrowLeft}{ArrowRight}{Home}{End}");
      expect(designsTab()).toHaveFocus();
      await user.tab({ shift: true });
      expect(documentsTab()).toHaveFocus();
      await user.tab();
      expect(opened()).toEqual([]);
      expect(mocks.listDesigns).not.toHaveBeenCalled();

      await user.keyboard("{Enter}");
      expect(opened()).toEqual([`${BASE}?tab=designs`]);
      await user.tab({ shift: true });
      await user.keyboard("{Enter}");
      expect(opened()).toEqual([`${BASE}?tab=designs`, BASE]);
    });
  });

  describe.each(["zh", "ja", "ko"] as const)("in %s", (locale) => {
    it("has its own text for the tabs, the groups, the note and the line for more than 500", async () => {
      mocks.listDesigns.mockResolvedValue({ ...DESIGNS, total: 612, newestOnly: true });
      const text = messages[locale].documents;
      const { container } = await visit({ search: { tab: "designs" }, locale });
      expect(screen.getByRole("navigation", { name: text.tabsLabel })).toBeInTheDocument();
      expect(within(groups()[0]).getByRole("heading", { level: 2 })).toHaveTextContent(text.designsTab.proposal);
      expect(within(groups()[1]).getByRole("heading", { level: 2 })).toHaveTextContent(text.designsTab.document);
      expect(screen.getByTestId("also-on-document")).toHaveTextContent(text.designsTab.alsoOnDocument.replace("<link>{title}</link>", "Checkout visual design"));
      expect(screen.getByTestId("designs-newest-only")).toHaveTextContent(text.designsTab.showingNewest.replace("{total}", "612").replace("{shown}", "3"));
      expect(within(groups()[0]).getByText(text.designsTab.designCount.replace("{count}", "2"))).toBeInTheDocument();
      // No English is left over, and no key shows through.
      for (const english of Object.values(en.documents.designsTab)) expect(container).not.toHaveTextContent(english.split("{")[0].split("<")[0].trim() || "\u0000");
      expect(container).not.toHaveTextContent("documents.designsTab");
      for (const value of Object.values(text.designsTab)) expect(Object.values(en.documents.designsTab)).not.toContain(value);
    });

    it("has its own text for no designs and for designs that can't be read", async () => {
      const text = messages[locale].documents.designsTab;
      mocks.listDesigns.mockResolvedValue({ groups: [], total: 0, newestOnly: false });
      await visit({ search: { tab: "designs" }, locale });
      expect(screen.getByTestId("designs-empty")).toHaveTextContent(messages[locale].designLinks.emptyReadOnly + text.emptyDesc);
      cleanup();
      mocks.listDesigns.mockRejectedValue(new Error("database is away"));
      await visit({ search: { tab: "designs" }, locale });
      expect(screen.getByTestId("designs-load-failed")).toHaveTextContent(text.loadFailed + messages[locale].designLinks.retry);
    });
  });
});
