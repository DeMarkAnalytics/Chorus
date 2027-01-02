// @vitest-environment jsdom
//
// Where the real proposal page puts the Designs section, and what it draws first. The page, the draft editor and
// the section are real; services, the server actions and the other cards are stubbed.

import "@testing-library/jest-dom/vitest";
import React from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  pageAccess: vi.fn(),
  proposal: vi.fn(),
  start: vi.fn(),
  waiverControls: vi.fn(),
  canWriteDesign: vi.fn(),
  hasDesigns: vi.fn(),
  actions: vi.fn(),
  authFetch: vi.fn(),
  canEditProject: { value: true },
  translator: { t: null as unknown },
}));

vi.mock("next-intl/server", () => ({ getTranslations: async () => mocks.translator.t }));
vi.mock("next/link", () => ({ default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("../../../access-guard", () => ({ requireProjectPageAccess: mocks.pageAccess, requireEntityInProject: async () => {} }));
vi.mock("@/services/proposal.service", () => ({ getProposal: mocks.proposal, getMaterializedEntities: async () => null }));
vi.mock("@/services/idea.service", () => ({ getIdea: async () => null }));
vi.mock("@/services/project-access.service", () => ({
  levelAtLeast: () => true,
  filterRowsByProjectAccess: async (_auth: unknown, rows: unknown[]) => rows,
  getProjectAccess: async () => ({ project: null, level: "none" }),
}));
vi.mock("@/services/question-round.service", () => ({ getQuestionState: async () => null }));
vi.mock("@/types/question-round", () => ({ openRoundNumber: () => null }));
vi.mock("@/services/design-plugins/design-gate.service", () => ({ designWaiverControls: mocks.waiverControls }));
vi.mock("@/services/design-plugins/designs-section.service", () => ({ designsSectionStart: mocks.start }));
vi.mock("@/services/design-plugins/permissions", () => ({ canWriteDesign: mocks.canWriteDesign }));
vi.mock("@/services/design-plugins/proposal-designs", () => ({ proposalHasDesigns: mocks.hasDesigns }));
vi.mock("@/services/reference-artifact.service", () => ({ listReferences: async () => [] }));
vi.mock("@/services/comment.service", () => ({ batchCommentCounts: async () => ({}) }));
vi.mock("../../../dashboard/panels/utils", () => ({ normalizeNewlines: (text: string) => text }));
vi.mock("../source-ideas-card", () => ({ SourceIdeasCard: () => null }));
vi.mock("../proposal-actions", () => ({ ProposalActions: (props: unknown) => { mocks.actions(props); return null; } }));
vi.mock("../proposal-validation-checklist", () => ({ ProposalValidationChecklist: () => <div data-testid="checklist" /> }));
vi.mock("../discussion-drawer", () => ({ DiscussionDrawer: () => null }));
vi.mock("@/components/question-rounds-section", () => ({ QuestionRoundsSection: () => null }));
vi.mock("@/components/approval-requests-section", () => import("@/__test-utils__/approval-requests-section"));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => null }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: () => null }));
vi.mock("@/components/formatted-date-time", () => ({ FormattedDateTime: () => null }));
vi.mock("@/components/user-identity-avatar", () => ({ UserIdentityAvatar: () => null }));
vi.mock("@/components/ui/agent-avatar", () => ({ AgentAvatar: () => null }));
// What the real draft editor needs around it.
vi.mock("../actions", () => ({
  getProposalDraftsAction: vi.fn(), addDocumentDraftAction: vi.fn(), updateDocumentDraftAction: vi.fn(),
  removeDocumentDraftAction: vi.fn(), updateTaskDraftAction: vi.fn(),
  getProposalRepositoriesAction: vi.fn(), changeProposalRepositoryAction: vi.fn(),
}));
vi.mock("../task-draft-detail-panel", () => ({ TaskDraftDetailPanel: () => null }));
vi.mock("@/components/export-dropdown", () => ({ ExportDropdown: () => null }));
vi.mock("@/components/ui/presence-indicator", () => ({ PresenceIndicator: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/hooks/use-presence", () => ({ usePresence: () => ({ getPresence: () => [] }), injectPresence: () => {} }));
vi.mock("@/hooks/use-dark-class", () => ({ useDarkClass: () => false }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {} }));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => mocks.canEditProject.value }));
// What the real section needs: the panel's requests.
vi.mock("@/lib/auth-client", () => ({ authFetch: mocks.authFetch }));
vi.mock("sonner", () => ({ toast: { success: () => {}, error: () => {} } }));

import ProposalDetailPage from "../page";

const PROJECT = "00000000-0000-4000-8000-0000000000aa";
const PROPOSAL = "00000000-0000-4000-8000-0000000000cc";
// Every status the page has a label for. The schema also names "revised", which nothing sets.
const STATUSES = ["draft", "pending", "approved", "rejected", "closed"];
const waiver = { waivedBy: { type: "user", uuid: "u", name: "Bill W" }, waivedAt: "2026-12-21T10:00:00.000Z", reason: "Copy change only." };

