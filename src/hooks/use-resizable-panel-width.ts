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

export function panelMaxWidth(maxWidth: number = PANEL_MAX_WIDTH): number {
  return Math.round(Math.min(PANEL_MAX_VIEWPORT_RATIO * window.innerWidth, maxWidth));
}

export interface UseResizablePanelWidthOptions {
  storageKey?: string;
  defaultWidth?: number;
  min?: number;
  /** Hard ceiling. The live max is min(80vw, maxWidth); stored values outside [min, maxWidth] are ignored. */
  maxWidth?: number;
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
  maxWidth: number,
): number | null {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(storageKey);
  } catch {
    return null;
  }
  if (raw === null) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > maxWidth) return null;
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
  maxWidth = PANEL_MAX_WIDTH,
}: UseResizablePanelWidthOptions = {}): ResizablePanelWidth {
  const [preferred, setPreferred] = useState(defaultWidth);
  const [maxNow, setMaxNow] = useState(maxWidth);
  const [isResizable, setIsResizable] = useState(false);

  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    current: number;
  } | null>(null);
  const pendingRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const upper = Math.max(min, maxNow);
  const width = clamp(preferred, min, upper);

  // Layout effect so the stored width applies before the first paint.
  useLayoutEffect(() => {
    setMaxNow(panelMaxWidth(maxWidth));
    const stored = readStoredPanelWidth(storageKey, min, maxWidth);
    if (stored !== null) setPreferred(stored);

    const mql = window.matchMedia(PANEL_RESIZABLE_QUERY);
    setIsResizable(mql.matches);
    const onChange = (e: MediaQueryListEvent) => setIsResizable(e.matches);
    mql.addEventListener("change", onChange);
    const onResize = () => setMaxNow(panelMaxWidth(maxWidth));
    window.addEventListener("resize", onResize);
    return () => {
      mql.removeEventListener("change", onChange);
      window.removeEventListener("resize", onResize);
    };
  }, [storageKey, min, maxWidth]);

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
      const value = clamp(next, min, panelMaxWidth(maxWidth));
      setPreferred(value);
      if (save) persist(value);
      return value;
    },
    [min, maxWidth, persist],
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
          next = panelMaxWidth(maxWidth);
          break;
        default:
          return;
      }
      e.preventDefault();
      // At a limit the key changes nothing; saving would overwrite a larger clamped preference.
      if (clamp(next, min, panelMaxWidth(maxWidth)) === width) return;
      commit(next, true);
    },
    [commit, min, maxWidth, width],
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
      // A click without a move must not overwrite a larger saved width with a clamped one.
      if (drag.current !== drag.startWidth) persist(drag.current);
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
      "aria-valuemax": upper,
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
