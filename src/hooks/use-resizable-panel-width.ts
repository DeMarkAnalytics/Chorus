"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

export const PANEL_WIDTH_STORAGE_KEY = "chorus.panel.width";
export const PANEL_DEFAULT_WIDTH = 480;
export const PANEL_MIN_WIDTH = 360;
export const PANEL_MAX_WIDTH = 960;
export const PANEL_MAX_VIEWPORT_RATIO = 0.8;
export const PANEL_KEY_STEP = 16;
export const PANEL_KEY_STEP_LARGE = 64;
export const PANEL_PERSIST_DELAY_MS = 250;
// Tailwind's `md` breakpoint; below it panels stay full width.
export const PANEL_RESIZABLE_QUERY = "(min-width: 768px)";

export function defaultPanelMaxWidth(): number {
  return Math.min(PANEL_MAX_VIEWPORT_RATIO * window.innerWidth, PANEL_MAX_WIDTH);
}

export interface UseResizablePanelWidthOptions {
  storageKey?: string;
  defaultWidth?: number;
  min?: number;
  /** Viewport-dependent upper limit, re-evaluated on window resize. */
  max?: () => number;
  /** Stored widths above this (or below `min`) are treated as invalid and ignored. */
  maxCap?: number;
}

export interface ResizeHandleBindings {
  role: "separator";
  "aria-orientation": "vertical";
  "aria-valuenow": number;
  "aria-valuemin": number;
  "aria-valuemax": number;
  tabIndex: 0;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onPointerMove: (e: PointerEvent<HTMLElement>) => void;
  onPointerUp: (e: PointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: PointerEvent<HTMLElement>) => void;
  onLostPointerCapture: (e: PointerEvent<HTMLElement>) => void;
}

export interface ResizablePanelWidth {
  width: number;
  isResizable: boolean;
  handleProps: ResizeHandleBindings;
}

function clamp(value: number, min: number, max: number): number {
  return Math.round(Math.min(Math.max(value, min), Math.max(min, max)));
}

export function readStoredPanelWidth(
  storageKey: string,
  min: number,
  maxCap: number,
): number | null {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(storageKey);
  } catch {
    return null;
  }
  if (raw === null) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > maxCap) return null;
  return value;
}

/**
 * Width state for a right-anchored side panel with a draggable left edge.
 * The returned `width` is always clamped to [min, max()]; `isResizable` is
 * false below the `md` breakpoint, where the panel should stay full width.
 */
export function useResizablePanelWidth({
  storageKey = PANEL_WIDTH_STORAGE_KEY,
  defaultWidth = PANEL_DEFAULT_WIDTH,
  min = PANEL_MIN_WIDTH,
  max = defaultPanelMaxWidth,
  maxCap = PANEL_MAX_WIDTH,
}: UseResizablePanelWidthOptions = {}): ResizablePanelWidth {
  const [preferred, setPreferred] = useState(defaultWidth);
  const [maxNow, setMaxNow] = useState(maxCap);
  const [isResizable, setIsResizable] = useState(false);

  const maxRef = useRef(max);
  maxRef.current = max;
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    current: number;
  } | null>(null);
  const pendingRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const maxWidth = Math.max(min, maxNow);
  const width = clamp(preferred, min, maxWidth);

  // Layout effect so the stored width applies before the first paint.
  useLayoutEffect(() => {
    setMaxNow(Math.round(maxRef.current()));
    const stored = readStoredPanelWidth(storageKey, min, maxCap);
    if (stored !== null) setPreferred(stored);

    const mql = window.matchMedia(PANEL_RESIZABLE_QUERY);
    setIsResizable(mql.matches);
    const onChange = (e: MediaQueryListEvent) => setIsResizable(e.matches);
    mql.addEventListener("change", onChange);
    // Rounded so sub-pixel resizes do not re-render.
    const onResize = () => setMaxNow(Math.round(maxRef.current()));
    window.addEventListener("resize", onResize);
    return () => {
      mql.removeEventListener("change", onChange);
      window.removeEventListener("resize", onResize);
    };
  }, [storageKey, min, maxCap]);

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (pendingRef.current === null) return;
    const value = pendingRef.current;
    pendingRef.current = null;
    try {
      window.localStorage.setItem(storageKey, String(value));
    } catch {
      // Storage unavailable (private mode, quota): the width just isn't remembered.
    }
  }, [storageKey]);

  const persist = useCallback(
    (value: number) => {
      pendingRef.current = value;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(flush, PANEL_PERSIST_DELAY_MS);
    },
    [flush],
  );

  useEffect(() => flush, [flush]);

  const commit = useCallback(
    (next: number, save: boolean) => {
      const value = clamp(next, min, maxRef.current());
      setPreferred(value);
      if (save) persist(value);
      return value;
    },
    [min, persist],
  );

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      const step = e.shiftKey ? PANEL_KEY_STEP_LARGE : PANEL_KEY_STEP;
      let next: number;
      switch (e.key) {
        // The handle sits on the panel's left edge: moving it left widens the panel.
        case "ArrowLeft":
          next = width + step;
          break;
        case "ArrowRight":
          next = width - step;
          break;
        case "Home":
          next = min;
          break;
        case "End":
          next = maxRef.current();
          break;
        default:
          return;
      }
      e.preventDefault();
      commit(next, true);
    },
    [commit, min, width],
  );

  const onPointerDown = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startWidth: width,
        current: width,
      };
    },
    [width],
  );

  const onPointerMove = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      drag.current = commit(drag.startWidth + (drag.startX - e.clientX), false);
    },
    [commit],
  );

  const endDrag = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      dragRef.current = null;
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      persist(drag.current);
    },
    [persist],
  );

  return {
    width,
    isResizable,
    handleProps: {
      role: "separator",
      "aria-orientation": "vertical",
      "aria-valuenow": width,
      "aria-valuemin": min,
      "aria-valuemax": maxWidth,
      tabIndex: 0,
      onKeyDown,
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onLostPointerCapture: endDrag,
    },
  };
}
