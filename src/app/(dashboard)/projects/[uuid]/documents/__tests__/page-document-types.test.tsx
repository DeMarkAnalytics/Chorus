// @vitest-environment jsdom
//
// The Documents page shows nine types of document. Each has a filter, and each card has a gray tag with the icon and
// the name of its type. The page and the grid are real. The services, the "New Document" dialog and what a document
// card loads (presence, export, open questions) are stubbed.

import "@testing-library/jest-dom/vitest";
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider, createTranslator } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../messages/en.json";
import ja from "../../../../../../../messages/ja.json";
import ko from "../../../../../../../messages/ko.json";
import zh from "../../../../../../../messages/zh.json";

process.env.TZ = "UTC";

const mocks = vi.hoisted(() => ({
  pageAccess: vi.fn(),
  listDocuments: vi.fn(),
  listSources: vi.fn(),
  translator: { t: null as unknown },
}));

vi.mock("next-intl/server", () => ({ getTranslations: async () => mocks.translator.t }));
vi.mock("next/link", () => import("@/__test-utils__/next-link"));
vi.mock("../../access-guard", () => ({ requireProjectPageAccess: mocks.pageAccess }));
vi.mock("@/lib/logger", () => ({ default: { child: () => ({ warn: vi.fn() }) } }));
vi.mock("@/services/document.service", () => ({ listDocuments: mocks.listDocuments }));
vi.mock("@/services/design-plugins/project-designs.service", () => ({
  listProjectDesigns: vi.fn(),
  listProjectDesignSources: mocks.listSources,
  PROJECT_DESIGNS_LIMIT: 500,
}));
vi.mock("../create-document-dialog", () => ({ CreateDocumentDialog: () => <button type="button">New Document</button> }));
vi.mock("@/components/ui/presence-indicator", () => ({ PresenceIndicator: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/export-dropdown", () => ({ ExportDropdown: () => <button type="button">Export</button> }));
vi.mock("@/hooks/use-open-question-targets", () => ({ useOpenQuestionTargets: () => new Set<string>() }));
vi.mock("@/components/animated-empty-state", () => ({ AnimatedEmptyState: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { TYPE_TAG } from "@/lib/type-tag";
import DocumentsPage from "../page";
import { docType, docTypeConfig } from "../doc-type-config";

const PROJECT = "00000000-0000-4000-8000-0000000000aa";
const BASE = `/projects/${PROJECT}/documents`;
const messages = { en, zh, ja, ko };
type Locale = keyof typeof messages;

/** The types in the order of the filter row, each with the key of its name and the name of its icon. */
const TYPES = [
  ["prd", "typePrd", "clipboard-list"],
  ["tech_design", "typeTechDesign", "drafting-compass"],
  ["adr", "typeAdr", "scale"],
  ["spec", "typeSpec", "file-pen"],
  ["guide", "typeGuide", "book-marked"],
  ["design", "typeDesign", "palette"],
  ["note", "typeNote", "book-open"],
  ["report", "typeReport", "file-text"],
  ["other", "typeOther", "file"],
] as const;

// One document of each type, and one with a type that the page does not know.
const DOCUMENTS = [
  ...TYPES.map(([type], index) => ({ uuid: `doc-${type}`, title: `Document ${type}`, type, version: 1, updatedAt: `2026-12-${28 - index}T10:00:00.000Z` })),
  { uuid: "doc-memo", title: "Document memo", type: "memo", version: 1, updatedAt: "2026-12-01T10:00:00.000Z" },
];

async function visit(type?: string, locale: Locale = "en") {
  mocks.translator.t = createTranslator({ locale, messages: messages[locale] });
  mocks.pageAccess.mockResolvedValue({ auth: { type: "user", companyUuid: "company", actorUuid: "viewer", designer: false }, project: { uuid: PROJECT }, accessLevel: "editor" });
  return render(
    <NextIntlClientProvider locale={locale} messages={messages[locale]} timeZone="UTC">
      {await DocumentsPage({ params: Promise.resolve({ uuid: PROJECT }), searchParams: Promise.resolve(type ? { type } : {}) })}
    </NextIntlClientProvider>,
  );
}

const filterRow = () => screen.getAllByRole("link").find((link) => link.getAttribute("href") === BASE)!.parentElement!;
const filters = () => within(filterRow()).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]);
const cards = () => Array.from(document.querySelectorAll<HTMLElement>(".grid [data-slot=card]"));
const tagOf = (card: HTMLElement) => card.querySelector<HTMLElement>("[data-slot=badge]")!;
/** The name of a lucide icon, as the library writes it into the class of the drawing. */
const iconName = (icon: Element | null) => Array.from(icon?.classList ?? []).find((name) => name.startsWith("lucide-"))?.replace("lucide-", "");
const cardOf = (title: string) => screen.getByRole("heading", { name: title }).closest<HTMLElement>("[data-slot=card]")!;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listDocuments.mockResolvedValue({ documents: DOCUMENTS, total: DOCUMENTS.length });
  mocks.listSources.mockResolvedValue({ total: 0, newestOnly: false, sources: [] });
});
afterEach(cleanup);

describe("Documents page: the nine types of document", () => {
  it.each(Object.keys(messages) as Locale[])("has one filter for each type, in the order of the design, with its name in %s", async (locale) => {
    await visit(undefined, locale);
    const t = createTranslator({ locale, messages: messages[locale], namespace: "documents" });
    expect(filters()).toEqual([
      [`${t("all")} (10)`, BASE],
      ...TYPES.map(([type, key]) => [`${t(key)} (1)`, `${BASE}?type=${type}`]),
    ]);
    // A name that is missing in a language would be printed as its key.
    for (const [, key] of TYPES) expect(t(key)).not.toContain("documents.");
  });

  it.each(["tech_design", "adr", "guide"])("shows only the documents of the type under ?type=%s", async (type) => {
    await visit(type);
    expect(cards().map((card) => card.querySelector("h3")!.textContent)).toEqual([`Document ${type}`]);
    const current = within(filterRow()).getAllByRole("link").filter((link) => link.hasAttribute("aria-current"));
    expect(current.map((link) => link.getAttribute("href"))).toEqual([`${BASE}?type=${type}`]);
  });

  it("gives each card the name and the icon of its type, on the tile and in the tag", async () => {
    await visit();
    const t = createTranslator({ locale: "en", messages: en, namespace: "documents" });
    for (const [type, key, icon] of TYPES) {
      const card = cardOf(`Document ${type}`);
      const tag = tagOf(card);
      expect(tag.textContent, type).toBe(t(key));
      expect(iconName(tag.querySelector("svg")), type).toBe(icon);
      expect(iconName(card.querySelector("svg")), type).toBe(icon);
    }
    // Every type has an icon of its own.
    expect(new Set(TYPES.map(([type]) => docTypeConfig[type].icon)).size).toBe(TYPES.length);
  });

  it("draws every tag gray with square corners, so no type has a color of its own", async () => {
    await visit();
    const tags = cards().map(tagOf);
    expect(tags).toHaveLength(DOCUMENTS.length);
    expect(new Set(tags.map((tag) => tag.className)).size).toBe(1);
    expect(TYPE_TAG.split(" ")).toEqual(["rounded-sm", "bg-secondary", "text-muted-foreground"]);
    for (const tag of tags) {
      expect(tag).toHaveClass(...TYPE_TAG.split(" "));
      // The pill of a state is round and has an outline; a type tag has neither.
      expect(tag).not.toHaveClass("rounded-full");
      expect(tag).toHaveClass("border-transparent");
    }
  });

  it("shows a type that it does not know as \"Other\", and gives it no filter", async () => {
    await visit();
    const tag = tagOf(cardOf("Document memo"));
    expect(tag.textContent).toBe("Other");
    expect(iconName(tag.querySelector("svg"))).toBe("file");
    expect(filters().map(([, href]) => href)).not.toContain(`${BASE}?type=memo`);
    expect(docType("memo")).toBe(docTypeConfig.other);
    // A name that every object has is not a type.
    expect(docType("toString")).toBe(docTypeConfig.other);
  });
});
