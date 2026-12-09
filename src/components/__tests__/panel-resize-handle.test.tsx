// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

import { PanelResizeHandle } from "@/components/panel-resize-handle";
import {
  PANEL_PERSIST_DELAY_MS,
  PANEL_WIDTH_STORAGE_KEY,
  useResizablePanelWidth,
  type PanelPair,
} from "@/hooks/use-resizable-panel-width";

function Harness({ pair, id = "panel" }: { pair?: PanelPair; id?: string }) {
  const { width, handleProps, isResizable } = useResizablePanelWidth({ pair });
  return (
    <div id={id} data-testid={id} style={isResizable ? { width } : undefined}>
      {isResizable && <PanelResizeHandle {...handleProps} aria-controls={id} />}
    </div>
  );
}

const captured = new Set<number>();

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  captured.clear();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1600 });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
  HTMLElement.prototype.setPointerCapture = vi.fn((id: number) => void captured.add(id));
  HTMLElement.prototype.releasePointerCapture = vi.fn((id: number) => void captured.delete(id));
  HTMLElement.prototype.hasPointerCapture = vi.fn((id: number) => captured.has(id));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const handle = () => screen.getByRole("separator");
const move = (el: HTMLElement, init: { pointerId: number; clientX: number }) => {
  fireEvent.pointerMove(el, init);
  act(() => void vi.advanceTimersToNextFrame());
};
const panelWidth = () => screen.getByTestId("panel").style.width;

