// @vitest-environment jsdom
//
// The Designs tab of the Documents page on a real database: the page, the services behind it, the permission and
// project access checks and the queries are all real (the Prisma engine on in-memory PostgreSQL). Only the sign-in,
// the document grid and the "New Document" dialog are stubbed.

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
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
// The signed-in person, with the level the real access check gives them. A project they can't open is a 404.
vi.mock("../../access-guard", () => ({
  requireProjectPageAccess: async (projectUuid: string) => {
    const { getProjectAccess } = await import("@/services/project-access.service");
    const auth = { ...(state.visitor as UserAuthContext) };
    const { project, level } = await getProjectAccess(auth, projectUuid);
    if (!project || level === "none") throw new Error("NEXT_NOT_FOUND");
    return { auth, project, accessLevel: level };
  },
}));
vi.mock("../create-document-dialog", () => ({ CreateDocumentDialog: () => <button type="button">New Document</button> }));
vi.mock("../document-grid", () => ({
  DocumentGrid: ({ documents }: { documents: { uuid: string; title: string }[] }) => (
    <ul data-testid="document-grid">{documents.map((doc) => <li key={doc.uuid}>{doc.title}</li>)}</ul>
  ),
}));
vi.mock("@/components/animated-empty-state", () => ({ AnimatedEmptyState: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/lib/auth-client", () => ({ authFetch: (...args: unknown[]) => (state.authFetch as (...a: unknown[]) => unknown)(...args) }));
vi.mock("sonner", () => ({ toast: { success: () => {}, error: () => {} } }));

import { createWorld, startDatabase, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import { fakeProvider, resetWorld } from "@/services/design-plugins/__tests__/design-test-kit";
import DocumentsPage from "../page";

describe("Documents page on a real database: the Designs tab", () => {
  let db: PrismaClient;
  let stop: (() => Promise<void>) | undefined;
  let w: World;
  let minute = 0;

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
    minute = 0;
  });
  afterEach(cleanup);

  const newDocument = async (title: string, projectUuid = w.projectUuid) =>
    (await db.document.create({ data: { companyUuid: w.companyUuid, projectUuid, type: "spec", title, createdByUuid: w.person.actorUuid } })).uuid;
  const newProposal = async (title: string) => {
    const uuid = await w.newProposal([]);
    await db.proposal.update({ where: { uuid }, data: { title } });
    return uuid;
  };
  const newLink = async (title: string, target: { proposalUuid?: string; documentUuid?: string }, over: Record<string, unknown> = {}) =>
    (await db.designLink.create({ data: {
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, providerId: "fake", externalId: title, kind: "frame", title,
      createdByUuid: w.person.actorUuid, createdAt: new Date(Date.UTC(2026, 11, 1, 0, minute++)), ...target, ...over,
    } })).uuid;

  const visit = async (search: { tab?: string; type?: string } = { tab: "designs" }, projectUuid = w.projectUuid) => render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {await DocumentsPage({ params: Promise.resolve({ uuid: projectUuid }), searchParams: Promise.resolve(search) })}
    </NextIntlClientProvider>,
  );
  const tab = (name: RegExp) => within(screen.getByRole("navigation", { name: "Documents and designs" })).getByRole("link", { name });
  /** The list as it reads on the page: each group's kind and title, then the titles of its designs from the top. */
  const shown = () => screen.getAllByTestId("design-group").map((group) => [
    within(group).getByRole("heading", { level: 2 }).textContent,
    ...within(group).getAllByTestId("design-link").map((card) => card.querySelector("p")!.textContent),
  ]);

  it("lists every link of this project and no other, grouped, with the newest group and the newest link first", async () => {
    const [exportProposal, checkout] = [await newProposal("Order export"), await newProposal("Checkout: new address form")];
    const [spec, visual] = [await newDocument("Spec: CSV export format"), await newDocument("Checkout visual design")];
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
    await newLink("Other project's design", { documentUuid: await newDocument("Other project's spec", otherProject) }, { projectUuid: otherProject });
    const other = await createWorld(db);
    await newLink("Other company's design", { proposalUuid: exportProposal }, { companyUuid: other.companyUuid });

    await visit();
    expect(shown()).toEqual([
      ["ProposalOrder export", "Shared file", "Orders list with the Export button", "Export dialog"],
      ["DocumentSpec: CSV export format", "Shared file", "Export file layouts"],
      ["ProposalCheckout: new address form", "Address form"],
    ]);
    expect(tab(/^Designs/)).toHaveTextContent(/^Designs6$/);
    expect(tab(/^Documents/)).toHaveTextContent(/^Documents2$/);
    expect(screen.queryByTestId("designs-newest-only")).not.toBeInTheDocument();

    // Each group title opens its proposal or document, and the note opens the document.
    const base = `/projects/${w.projectUuid}`;
    expect(screen.getByRole("link", { name: "Order export" })).toHaveAttribute("href", `${base}/proposals/${exportProposal}`);
    expect(screen.getByRole("link", { name: "Spec: CSV export format" })).toHaveAttribute("href", `${base}/documents/${spec}`);
    expect(screen.getByRole("link", { name: "Checkout: new address form" })).toHaveAttribute("href", `${base}/proposals/${checkout}`);
    const note = screen.getByTestId("also-on-document");
    expect(note).toHaveTextContent(/^Also on document: Checkout visual design$/);
    expect(within(note).getByRole("link", { name: "Checkout visual design" })).toHaveAttribute("href", `${base}/documents/${visual}`);
    expect(screen.getAllByText("Fake design provider · frame")).toHaveLength(4);

    // The Documents tab of the same project has the same number on the Designs tab.
    cleanup();
    await visit({});
    expect(tab(/^Designs/)).toHaveTextContent(/^Designs6$/);
    expect(tab(/^Documents/)).toHaveAttribute("aria-current", "page");
    expect(within(screen.getByTestId("document-grid")).getAllByRole("listitem")).toHaveLength(2);

    // The other project shows its own design only.
    cleanup();
    await visit({ tab: "designs" }, otherProject);
    expect(shown()).toEqual([["DocumentOther project's spec", "Other project's design"]]);
    expect(tab(/^Designs/)).toHaveTextContent(/^Designs1$/);
  });

  it("shows the newest 500 of 612 links, says so above the list, and has the full number on the tab", async () => {
    const [old, recent] = [await newProposal("Old proposal"), await newProposal("Recent proposal")];
    const document = await newDocument("Spec in the middle");
    const total = 612;
    const rows = Array.from({ length: total }, (_, index) => ({
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, providerId: "fake", externalId: `f${index}`, kind: "frame", title: `Frame ${index}`,
      createdByUuid: w.person.actorUuid, createdAt: new Date(Date.UTC(2026, 10, 1, 0, 0, index)),
      // The oldest 112 belong to the old proposal, so its group falls off the list.
      ...(index < total - 500 ? { proposalUuid: old } : index % 2 ? { proposalUuid: recent } : { documentUuid: document }),
    }));
    await db.designLink.createMany({ data: rows });

    await visit();
    expect(tab(/^Designs/)).toHaveTextContent(/^Designs612$/);
    const line = screen.getByTestId("designs-newest-only");
    expect(line).toHaveTextContent(/^Showing the 500 newest of 612 designs\.$/);
    const groups = screen.getAllByTestId("design-group");
    expect(line.compareDocumentPosition(groups[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const titles = screen.getAllByTestId("design-link").map((card) => card.querySelector("p")!.textContent);
    expect(titles).toHaveLength(500);
    // Exactly frames 112 to 611, the newest at the top of the first group.
    expect([...titles].sort()).toEqual(rows.slice(total - 500).map((row) => row.title).sort());
    expect(shown().map(([heading, first]) => [heading, first])).toEqual([["ProposalRecent proposal", "Frame 611"], ["DocumentSpec in the middle", "Frame 610"]]);
    expect(within(groups[0]).getByText("250 designs")).toBeInTheDocument();
    expect(within(groups[1]).getByText("250 designs")).toBeInTheDocument();
    expect(screen.queryByText("Old proposal")).not.toBeInTheDocument();

    // The Documents tab has the full number too.
    cleanup();
    await visit({});
    expect(tab(/^Designs/)).toHaveTextContent(/^Designs612$/);
  }, 60_000);

  it("asks the design tool for nothing, and draws stored pictures lazily", async () => {
    const proposal = await newProposal("Order export");
    const withPicture = await newLink("Export dialog", { proposalUuid: proposal }, { kind: "file" });
    await newLink("Orders list", { proposalUuid: proposal });
    const snapshot = await db.designSnapshot.create({ data: { linkUuid: withPicture, trigger: "manual", imageMime: "image/png", createdByUuid: w.person.actorUuid } });
    // Every call the design tool's plugin can receive.
    const provider = fakeProvider() as unknown as Record<string, unknown>;
    const methods = Object.keys(provider).filter((name) => typeof provider[name] === "function");
    expect(methods).toEqual(expect.arrayContaining(["resolve", "snapshot", "editorUrl", "openEmbed", "embedUrl"]));
    const calls = methods.map((method) => vi.spyOn(provider as Record<string, () => unknown>, method));

    await visit();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(state.authFetch).not.toHaveBeenCalled();
    for (const call of calls) expect(call).not.toHaveBeenCalled();
    expect(document.querySelector("iframe")).toBeNull();
    const pictures = screen.getAllByRole("img");
    expect(pictures).toHaveLength(1);
    expect(pictures[0]).toHaveAttribute("src", `/api/design/snapshots/${snapshot.uuid}/image`);
    expect(pictures[0]).toHaveAttribute("loading", "lazy");
    expect(screen.getByTestId("design-placeholder")).toHaveTextContent("No preview yet");
    // The project's admin is a designer: one "Open in editor" per design, and no other button.
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Open in editor", "Open in editor"]);
  });

  it("gives a viewer of the project the same list without \"Open in editor\"", async () => {
    await newLink("Export dialog", { proposalUuid: await newProposal("Order export") });
    await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
    state.visitor = w.outsider;
    await visit();
    expect(shown()).toEqual([["ProposalOrder export", "Export dialog"]]);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows the tab with the number 0 for a project without designs", async () => {
    await newDocument("Spec: CSV export format");
    await visit();
    expect(tab(/^Designs/)).toHaveTextContent(/^Designs0$/);
    expect(tab(/^Designs/)).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("designs-empty")).toHaveTextContent("No designs are linked yet.");
    expect(tab(/^Documents/)).toHaveTextContent(/^Documents1$/);
  });
});
