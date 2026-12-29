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

const resizeCallbacks = new Map<Element, () => void>();

describe("CollapsibleMarkdown focus", () => {
  beforeEach(() => {
    resizeCallbacks.clear();
    vi.stubGlobal("ResizeObserver", class {
      constructor(private readonly measure: () => void) {}
      observe(element: Element) { resizeCallbacks.set(element, this.measure); }
      disconnect() {}
    });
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

  it("keeps the toggle when the content exceeds the cutoff by a fraction of a pixel", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(80);
    const computedStyle = window.getComputedStyle.bind(window);
    const user = userEvent.setup();
    const { link, viewport } = setup();
    vi.mocked(viewport.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 285, 76));
    vi.spyOn(viewport.lastElementChild!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 285, 76.24));
    vi.spyOn(link, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 53.44, 95, 22.8));
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) =>
      element === viewport ? { height: "80.25px" } as CSSStyleDeclaration : computedStyle(element),
    );
    Object.defineProperty(link, "scrollIntoView", { value: vi.fn() });

    act(() => resizeCallbacks.get(viewport)!());
    act(() => link.focus());
    const toggle = screen.getByRole("button", { name: "common.showLess" });
    await user.click(toggle);
    expect(screen.getByRole("button", { name: "common.showMore" })).toBe(toggle);
    expect(document.activeElement).toBe(toggle);
  });

  it("removes the toggle if expanded content fits after a resize", async () => {
    const user = userEvent.setup();
    const { viewport } = setup();
    await user.click(screen.getByRole("button", { name: "common.showMore" }));
    expect(screen.getByRole("button", { name: "common.showLess" })).toBeTruthy();

    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(60);
    act(() => resizeCallbacks.get(viewport)!());

    expect(screen.queryByRole("button", { name: "common.showLess" })).toBeNull();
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
