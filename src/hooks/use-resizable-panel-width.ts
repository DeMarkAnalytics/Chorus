"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

export const PANEL_WIDTH_STORAGE_KEY = "chorus.panel.width";
export const PANEL_DEFAULT_WIDTH = 480;
// PANEL_DEFAULT_WIDTH as a literal Tailwind class: the width before the hook's layout effect runs.
export const PANEL_DEFAULT_WIDTH_CLASS = "md:w-[480px]";
export const PANEL_MIN_WIDTH = 360;
export const PANEL_MAX_WIDTH = 960;
export const PANEL_MAX_VIEWPORT_RATIO = 0.8;
export const PANEL_KEY_STEP = 16;
export const PANEL_KEY_STEP_LARGE = 64;
export const PANEL_PERSIST_DELAY_MS = 250;
// Tailwind's `md` breakpoint; below it panels stay full width.
export const PANEL_RESIZABLE_QUERY = "(min-width: 768px)";

/** Side-by-side role: `outer` is anchored at the right edge, `inner` is docked to its left. */
export type PanelPair = "outer" | "inner";

export function panelMaxWidth(maxWidth: number = PANEL_MAX_WIDTH, pair?: PanelPair): number {
  // Two panels side by side share the single panel's 80vw budget.
  const ratio = pair ? PANEL_MAX_VIEWPORT_RATIO / 2 : PANEL_MAX_VIEWPORT_RATIO;
  return Math.round(Math.min(ratio * window.innerWidth, maxWidth));
}

