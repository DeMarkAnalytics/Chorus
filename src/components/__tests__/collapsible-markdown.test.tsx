// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CollapsibleMarkdown } from "@/components/collapsible-markdown";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

const markdown = "[Receipt](https://example.com/receipt)\n\n| Order |\n| --- |\n| 1042 |";

function setup() {
  const { container } = render(<CollapsibleMarkdown content={markdown} guardOutside />);
  const viewport = container.firstElementChild!.firstElementChild as HTMLDivElement;
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 80));
  const link = screen.getByRole("button", { name: "Receipt" });
  const tableButton = screen.getByTitle("View fullscreen");
  return { viewport, link, tableButton };
}

describe("CollapsibleMarkdown focus", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(160);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    ["link", 105],
    ["tableButton", 72],
  ] as const)("expands when the %s is clipped and keeps focus there", (target, top) => {
    const controls = setup();
    const control = controls[target];
    vi.spyOn(control, "getBoundingClientRect").mockReturnValue(new DOMRect(0, top, 24, 24));
    const scrollIntoView = vi.fn(() => expect(controls.viewport.style.maxHeight).toBe(""));
    Object.defineProperty(control, "scrollIntoView", { value: scrollIntoView });

    act(() => control.focus());

    expect(document.activeElement).toBe(control);
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "nearest", inline: "nearest" });
    expect(controls.viewport.style.maxHeight).toBe("");
    expect(screen.getByRole("button", { name: "common.showLess" })).toBeTruthy();
  });

  it("offers Show less when focus reveals a control just beyond the cutoff", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(81);
    const user = userEvent.setup();
    const { link, viewport } = setup();
    vi.spyOn(link, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 57, 100, 24));
    Object.defineProperty(link, "scrollIntoView", { value: vi.fn() });
    const toggle = screen.getByRole("button", { name: "common.showMore" });

    act(() => link.focus());
    expect(viewport.style.maxHeight).toBe("");
    expect(screen.getByRole("button", { name: "common.showLess" })).toBe(toggle);
    await user.click(toggle);
    expect(viewport.style.maxHeight).toBe("80px");
    expect(screen.getByRole("button", { name: "common.showMore" })).toBe(toggle);
    expect(document.activeElement).toBe(toggle);
  });

  it("keeps a visible link collapsed on focus and click and preserves the toggle", async () => {
    const user = userEvent.setup();
    const { link, viewport } = setup();
    vi.spyOn(link, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 56, 100, 24));

    act(() => link.focus());
    expect(document.activeElement).toBe(link);
    expect(viewport.style.maxHeight).toBe("80px");

    await user.click(link);
    expect(viewport.style.maxHeight).toBe("80px");
    const close = screen.getByRole("button", { name: "Close" });
    vi.spyOn(close, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 200, 24, 24));
    await user.click(close);
    expect(viewport.style.maxHeight).toBe("80px");

    await user.click(screen.getByRole("button", { name: "common.showMore" }));
    expect(viewport.style.maxHeight).toBe("");
    await user.click(screen.getByRole("button", { name: "common.showLess" }));
    expect(viewport.style.maxHeight).toBe("80px");
  });
});