interface Visit {
  status?: string;
  start?: { open: boolean; count: number | null; readAt?: number };
  viewer?: "editor" | "viewer";
  designWaiver?: typeof waiver | null;
  review?: unknown;
}
/** The page as the server builds it for this visit. */
async function page({ status = "draft", start = { open: false, count: 0 }, viewer = "editor", designWaiver = null, review = null }: Visit = {}) {
  mocks.canEditProject.value = viewer === "editor";
  mocks.pageAccess.mockResolvedValue({
    auth: { type: "user", companyUuid: "company", actorUuid: "viewer" }, project: { uuid: PROJECT, requireDesign: true }, accessLevel: viewer,
  });
  mocks.proposal.mockResolvedValue({
    uuid: PROPOSAL, title: "Export wizard", description: "What it does", status, inputType: "idea", inputUuids: [],
    documentDrafts: [{ uuid: "d1", type: "prd", title: "PRD", content: "text" }],
    taskDrafts: [{ uuid: "t1", title: "Build it", priority: "medium" }],
    repositories: [{ hostId: "github", repo: "acme/web", url: "https://github.com/acme/web" }],
    createdBy: null, createdByType: "user", review, designWaiver, createdAt: "2026-06-20T00:00:00.000Z", updatedAt: "2026-06-20T00:00:00.000Z",
  });
  mocks.start.mockResolvedValue({ readAt: 1, ...start });
  return (
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {await ProposalDetailPage({ params: Promise.resolve({ uuid: PROJECT, proposalUuid: PROPOSAL }) })}
    </NextIntlClientProvider>
  );
}

const section = () => screen.getByTestId("designs-section");
const header = () => within(section()).getAllByRole("button")[0];
const cardOf = (title: string, root: ParentNode = document) =>
  [...root.querySelectorAll("[data-slot=card]")].find((card) => card.querySelector("[data-slot=card-title]")?.textContent === title);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.translator.t = createTranslator({ locale: "en", messages: en });
  mocks.waiverControls.mockResolvedValue({ canWaive: false, canUndo: false });
  mocks.canWriteDesign.mockReturnValue(true);
  mocks.hasDesigns.mockResolvedValue(false);
  mocks.authFetch.mockImplementation(async (url: string) => new Response(JSON.stringify({
    success: true, data: String(url).startsWith("/api/design/providers") ? { providers: [] } : { links: [] },
  }), { status: 200 }));
});
afterEach(cleanup);

describe("proposal page: the Repositories card", () => {
  it.each(["editor", "viewer"] as const)("shows the list of a pending proposal, without a way to change it (%s)", async (viewer) => {
    render(await page({ status: "pending", viewer }));
    const card = within(cardOf("Repositories") as HTMLElement);
    expect(card.getByRole("link", { name: "acme/web" })).toHaveAttribute("href", "https://github.com/acme/web");
    expect(card.queryByRole("button")).toBeNull();
    expect(card.queryByRole("textbox")).toBeNull();
  });
});

describe("proposal page: what the approve window is told about designs", () => {
  // A viewer gets no actions at all.
  const told = () => mocks.actions.mock.calls.at(-1)?.[0] as { hasDesigns: boolean } | undefined;

  it.each([true, false])("a pending proposal is looked up for an editor, and the answer %s reaches the actions", async (answer) => {
    mocks.hasDesigns.mockResolvedValue(answer);
    render(await page({ status: "pending" }));
    expect(mocks.hasDesigns).toHaveBeenCalledExactlyOnceWith("company", PROPOSAL);
    expect(told()?.hasDesigns).toBe(answer);
  });

  it.each([
    ["a viewer", { status: "pending", viewer: "viewer" }],
    ...STATUSES.filter((status) => status !== "pending").map((status) => [`status ${status}`, { status }]),
  ] as [string, Visit][])("nothing is looked up for %s", async (_name, visit) => {
    mocks.hasDesigns.mockResolvedValue(true);
    render(await page(visit));
    expect(mocks.hasDesigns).not.toHaveBeenCalled();
    expect(told()?.hasDesigns ?? false).toBe(false);
  });
});

