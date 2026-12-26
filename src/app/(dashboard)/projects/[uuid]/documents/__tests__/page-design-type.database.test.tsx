// @vitest-environment jsdom
//
// Designs as a document type on the Documents page, on a real database: the page, the grid, the services behind them, the
// permission and project access checks and the queries are all real (the Prisma engine on in-memory PostgreSQL). Only the
// sign-in, the "New Document" dialog and what a document card loads (presence, export, open questions) are stubbed.

import "@testing-library/jest-dom/vitest";
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../../../../generated/prisma/client";
import type { UserAuthContext } from "@/types/auth";
import en from "../../../../../../../messages/en.json";

vi.mock("@/generated/prisma/client", async () => import("../../../../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, visitor: null as unknown, authFetch: null as unknown }));
state.authFetch = vi.fn();
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => createTranslator({ locale: "en", messages: en }) }));
vi.mock("next/link", () => import("@/__test-utils__/next-link"));
// The real access guard runs. Only the sign-in is stubbed: a fresh auth object per render, like a request.
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => ({ ...(state.visitor as UserAuthContext) }) }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NEXT_NOT_FOUND"); },
  redirect: (to: string) => { throw new Error(`NEXT_REDIRECT ${to}`); },
}));
vi.mock("../create-document-dialog", () => ({ CreateDocumentDialog: () => <button type="button">New Document</button> }));
vi.mock("@/components/ui/presence-indicator", () => ({ PresenceIndicator: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/components/export-dropdown", () => ({ ExportDropdown: () => <button type="button">Export</button> }));
vi.mock("@/hooks/use-open-question-targets", () => ({ useOpenQuestionTargets: () => new Set<string>() }));
vi.mock("@/components/animated-empty-state", () => ({ AnimatedEmptyState: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/lib/auth-client", () => ({ authFetch: (...args: unknown[]) => (state.authFetch as (...a: unknown[]) => unknown)(...args) }));
vi.mock("sonner", () => ({ toast: { success: () => {}, error: () => {} } }));

import { createWorld, startDatabase, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import { fakeProvider, resetWorld } from "@/services/design-plugins/__tests__/design-test-kit";
import DocumentsPage from "../page";

describe("Documents page on a real database: designs as a document type", () => {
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
    fakeProvider();
    w = await createWorld(db);
    state.visitor = w.person;
    state.authFetch = vi.fn().mockRejectedValue(new Error("no request is expected"));
  });
  afterEach(cleanup);

  /** A document of the type "spec" unless told otherwise, last updated at the given minute of 2026-12-01. Links are stored one a minute from 00:00. */
  const newDocument = async (title: string, { projectUuid, type, minute }: { projectUuid?: string; type?: string; minute?: number } = {}) => {
    const uuid = await w.newDocument(title, projectUuid);
    await db.document.update({ where: { uuid }, data: { ...(type && { type }), updatedAt: new Date(Date.UTC(2026, 11, 1, 0, minute ?? 0, 30)) } });
    return uuid;
  };
  const newProposal = (title: string) => w.newProposal([], { title });
  const newLink: World["newLink"] = (...args) => w.newLink(...args);

  const visit = async (search: { type?: string } = {}, projectUuid = w.projectUuid) => render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {await DocumentsPage({ params: Promise.resolve({ uuid: projectUuid }), searchParams: Promise.resolve(search) })}
    </NextIntlClientProvider>,
  );
  const DESIGN = { type: "design" };
  const filters = () => within(screen.getByRole("link", { name: /^All/ }).parentElement!).getAllByRole("link").map((link) => link.textContent);
  /** The grid as it reads: each card from the top, a design card with its kind, title and number of designs. */
  const grid = () => Array.from(document.querySelectorAll<HTMLElement>(".grid [data-slot=card]")).map((card) => {
    const title = card.querySelector("h3")!.textContent;
    return card.closest("[data-testid=designs-card]") ? `${card.querySelector("span")!.textContent}: ${title} (${card.querySelector("p")!.textContent!.split(" · ")[0]})` : title;
  });
  /** The previews as they read: each group's kind and title, then the titles of its designs from the top. */
  const shown = () => screen.getAllByTestId("design-group").map((group) => [
    within(group).getByRole("heading", { level: 2 }).textContent,
    ...within(group).getAllByTestId("design-link").map((card) => card.querySelector("p")!.textContent),
  ]);
  const designButtons = () => screen.getAllByTestId("design-link").flatMap((card) => within(card).queryAllByRole("button").map((button) => button.textContent));

  it("has every link of this project and no other: as cards among the documents under \"All\", and as grouped previews under \"Design\"", async () => {
    const [exportProposal, checkout] = [await newProposal("Order export"), await newProposal("Checkout: new address form")];
    // Links are stored at minutes 0 to 5. The documents were last updated in between.
    const spec = await newDocument("Spec: CSV export format", { minute: 0 });
    const visual = await newDocument("Checkout visual design", { type: "design", minute: 2 });
    await newDocument("Release notes", { minute: 9 });
    await newLink("Export dialog", { proposalUuid: exportProposal });
    await newLink("Export file layouts", { documentUuid: spec });
    // A link with two targets: under its proposal, naming its document.
    await newLink("Address form", { proposalUuid: checkout, documentUuid: visual });
    await newLink("Orders list with the Export button", { proposalUuid: exportProposal });
    // The same design of the design tool, linked in two places.
    await newLink("Shared file", { documentUuid: spec }, { externalId: "shared", kind: "file" });
    await newLink("Shared file", { proposalUuid: exportProposal }, { externalId: "shared", kind: "file" });
    // Another project of the same company, and another company.
    const otherProject = await w.newProject("other");
    await newLink("Other project's design", { documentUuid: await newDocument("Other project's spec", { projectUuid: otherProject }) }, { projectUuid: otherProject });
    const other = await createWorld(db);
    await newLink("Other company's design", { proposalUuid: exportProposal }, { companyUuid: other.companyUuid });

    await visit();
    // 3 documents and 6 designs. "Design" is the one written document of that type and the 6 designs.
    expect(filters()).toEqual(["All (9)", "Spec (2)", "Design (7)"]);
    // Newest first: a document by its last update, a design card by its newest link (minutes 5, 4 and 2).
    expect(grid()).toEqual([
      "Release notes",
      "Proposal: Order export (3 designs)",
      "Document: Spec: CSV export format (2 designs)",
      "Checkout visual design",
      "Proposal: Checkout: new address form (1 design)",
      "Spec: CSV export format",
    ]);
    expect(screen.queryByTestId("design-group")).not.toBeInTheDocument();
    expect(screen.queryByTestId("designs-newest-only")).not.toBeInTheDocument();
    const cardLinks = screen.getAllByTestId("designs-card").map((card) => card.getAttribute("href")!);

    cleanup();
    await visit(DESIGN);
    expect(filters()).toEqual(["All (9)", "Spec (2)", "Design (7)"]);
    // The written document first, then the groups.
    expect(grid()).toEqual(["Checkout visual design"]);
    expect(shown()).toEqual([
      ["ProposalOrder export", "Shared file", "Orders list with the Export button", "Export dialog"],
      ["DocumentSpec: CSV export format", "Shared file", "Export file layouts"],
      ["ProposalCheckout: new address form", "Address form"],
    ]);
    // Each card under "All" points at its group here.
    const base = `/projects/${w.projectUuid}`;
    expect(cardLinks).toEqual(screen.getAllByTestId("design-group").map((group) => `${base}/documents?type=design#${group.id}`));
    expect(screen.getAllByTestId("design-group").map((group) => group.id)).toEqual([`designs-proposal-${exportProposal}`, `designs-document-${spec}`, `designs-proposal-${checkout}`]);

    // Each group title opens its proposal or document, and the note opens the document.
    const heading = (name: string) => within(screen.getByRole("heading", { level: 2, name: new RegExp(name) })).getByRole("link", { name });
    expect(heading("Order export")).toHaveAttribute("href", `${base}/proposals/${exportProposal}`);
    expect(heading("Spec: CSV export format")).toHaveAttribute("href", `${base}/documents/${spec}`);
    expect(heading("Checkout: new address form")).toHaveAttribute("href", `${base}/proposals/${checkout}`);
    const note = screen.getByTestId("also-on-document");
    expect(note).toHaveTextContent(/^Also on document: Checkout visual design$/);
    expect(within(note).getByRole("link", { name: "Checkout visual design" })).toHaveAttribute("href", `${base}/documents/${visual}`);
    expect(screen.getAllByText("Fake design provider · frame")).toHaveLength(4);

    // Another filter has the same numbers and no designs.
    cleanup();
    await visit({ type: "spec" });
    expect(filters()).toEqual(["All (9)", "Spec (2)", "Design (7)"]);
    expect(grid()).toEqual(["Release notes", "Spec: CSV export format"]);

    // The other project shows its own design only.
    for (const [search, cards] of [[{}, ["Document: Other project's spec (1 design)", "Other project's spec"]], [DESIGN, []]] as const) {
      cleanup();
      await visit(search, otherProject);
      expect(filters()).toEqual(["All (2)", "Spec (1)", "Design (1)"]);
      expect(grid()).toEqual(cards);
    }
    expect(shown()).toEqual([["DocumentOther project's spec", "Other project's design"]]);
  });

  it("uses the newest 500 of 612 links, says so under both filters, and keeps the full numbers in the filter row", async () => {
    const [old, recent] = [await newProposal("Old proposal"), await newProposal("Recent proposal")];
    const document = await newDocument("Spec in the middle");
    const total = 612;
    // The oldest 112 belong to the old proposal, so it has no card and no group.
    await w.newFrameLinks(total, (index) => (index < total - 500 ? { proposalUuid: old } : index % 2 ? { proposalUuid: recent } : { documentUuid: document }));

    await visit();
    expect(filters()).toEqual(["All (613)", "Spec (1)", "Design (612)"]);
    expect(screen.getByTestId("designs-newest-only")).toHaveTextContent(/^Showing the 500 newest of 612 designs\.$/);
    // A card counts its designs among the 500. The document itself was updated after every link.
    expect(grid()).toEqual(["Spec in the middle", "Proposal: Recent proposal (250 designs)", "Document: Spec in the middle (250 designs)"]);
    expect(screen.queryByText("Old proposal")).not.toBeInTheDocument();

    cleanup();
    await visit(DESIGN);
    expect(filters()).toEqual(["All (613)", "Spec (1)", "Design (612)"]);
    const line = screen.getByTestId("designs-newest-only");
    expect(line).toHaveTextContent(/^Showing the 500 newest of 612 designs\.$/);
    const groups = screen.getAllByTestId("design-group");
    expect(line.compareDocumentPosition(groups[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const titles = screen.getAllByTestId("design-link").map((card) => card.querySelector("p")!.textContent);
    expect(titles).toHaveLength(500);
    // Exactly frames 112 to 611, the newest at the top of the first group.
    expect([...titles].sort()).toEqual(Array.from({ length: 500 }, (_, index) => `Frame ${index + total - 500}`).sort());
    expect(shown().map(([heading, first]) => [heading, first])).toEqual([["ProposalRecent proposal", "Frame 611"], ["DocumentSpec in the middle", "Frame 610"]]);
    expect(within(groups[0]).getByText("250 designs")).toBeInTheDocument();
    expect(within(groups[1]).getByText("250 designs")).toBeInTheDocument();
    expect(screen.queryByText("Old proposal")).not.toBeInTheDocument();
  // This test stores 612 links and draws 500 previews, so it gets more time than the default 5 seconds.
  }, 120_000);

  it("asks the design tool for nothing under either filter, and draws stored pictures lazily", async () => {
    const proposal = await newProposal("Order export");
    const withPicture = await newLink("Export dialog", { proposalUuid: proposal }, { kind: "file" });
    await newLink("Orders list", { proposalUuid: proposal });
    const snapshot = await db.designSnapshot.create({ data: { linkUuid: withPicture, trigger: "manual", imageMime: "image/png", createdByUuid: w.person.actorUuid } });
    // Every call the design tool's plugin can receive.
    const provider = fakeProvider() as unknown as Record<string, unknown>;
    const methods = Object.keys(provider).filter((name) => typeof provider[name] === "function");
    expect(methods).toEqual(expect.arrayContaining(["resolve", "snapshot", "editorUrl", "openEmbed", "embedUrl"]));
    const calls = methods.map((method) => vi.spyOn(provider as Record<string, () => unknown>, method));
    const quiet = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(state.authFetch).not.toHaveBeenCalled();
      for (const call of calls) expect(call).not.toHaveBeenCalled();
      expect(document.querySelector("iframe")).toBeNull();
    };

    // "All": one card, without a picture.
    await visit();
    await quiet();
    expect(grid()).toEqual(["Proposal: Order export (2 designs)"]);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();

    cleanup();
    await visit(DESIGN);
    await quiet();
    const pictures = screen.getAllByRole("img");
    expect(pictures).toHaveLength(1);
    expect(pictures[0]).toHaveAttribute("src", `/api/design/snapshots/${snapshot.uuid}/image`);
    expect(pictures[0]).toHaveAttribute("loading", "lazy");
    expect(screen.getByTestId("design-placeholder")).toHaveTextContent("No preview yet");
    // The project's admin is a designer: one "Open in editor" per design, and no other button on it.
    expect(designButtons()).toEqual(["Open in editor", "Open in editor"]);
  });

  it("gives a viewer of the project the same cards and previews without \"Open in editor\"", async () => {
    await newLink("Export dialog", { proposalUuid: await newProposal("Order export") });
    await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
    state.visitor = w.outsider;
    await visit();
    expect(grid()).toEqual(["Proposal: Order export (1 design)"]);
    cleanup();
    await visit(DESIGN);
    expect(shown()).toEqual([["ProposalOrder export", "Export dialog"]]);
    expect(designButtons()).toEqual([]);
  });

  it("is the page it was for a project without designs", async () => {
    await newDocument("Spec: CSV export format");
    await visit();
    expect(filters()).toEqual(["All (1)", "Spec (1)"]);
    expect(grid()).toEqual(["Spec: CSV export format"]);
    cleanup();
    await visit(DESIGN);
    expect(screen.getByText("No documents yet")).toBeInTheDocument();
    expect(screen.queryByTestId("design-group")).not.toBeInTheDocument();
  });
});