export interface UseResizablePanelWidthOptions {
  storageKey?: string;
  defaultWidth?: number;
  min?: number;
  /** Hard ceiling. The live max is min(80vw, or 40vw when paired, maxWidth); stored values outside [min, maxWidth] are ignored. */
  maxWidth?: number;
  /** Set while two panels are side by side; both share one width. */
  pair?: PanelPair;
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

// One live preferred width per storage key, shared by every mounted panel so panels open
// side by side resize together. Dropped when the last panel unmounts.
interface WidthStore {
  value: number | null;
  loaded: boolean;
  listeners: Set<() => void>;
  onStorage: (e: StorageEvent) => void;
}
const widthStores = new Map<string, WidthStore>();

function widthStore(storageKey: string): WidthStore {
  let store = widthStores.get(storageKey);
  if (!store) {
    const created: WidthStore = {
      value: null,
      loaded: false,
      listeners: new Set(),
      onStorage: (e) => {
        if (e.key !== storageKey) return;
        created.loaded = false;
        created.listeners.forEach((l) => l());
      },
    };
    store = created;
    widthStores.set(storageKey, store);
  }
  return store;
}

function subscribeWidth(storageKey: string, listener: () => void): () => void {
  const store = widthStore(storageKey);
  if (store.listeners.size === 0) window.addEventListener("storage", store.onStorage);
  store.listeners.add(listener);
  return () => {
    store.listeners.delete(listener);
    if (store.listeners.size > 0) return;
    window.removeEventListener("storage", store.onStorage);
    widthStores.delete(storageKey);
  };
}

function readSharedWidth(storageKey: string, min: number, maxWidth: number): number | null {
  const store = widthStore(storageKey);
  if (!store.loaded) {
    store.value = readStoredPanelWidth(storageKey, min, maxWidth);
    store.loaded = true;
  }
  return store.value;
}

function writeSharedWidth(storageKey: string, value: number): void {
  const store = widthStore(storageKey);
  store.value = value;
  store.loaded = true;
  store.listeners.forEach((l) => l());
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
  pair,
}: UseResizablePanelWidthOptions = {}): ResizablePanelWidth {
  const subscribe = useCallback((l: () => void) => subscribeWidth(storageKey, l), [storageKey]);
  const shared = useSyncExternalStore(
    subscribe,
    () => readSharedWidth(storageKey, min, maxWidth),
    () => null,
  );
  const preferred = shared ?? defaultWidth;
  const [maxNow, setMaxNow] = useState(maxWidth);
  const [isResizable, setIsResizable] = useState(false);

  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    startPreferred: number;
    lastX: number;
    current: number;
  } | null>(null);
  const frameRef = useRef<number | null>(null);
  const pendingRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const upper = Math.max(min, maxNow);
  const width = clamp(preferred, min, upper);

  // Layout effect so the viewport limits apply before the first paint.
  useLayoutEffect(() => {
    setMaxNow(panelMaxWidth(maxWidth, pair));
    // Environments without matchMedia (jsdom) get the full-width, non-resizable layout.
    const mql = typeof window.matchMedia === "function" ? window.matchMedia(PANEL_RESIZABLE_QUERY) : null;
    setIsResizable(mql?.matches ?? false);
    const onChange = (e: MediaQueryListEvent) => setIsResizable(e.matches);
    mql?.addEventListener("change", onChange);
    const onResize = () => setMaxNow(panelMaxWidth(maxWidth, pair));
    window.addEventListener("resize", onResize);
    return () => {
      mql?.removeEventListener("change", onChange);
      window.removeEventListener("resize", onResize);
    };
  }, [maxWidth, pair]);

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
  useEffect(
    () => () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    },
    [],
  );

  const clampWidth = useCallback(
    (next: number) => clamp(next, min, panelMaxWidth(maxWidth, pair)),
    [min, maxWidth, pair],
  );

  const commit = useCallback(
    (next: number, save: boolean) => {
      const value = clampWidth(next);
      writeSharedWidth(storageKey, value);
      if (save) persist(value);
      return value;
    },
    [storageKey, clampWidth, persist],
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
          next = panelMaxWidth(maxWidth, pair);
          break;
        default:
          return;
      }
      e.preventDefault();
      // At a limit the key changes nothing; saving would overwrite a larger clamped preference.
      if (clampWidth(next) === width) return;
      commit(next, true);
    },
    [commit, clampWidth, min, maxWidth, pair, width],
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
        startPreferred: preferred,
        lastX: e.clientX,
        current: width,
      };
    },
    [width, preferred],
  );

  // The inner panel's left edge sits at 2x the shared width, so it moves half as much.
  const applyDrag = useCallback(
    (d: NonNullable<typeof dragRef.current>) => {
      const delta = d.startX - d.lastX;
      const next = d.startWidth + (pair === "inner" ? delta / 2 : delta);
      // A no-op move must not write the clamped width over a larger shared preference.
      if (clampWidth(next) === d.current) return;
      d.current = commit(next, false);
    },
    [commit, clampWidth, pair],
  );

  const onPointerMove = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      drag.lastX = e.clientX;
      if (frameRef.current !== null) return;
      // At most one width update per frame, however fast the pointer reports.
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null;
        const d = dragRef.current;
        if (d) applyDrag(d);
      });
    },
    [applyDrag],
  );

  const endDrag = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      dragRef.current = null;
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
        applyDrag(drag);
      }
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      // A drag that ends where it started must not leave a clamped width over a larger preference.
      if (drag.current !== drag.startWidth) persist(drag.current);
      else if (drag.startPreferred !== drag.startWidth) writeSharedWidth(storageKey, drag.startPreferred);
    },
    [applyDrag, persist, storageKey],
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

/**
 * Inline style for a resizable panel: its width from md up and, for a panel docked to
 * the left of another (side-by-side), a right offset equal to the shared width.
 */
export function resizablePanelStyle(
  { width, isResizable }: Pick<ResizablePanelWidth, "width" | "isResizable">,
  sideBySide = false,
): CSSProperties | undefined {
  if (!isResizable) return sideBySide ? { right: PANEL_DEFAULT_WIDTH } : undefined;
  return sideBySide ? { width, right: width } : { width };
}
