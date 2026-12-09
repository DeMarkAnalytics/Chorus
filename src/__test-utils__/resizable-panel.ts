import { expect } from "vitest";
import { screen } from "@testing-library/react";
import { PANEL_DEFAULT_WIDTH_CLASS, PANEL_WIDTH_STORAGE_KEY } from "@/hooks/use-resizable-panel-width";

/** Desktop viewport (resizable) with a saved panel width; returns a restore function. */
export function mockDesktopPanelViewport(storedWidth: number): () => void {
  const hadMatchMedia = "matchMedia" in window;
  const original = window.matchMedia;
  const originalWidth = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1600 });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }),
  });
  window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, String(storedWidth));
  return () => {
    window.localStorage.removeItem(PANEL_WIDTH_STORAGE_KEY);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    if (hadMatchMedia) Object.defineProperty(window, "matchMedia", { configurable: true, value: original });
    else delete (window as { matchMedia?: unknown }).matchMedia;
  };
}

/** The resize handle is present, controls an existing element, and its panel renders at `width`. */
export function expectResizedPanel(width: number): HTMLElement {
  const handle = screen.getByRole("separator");
  expect(handle.getAttribute("aria-valuenow")).toBe(String(width));
  expect(document.getElementById(handle.getAttribute("aria-controls") ?? "")).not.toBeNull();
  const panel = handle.parentElement!;
  expect(panel.style.width).toBe(`${width}px`);
  // Server render and first paint use the class width until the hook's layout effect runs.
  expect(panel.className).toContain(PANEL_DEFAULT_WIDTH_CLASS);
  return panel;
}
