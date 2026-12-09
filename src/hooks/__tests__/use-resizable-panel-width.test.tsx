// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  PANEL_PERSIST_DELAY_MS,
  PANEL_WIDTH_STORAGE_KEY,
  readStoredPanelWidth,
  useResizablePanelWidth,
} from "@/hooks/use-resizable-panel-width";

let mediaMatches = true;
const mediaListeners = new Set<(e: MediaQueryListEvent) => void>();

function setViewport(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
}

function setMedia(matches: boolean) {
  mediaMatches = matches;
  for (const l of mediaListeners) l({ matches } as MediaQueryListEvent);
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  mediaListeners.clear();
  mediaMatches = true;
  setViewport(1600);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      get matches() {
        return mediaMatches;
      },
      media: query,
      addEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => mediaListeners.add(l),
      removeEventListener: (_: string, l: (e: MediaQueryListEvent) => void) =>
        mediaListeners.delete(l),
    })),
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const key = (k: string, shiftKey = false) =>
  ({ key: k, shiftKey, preventDefault: vi.fn() }) as unknown as React.KeyboardEvent<HTMLElement>;

describe("useResizablePanelWidth", () => {
  it("defaults to 480 with min 360 and max min(80vw, 960)", () => {
    const { result } = renderHook(() => useResizablePanelWidth());
    expect(result.current.width).toBe(480);
    expect(result.current.handleProps["aria-valuemin"]).toBe(360);
    expect(result.current.handleProps["aria-valuemax"]).toBe(960);

    setViewport(1000);
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(result.current.handleProps["aria-valuemax"]).toBe(800);
  });

  it("restores a stored width on mount", () => {
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, "700");
    const { result } = renderHook(() => useResizablePanelWidth());
    expect(result.current.width).toBe(700);
  });

  it.each(["abc", "", "NaN", "Infinity", "-5", "100", "359", "961", "1e9"])(
    "ignores invalid or out-of-range stored value %j",
    (raw) => {
      window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, raw);
      const { result } = renderHook(() => useResizablePanelWidth());
      expect(result.current.width).toBe(480);
    },
  );

  it("ignores storage that throws", () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(readStoredPanelWidth(PANEL_WIDTH_STORAGE_KEY, 360, 960)).toBeNull();
    spy.mockRestore();
  });

  it("clamps a stored width on read to the current viewport max", () => {
    setViewport(1000);
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, "900");
    const { result } = renderHook(() => useResizablePanelWidth());
    expect(result.current.width).toBe(800);
  });

  it("clamps on window resize and recovers the preferred width when the window grows", () => {
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, "900");
    const { result } = renderHook(() => useResizablePanelWidth());
    expect(result.current.width).toBe(900);

    setViewport(800);
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(result.current.width).toBe(640);

    setViewport(1600);
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(result.current.width).toBe(900);
  });

  it("persists debounced under the shared key, once after a burst of changes", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { result } = renderHook(() => useResizablePanelWidth());
    act(() => result.current.handleProps.onKeyDown(key("ArrowLeft")));
    act(() => result.current.handleProps.onKeyDown(key("ArrowLeft")));
    act(() => result.current.handleProps.onKeyDown(key("ArrowLeft")));
    expect(setItem).not.toHaveBeenCalled();

    act(() => void vi.advanceTimersByTime(PANEL_PERSIST_DELAY_MS));
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY)).toBe("528");
    setItem.mockRestore();
  });

  it("flushes a pending write on unmount", () => {
    const { result, unmount } = renderHook(() => useResizablePanelWidth());
    act(() => result.current.handleProps.onKeyDown(key("ArrowRight")));
    unmount();
    expect(window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY)).toBe("464");
  });

  it("shares one width across panels", () => {
    const first = renderHook(() => useResizablePanelWidth());
    act(() => first.result.current.handleProps.onKeyDown(key("End")));
    first.unmount();
    const second = renderHook(() => useResizablePanelWidth());
    expect(second.result.current.width).toBe(960);
  });

  it("is not resizable below the md breakpoint and follows breakpoint changes", () => {
    mediaMatches = false;
    const { result } = renderHook(() => useResizablePanelWidth());
    expect(result.current.isResizable).toBe(false);
    expect(window.matchMedia).toHaveBeenCalledWith("(min-width: 768px)");

    act(() => setMedia(true));
    expect(result.current.isResizable).toBe(true);
    act(() => setMedia(false));
    expect(result.current.isResizable).toBe(false);
  });

  it("follows a width saved by another tab", () => {
    const { result } = renderHook(() => useResizablePanelWidth());
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, "640");
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: PANEL_WIDTH_STORAGE_KEY })));
    expect(result.current.width).toBe(640);
  });
});
