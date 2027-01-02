// @vitest-environment jsdom
// The panel of a document says its type under the title: the gray square tag with the icon of the type,
// as on the row that opens the panel.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../../messages/en.json";
import { TYPE_TAG } from "@/lib/type-tag";

vi.mock("@/components/markdown-content", () => ({ MarkdownContent: () => null }));

import { DocumentPanel } from "../document-panel";

afterEach(cleanup);

describe("type of a document on its panel", () => {
  it.each([
    ["tech_design", en.documents.typeTechDesign, "lucide-drafting-compass"],
    ["report", en.documents.typeReport, "lucide-file-text"],
    // A type that the list does not know is "Other", with the plain file icon.
    ["memo", en.documents.typeOther, "lucide-file"],
  ])("shows '%s' as the gray square tag '%s' with its icon", (type, word, icon) => {
    render(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <DocumentPanel title="How it is built" type={type} content="Text" onClose={vi.fn()} />
      </NextIntlClientProvider>,
    );

    const tag = screen.getByText(word);
    expect(tag.getAttribute("data-slot")).toBe("badge");
    const classes = tag.className.split(" ");
    expect(classes).toEqual(expect.arrayContaining(TYPE_TAG.split(" ")));
    // A square tag, not the pill of a state: no round corners, no outline of its own, the usual font.
    expect(classes.filter((name) => name === "rounded-full" || name === "font-mono" || name === "border-border")).toEqual([]);
    const icons = [...tag.querySelectorAll("svg")];
    expect(icons).toHaveLength(1);
    expect(icons[0].classList.contains(icon)).toBe(true);
    expect(icons[0].getAttribute("aria-hidden")).toBe("true");
  });
});
