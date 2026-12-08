// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

import { PanelResizeHandle } from "@/components/panel-resize-handle";
import {
  PANEL_PERSIST_DELAY_MS,
  PANEL_WIDTH_STORAGE_KEY,
  useResizablePanelWidth,
} from "@/hooks/use-resizable-panel-width";

function Harness() {
  const { width, handleProps, isResizable } = useResizablePanelWidth();
  return (
    <div id="panel" data-testid="panel" style={isResizable ? { width } : undefined}>
      {isResizable && <PanelResizeHandle {...handleProps} aria-controls="panel" />}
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
  vi.useRealTimers();
});

const handle = () => screen.getByRole("separator");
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

    fireEvent.pointerMove(h, { pointerId: 7, clientX: 900 });
    expect(panelWidth()).toBe("580px");
    fireEvent.pointerMove(h, { pointerId: 7, clientX: 0 });
    expect(panelWidth()).toBe("960px");
    fireEvent.pointerMove(h, { pointerId: 7, clientX: 1050 });
    expect(panelWidth()).toBe("430px");

    vi.advanceTimersByTime(PANEL_PERSIST_DELAY_MS);
    expect(window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY)).toBeNull();

    fireEvent.pointerUp(h, { pointerId: 7, clientX: 1050 });
    expect(h.releasePointerCapture).toHaveBeenCalledWith(7);
    vi.advanceTimersByTime(PANEL_PERSIST_DELAY_MS);
    expect(window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY)).toBe("430");

    fireEvent.pointerMove(h, { pointerId: 7, clientX: 500 });
    expect(panelWidth()).toBe("430px");
  });

  it("ends the drag on pointercancel and ignores other pointers and buttons", () => {
    render(<Harness />);
    const h = handle();
    fireEvent.pointerDown(h, { pointerId: 1, button: 2, clientX: 1000 });
    fireEvent.pointerMove(h, { pointerId: 1, clientX: 900 });
    expect(panelWidth()).toBe("480px");

    fireEvent.pointerDown(h, { pointerId: 2, button: 0, clientX: 1000 });
    fireEvent.pointerMove(h, { pointerId: 3, clientX: 900 });
    expect(panelWidth()).toBe("480px");
    fireEvent.pointerMove(h, { pointerId: 2, clientX: 960 });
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
});