describe("proposal page: the Designs section", () => {
  describe.each(STATUSES)("status %s", (status) => {
    it.each(["editor", "viewer"] as const)("sits between Document Drafts and Task Drafts in the main column, and the right side has no Designs card (%s)", async (viewer) => {
      const review = status === "draft" ? null : { reviewedBy: { type: "user", uuid: "u", name: "Bill W" }, reviewNote: "note", reviewedAt: null };
      const { container } = render(await page({ status, viewer, review }));
      const [mainColumn, rightSide] = [...container.querySelector(".lg\\:flex-row")!.children];

      // The three cards are neighbours, in this order, straight in the main column.
      const documents = cardOf(en.proposals.documentDrafts)!;
      expect(documents.parentElement).toBe(mainColumn);
      expect(documents.nextElementSibling).toBe(section());
      expect(section().nextElementSibling).toBe(cardOf(en.proposals.taskDrafts));
      expect(within(header()).getByText(en.designLinks.title)).toBeInTheDocument();
      // The approval requests of the proposal come before the three cards, in the same column.
      const approvals = screen.getByTestId("approval-requests");
      expect(approvals).toHaveAttribute("data-target", `proposal:${PROPOSAL}`);
      expect(mainColumn).toContainElement(approvals);
      expect(approvals.compareDocumentPosition(documents) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      // The right side keeps its other cards and has nothing about designs.
      expect(cardOf(en.common.details, rightSide)).toBeDefined();
      expect(cardOf(en.references.title, rightSide)).toBeDefined();
      expect(rightSide).not.toHaveTextContent(en.designLinks.title);
      expect(rightSide.querySelector(".lucide-palette")).toBeNull();
      expect(screen.getAllByText(en.designLinks.title)).toHaveLength(1);
    });

    it("has the first state and the number in the HTML of a server render", async () => {
      for (const [start, expanded, text] of [
        [{ open: true, count: 2 }, "true", "Designs2"],
        [{ open: false, count: 0 }, "false", "Designs0"],
        [{ open: false, count: null }, "false", "Designs"],
      ] as const) {
        const server = document.createElement("div");
        server.innerHTML = renderToString(await page({ status, start }));
        const button = server.querySelector("[data-testid=designs-section] button")!;
        expect(button).toHaveAttribute("aria-expanded", expanded);
        expect(button).toHaveTextContent(new RegExp(`^${text}$`));
        const below = server.querySelector("[data-testid=designs-section] [data-slot=collapsible-content]")!;
        if (start.open) {
          expect(below).not.toHaveAttribute("hidden");
          expect(below.className).not.toContain("collapsible-down");
        } else {
          expect(below).toBeEmptyDOMElement();
        }
      }
    });
  });

  it("asks for the first state with the viewer, the project and the proposal, and passes on only what the section shows", async () => {
    render(await page({ status: "pending", start: { open: true, count: 0 } }));
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.start).toHaveBeenCalledWith(
      { type: "user", companyUuid: "company", actorUuid: "viewer" }, expect.objectContaining({ uuid: PROJECT }), expect.objectContaining({ uuid: PROPOSAL, status: "pending" }),
    );
    expect(header()).toHaveAttribute("aria-expanded", "true");
    expect(within(header()).getByTestId("designs-count")).toHaveTextContent("0");
  });

  it("gives the section the page's waiver, and its write, waive and Undo rights", async () => {
    const user = userEvent.setup();
    mocks.waiverControls.mockResolvedValue({ canWaive: false, canUndo: true });
    const view = render(await page({ designWaiver: waiver }));
    expect(within(header()).getByTestId("designs-waived")).toHaveTextContent(en.designLinks.waiver.title);
    await user.click(header());
    expect(within(section()).getByText(waiver.reason)).toBeInTheDocument();
    expect(within(section()).getByRole("button", { name: en.designLinks.waiver.undo })).toBeInTheDocument();
    expect(await within(section()).findByRole("button", { name: en.designLinks.linkDesign })).toBeInTheDocument();

    mocks.waiverControls.mockResolvedValue({ canWaive: true, canUndo: false });
    mocks.canWriteDesign.mockReturnValue(false);
    view.rerender(await page());
    expect(within(header()).queryByTestId("designs-waived")).not.toBeInTheDocument();
    expect(within(section()).queryByRole("button", { name: en.designLinks.waiver.undo })).not.toBeInTheDocument();
    expect(within(section()).queryByRole("button", { name: en.designLinks.linkDesign })).not.toBeInTheDocument();
    expect(within(section()).getByRole("button", { name: en.designLinks.waiver.title })).toBeInTheDocument();
  });

  describe("a status change", () => {
    const CHANGES = [["draft", "pending"], ["pending", "approved"], ["pending", "draft"], ["draft", "closed"], ["approved", "draft"]];

    // The page a first visit would get after the change starts the other way round.
    it.each(CHANGES)("from %s to %s leaves an open section open, with its list and without loading it again", async (from, to) => {
      const view = render(await page({ status: from, start: { open: true, count: 0 } }));
      await within(section()).findByText(en.designLinks.empty);
      const requests = mocks.authFetch.mock.calls.length;

      view.rerender(await page({ status: to, start: { open: false, count: 0, readAt: 2 }, review: { reviewedBy: null, reviewNote: "note", reviewedAt: null } }));
      expect(header()).toHaveAttribute("aria-expanded", "true");
      expect(within(section()).getByText(en.designLinks.empty)).toBeInTheDocument();
      expect(mocks.authFetch.mock.calls).toHaveLength(requests);
    });

    it.each(CHANGES)("from %s to %s leaves a closed section closed, and still sends no request", async (from, to) => {
      const view = render(await page({ status: from, start: { open: false, count: 0 } }));
      view.rerender(await page({ status: to, start: { open: true, count: 1, readAt: 2 } }));
      expect(header()).toHaveAttribute("aria-expanded", "false");
      // The number is the newer one all the same.
      await waitFor(() => expect(within(header()).getByTestId("designs-count")).toHaveTextContent("1"));
      expect(within(section()).queryByText(en.designLinks.empty)).not.toBeInTheDocument();
      expect(mocks.authFetch).not.toHaveBeenCalled();
    });
  });
});