describe("PanelResizeHandle", () => {
  it("exposes the window splitter contract", () => {
    render(<Harness />);
    const h = handle();
    expect(h.getAttribute("aria-orientation")).toBe("vertical");
    expect(h.getAttribute("aria-valuenow")).toBe("480");
    expect(h.getAttribute("aria-valuemin")).toBe("360");
    expect(h.getAttribute("aria-valuemax")).toBe("960");
    expect(h.getAttribute("aria-controls")).toBe("panel");
    expect(h.getAttribute("aria-label")).toBe("resizePanel");
    expect(h.tabIndex).toBe(0);
    h.focus();
    expect(document.activeElement).toBe(h);
  });

  it.each([
    ["ArrowLeft", false, 496],
    ["ArrowRight", false, 464],
    ["ArrowLeft", true, 544],
    ["ArrowRight", true, 416],
    ["Home", false, 360],
    ["End", false, 960],
  ])("%s (shift=%s) resizes to %ipx", (key, shiftKey, expected) => {
    render(<Harness />);
    fireEvent.keyDown(handle(), { key, shiftKey });
    expect(handle().getAttribute("aria-valuenow")).toBe(String(expected));
    expect(panelWidth()).toBe(`${expected}px`);
  });

  it("stays within limits on repeated keys", () => {
    render(<Harness />);
    for (let i = 0; i < 20; i++) fireEvent.keyDown(handle(), { key: "ArrowRight", shiftKey: true });
    expect(handle().getAttribute("aria-valuenow")).toBe("360");
    for (let i = 0; i < 20; i++) fireEvent.keyDown(handle(), { key: "ArrowLeft", shiftKey: true });
    expect(handle().getAttribute("aria-valuenow")).toBe("960");
  });

  it("coalesces pointer moves into one width update per frame", () => {
    render(<Harness />);
    const h = handle();
    const raf = vi.spyOn(window, "requestAnimationFrame");
    fireEvent.pointerDown(h, { pointerId: 5, button: 0, clientX: 1000 });
    fireEvent.pointerMove(h, { pointerId: 5, clientX: 990 });
    fireEvent.pointerMove(h, { pointerId: 5, clientX: 950 });
    expect(raf).toHaveBeenCalledTimes(1);
    expect(panelWidth()).toBe("480px");
    act(() => void vi.advanceTimersToNextFrame());
    expect(panelWidth()).toBe("530px");
  });

  it("applies a pending frame's position when the drag ends", () => {
    render(<Harness />);
    const h = handle();
    fireEvent.pointerDown(h, { pointerId: 6, button: 0, clientX: 1000 });
    fireEvent.pointerMove(h, { pointerId: 6, clientX: 900 });
    fireEvent.pointerUp(h, { pointerId: 6, clientX: 900 });
    expect(panelWidth()).toBe("580px");
    vi.advanceTimersByTime(PANEL_PERSIST_DELAY_MS);
    expect(window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY)).toBe("580");
  });

  it("keeps two open panels in step", () => {
    render(
      <>
        <Harness />
        <Harness />
      </>,
    );
    const [first] = screen.getAllByRole("separator");
    fireEvent.keyDown(first, { key: "End" });
    const panels = screen.getAllByTestId("panel");
    expect(panels.map((p) => p.style.width)).toEqual(["960px", "960px"]);
  });

  it("ignores unrelated keys", () => {
    render(<Harness />);
    fireEvent.keyDown(handle(), { key: "a" });
    fireEvent.keyDown(handle(), { key: "ArrowUp" });
    expect(handle().getAttribute("aria-valuenow")).toBe("480");
  });

  it("drags with pointer capture and saves once after the drag", () => {
    render(<Harness />);
    const h = handle();
    fireEvent.pointerDown(h, { pointerId: 7, button: 0, clientX: 1000 });
    expect(h.setPointerCapture).toHaveBeenCalledWith(7);

    move(h, { pointerId: 7, clientX: 900 });
    expect(panelWidth()).toBe("580px");
    move(h, { pointerId: 7, clientX: 0 });
    expect(panelWidth()).toBe("960px");
    move(h, { pointerId: 7, clientX: 1050 });
    expect(panelWidth()).toBe("430px");

    vi.advanceTimersByTime(PANEL_PERSIST_DELAY_MS);
    expect(window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY)).toBeNull();

    fireEvent.pointerUp(h, { pointerId: 7, clientX: 1050 });
    expect(h.releasePointerCapture).toHaveBeenCalledWith(7);
    vi.advanceTimersByTime(PANEL_PERSIST_DELAY_MS);
    expect(window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY)).toBe("430");

    move(h, { pointerId: 7, clientX: 500 });
    expect(panelWidth()).toBe("430px");
  });

  it("ends the drag on pointercancel and ignores other pointers and buttons", () => {
    render(<Harness />);
    const h = handle();
    fireEvent.pointerDown(h, { pointerId: 1, button: 2, clientX: 1000 });
    move(h, { pointerId: 1, clientX: 900 });
    expect(panelWidth()).toBe("480px");

    fireEvent.pointerDown(h, { pointerId: 2, button: 0, clientX: 1000 });
    move(h, { pointerId: 3, clientX: 900 });
    expect(panelWidth()).toBe("480px");
    move(h, { pointerId: 2, clientX: 960 });
    fireEvent.pointerCancel(h, { pointerId: 2 });
    vi.advanceTimersByTime(PANEL_PERSIST_DELAY_MS);
    expect(window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY)).toBe("520");
  });

  it("does not overwrite the saved width on a click without a move", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, "900");
    render(<Harness />);
    expect(panelWidth()).toBe("800px");
    fireEvent.pointerDown(handle(), { pointerId: 4, button: 0, clientX: 500 });
    fireEvent.pointerUp(handle(), { pointerId: 4, clientX: 500 });
    vi.advanceTimersByTime(PANEL_PERSIST_DELAY_MS);
    expect(window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY)).toBe("900");
  });

  it("does not overwrite the saved width on a key press at the limit", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, "900");
    render(<Harness />);
    fireEvent.keyDown(handle(), { key: "End" });
    fireEvent.keyDown(handle(), { key: "ArrowLeft" });
    vi.advanceTimersByTime(PANEL_PERSIST_DELAY_MS);
    expect(panelWidth()).toBe("800px");
    expect(window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY)).toBe("900");
  });

  it("does not lower the shared width for open panels on a drag that ends where it started", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, "900");
    render(<Harness />);
    const h = handle();
    fireEvent.pointerDown(h, { pointerId: 5, button: 0, clientX: 500 });
    move(h, { pointerId: 5, clientX: 500 });
    fireEvent.pointerUp(h, { pointerId: 5, clientX: 500 });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1600 });
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(panelWidth()).toBe("900px");
  });

  it("restores the shared preference after a drag that leaves and returns to its start", () => {
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, "900");
    render(
      <>
        <Harness pair="outer" id="outer" />
        <Harness pair="inner" id="inner" />
        <Harness id="solo" />
      </>,
    );
    // Paired panels cap at 640 on the 1600px viewport; an unpaired one shows the 900 preference.
    expect(screen.getByTestId("solo").style.width).toBe("900px");
    const h = screen.getAllByRole("separator")[0];
    fireEvent.pointerDown(h, { pointerId: 8, button: 0, clientX: 900 });
    move(h, { pointerId: 8, clientX: 920 });
    expect(screen.getByTestId("solo").style.width).toBe("620px");
    move(h, { pointerId: 8, clientX: 900 });
    fireEvent.pointerUp(h, { pointerId: 8, clientX: 900 });
    expect(screen.getByTestId("solo").style.width).toBe("900px");
  });

  it("caps two side-by-side panels at half the 80vw budget each", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, "700");
    render(
      <>
        <Harness pair="outer" id="outer" />
        <Harness pair="inner" id="inner" />
      </>,
    );
    expect(screen.getByTestId("outer").style.width).toBe("400px");
    expect(screen.getByTestId("inner").style.width).toBe("400px");
    fireEvent.keyDown(screen.getAllByRole("separator")[0], { key: "End" });
    expect(screen.getByTestId("inner").style.width).toBe("400px");
  });

  it("moves the docked inner panel's edge with the pointer, not twice as far", () => {
    render(<Harness pair="inner" id="inner" />);
    const h = handle();
    // The inner panel's left edge is at innerWidth - 2 * width.
    fireEvent.pointerDown(h, { pointerId: 6, button: 0, clientX: 1000 });
    move(h, { pointerId: 6, clientX: 900 });
    expect(screen.getByTestId("inner").style.width).toBe("530px");
  });
});
