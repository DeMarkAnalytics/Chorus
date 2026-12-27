// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MarkdownContent } from "@/components/markdown-content";
import en from "../../../messages/en.json";

const code = "~~~js\n  const answer = 42;\n~~~";
const table = "| Item | Count |\n| --- | --- |\n| Alpha | 42 |";
const link = "https://example.org/path";

function renderMarkdown(markdown: string) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MarkdownContent>{markdown}</MarkdownContent>
    </NextIntlClientProvider>,
  );
}

function setClipboard(clipboard?: Partial<Pick<Clipboard, "writeText" | "write">>) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
}

function mockSelectionCopy() {
  const data = new Map<string, string>();
  document.execCommand = vi.fn(() => {
    const event = Object.assign(new Event("copy", { bubbles: true, cancelable: true }), {
      clipboardData: { setData: (type: string, payload: string) => data.set(type, payload) },
    });
    document.dispatchEvent(event);
    return event.defaultPrevented;
  });
  return data;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(document, "execCommand");
});

describe("Markdown copy", () => {
  it("shows code copy success only after the secure clipboard write resolves", async () => {
    let finishCopy!: () => void;
    const writeText = vi.fn(() => new Promise<void>((resolve) => { finishCopy = resolve; }));
    setClipboard({ writeText });
    renderMarkdown(code);

    const button = screen.getByTitle("Copy Code");
    const originalIcon = button.firstElementChild?.outerHTML;
    fireEvent.click(button);

    expect(writeText).toHaveBeenCalledExactlyOnceWith("  const answer = 42;\n");
    expect(button.firstElementChild?.outerHTML).toBe(originalIcon);

    await act(async () => { finishCopy(); });
    expect(button.firstElementChild?.outerHTML).not.toBe(originalIcon);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["Markdown", "| Item | Count |\n| --- | --- |\n| Alpha | 42 |"],
    ["CSV", "Item,Count\nAlpha,42"],
    ["TSV", "Item\tCount\nAlpha\t42"],
  ])("copies table %s and HTML without the Clipboard API", async (format, expected) => {
    setClipboard();
    const data = mockSelectionCopy();
    renderMarkdown(table);

    fireEvent.click(screen.getByTitle("Copy table"));
    const option = screen.getByTitle(`Copy table as ${format}`);
    await act(async () => { fireEvent.click(option); });

    expect(data.get("text/plain")).toBe(expected);
    expect(data.get("text/html")).toBe(document.querySelector("table")?.outerHTML);
    expect(screen.queryByTitle(`Copy table as ${format}`)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("copies the table inside its fullscreen portal", async () => {
    setClipboard();
    const data = mockSelectionCopy();
    renderMarkdown(table);

    fireEvent.click(screen.getByTitle("View fullscreen"));
    const dialog = within(screen.getByRole("dialog", { name: "View fullscreen" }));
    fireEvent.click(dialog.getByTitle("Copy table"));
    await act(async () => { fireEvent.click(dialog.getByTitle("Copy table as CSV")); });

    expect(data.get("text/plain")).toBe("Item,Count\nAlpha,42");
    expect(data.get("text/html")).toBe(dialog.getByRole("table").outerHTML);
  });

  it("disables table format choices until the current write settles", async () => {
    let finishCopy!: () => void;
    const write = vi.fn(() => new Promise<void>((resolve) => { finishCopy = resolve; }));
    setClipboard({ write });
    vi.stubGlobal("ClipboardItem", class {});
    renderMarkdown(table);

    fireEvent.click(screen.getByTitle("Copy table"));
    fireEvent.click(screen.getByTitle("Copy table as CSV"));

    for (const format of ["Markdown", "CSV", "TSV"]) {
      expect(screen.getByTitle(`Copy table as ${format}`)).toBeDisabled();
    }
    expect(write).toHaveBeenCalledTimes(1);

    await act(async () => { finishCopy(); });
    expect(screen.queryByTitle("Copy table as TSV")).toBeNull();
    fireEvent.click(screen.getByTitle("Copy table"));
    expect(screen.getByTitle("Copy table as TSV")).toBeEnabled();
  });

  it("keeps the code copy icon and shows a localized error when copying is blocked", async () => {
    setClipboard();
    document.execCommand = vi.fn(() => false);
    renderMarkdown(code);

    const button = screen.getByTitle("Copy Code");
    const originalIcon = button.firstElementChild?.outerHTML;
    await act(async () => { fireEvent.click(button); });

    expect(document.execCommand).toHaveBeenCalledExactlyOnceWith("copy");
    expect(button.firstElementChild?.outerHTML).toBe(originalIcon);
    expect(screen.getByRole("alert")).toHaveTextContent(en.common.copyFailed);
  });

  it("respects rejection from an available Clipboard API", async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error("Clipboard access denied")) });
    const fallback = mockSelectionCopy();
    renderMarkdown(code);

    await act(async () => { fireEvent.click(screen.getByTitle("Copy Code")); });

    expect(document.execCommand).not.toHaveBeenCalled();
    expect(fallback.size).toBe(0);
    expect(screen.getByRole("alert")).toHaveTextContent(en.common.copyFailed);
  });

  it("shows a failed table copy inside the fullscreen portal", async () => {
    setClipboard();
    document.execCommand = vi.fn(() => false);
    renderMarkdown(table);

    fireEvent.click(screen.getByTitle("View fullscreen"));
    const dialog = within(screen.getByRole("dialog", { name: "View fullscreen" }));
    fireEvent.click(dialog.getByTitle("Copy table"));
    await act(async () => { fireEvent.click(dialog.getByTitle("Copy table as CSV")); });

    expect(dialog.getByRole("alert")).toHaveTextContent(en.common.copyFailed);
  });

  it("shows a failed link copy inside the external-link confirmation", async () => {
    setClipboard();
    document.execCommand = vi.fn(() => false);
    renderMarkdown(`[External site](${link})`);

    fireEvent.click(screen.getByRole("button", { name: "External site" }));
    const confirmation = within(screen.getByRole("button", { name: /Open external link/ }));
    await act(async () => { fireEvent.click(confirmation.getByRole("button", { name: "Copy link" })); });

    expect(confirmation.getByRole("alert")).toHaveTextContent(en.common.copyFailed);
    expect(confirmation.queryByRole("button", { name: "Copied" })).toBeNull();
  });

  it("starts a reopened link dialog without feedback from a dismissed copy", async () => {
    let rejectCopy!: (error: Error) => void;
    const writeText = vi.fn(() => new Promise<void>((_, reject) => { rejectCopy = reject; }));
    setClipboard({ writeText });
    renderMarkdown(`[External site](${link})`);

    const open = () => fireEvent.click(screen.getByRole("button", { name: "External site" }));
    open();
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    fireEvent.click(screen.getByTitle("Close"));

    await act(async () => { rejectCopy(new Error("Clipboard access denied")); });
    open();

    const confirmation = within(screen.getByRole("button", { name: /Open external link/ }));
    expect(confirmation.queryByRole("alert")).toBeNull();
    expect(confirmation.getByRole("button", { name: "Copy link" })).toBeEnabled();
  });

  it("copies external links from the Streamdown confirmation on plain HTTP", async () => {
    setClipboard();
    const data = mockSelectionCopy();
    renderMarkdown(`[External site](${link})`);

    fireEvent.click(screen.getByRole("button", { name: "External site" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy link" })); });

    expect(data.get("text/plain")).toBe(link);
    expect(screen.getByRole("button", { name: "Copied" })).toBeVisible();
  });
});
