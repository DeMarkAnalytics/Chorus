// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ResourceGraph } from "../resource-graph";

const translate = (key: string) => key;
vi.mock("next-intl", () => ({ useTranslations: () => translate }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: () => {} }));
vi.mock("@/contexts/agent-presence-context", () => ({ useAgentPresenceOptional: () => null }));
vi.mock("@/hooks/use-presence", () => ({ usePresence: () => ({ getPresence: () => [] }) }));
vi.mock("@/hooks/use-panel-url", async () => {
  const { useState } = await import("react");
  return {
    usePanelUrl() {
      const [selectedId, setSelectedId] = useState<string | null>(null);
      return { selectedId, openPanel: setSelectedId, closePanel: () => setSelectedId(null) };
    },
  };
});
vi.mock("@/app/(dashboard)/projects/[uuid]/dashboard/panels/idea-detail-panel", () => ({
  IdeaDetailPanel: ({ onClose }: { onClose: () => void }) => <button onClick={onClose}>Close idea</button>,
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/tasks/task-detail-panel", () => ({ TaskDetailPanel: () => null }));
vi.mock("@/app/(dashboard)/projects/[uuid]/dashboard/panels/document-panel", () => ({ DocumentPanel: () => null }));
vi.mock("@/app/(dashboard)/projects/[uuid]/dashboard/panels/actions", () => ({ getTaskAction: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("fits the real graph canvas above the chain bar after closing a card's panel", async () => {
  const size = { width: 800, height: 600 };
  const barTop = 430;
  const paintedTitles = new Map<string, { x: number; y: number }>();
  let paintedBottom = 0;
  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;
  const noop = () => {};
  const context = {
    setTransform: (a: number, _b: number, _c: number, _d: number, x: number, y: number) => {
      scale = a;
      offsetX = x;
      offsetY = y;
    },
    fillRect: (x: number, y: number, width: number, height: number) => {
      if (x === 0 && y === 0 && width === size.width && height === size.height) {
        paintedTitles.clear();
        paintedBottom = 0;
      }
    },
    arcTo: (_x1: number, y1: number, _x2: number, y2: number) => {
      paintedBottom = Math.max(paintedBottom, Math.max(y1, y2) * scale + offsetY);
    },
    fillText: (title: string, x: number, y: number) => {
      paintedTitles.set(title, { x: x * scale + offsetX, y: y * scale + offsetY });
    },
    measureText: (title: string) => ({ width: title.length * 5 }),
    save: noop, restore: noop, beginPath: noop, closePath: noop, fill: noop, stroke: noop,
    moveTo: noop, lineTo: noop, bezierCurveTo: noop, arc: noop, translate: noop, scale: noop,
    setLineDash: noop,
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("Path2D", class {});
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(size.width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(size.height);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === "graph-chain-bar"
      ? new DOMRect(160, barTop, 480, size.height - barTop - 12)
      : new DOMRect(0, 0, size.width, size.height);
  });

  // A tall chain reaches below the bar when fitted to the full canvas.
  const root = { uuid: "lookout", type: "idea", title: "Build a lookout" };
  const children = Array.from({ length: 6 }, (_, index) => ({
    uuid: `trail-${index}`, type: "idea", title: `Trail ${index}`, parentIdeaUuid: root.uuid,
  }));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      success: true,
      data: { nodes: [root, ...children, { uuid: "camp", type: "idea", title: "Camp" }], edges: [] },
    }),
  }));

  const { container } = render(<ResourceGraph projectUuid="park" currentUserUuid="guide" />);
  await waitFor(() => {
    expect(paintedTitles.has(root.title)).toBe(true);
    expect(paintedTitles.has("Camp")).toBe(true);
  }, { timeout: 5_000 });
  const canvas = container.querySelector("canvas")!;
  const point = paintedTitles.get(root.title)!;
  const mouse = { pointerId: 1, pointerType: "mouse", clientX: point.x, clientY: point.y };
  fireEvent.pointerDown(canvas, mouse);
  fireEvent.pointerUp(canvas, mouse);
  fireEvent.click(screen.getByRole("button", { name: "Close idea" }));

  expect(screen.getByTestId("graph-chain-bar").textContent).toContain(root.title);
  expect(paintedBottom).toBeGreaterThan(barTop);

  fireEvent.click(screen.getByRole("button", { name: "graph.chain.showOnly" }));
  expect(screen.getByRole("button", { name: "graph.chain.showAll" })).toBeTruthy();
  await waitFor(() => {
    expect(paintedTitles.has("Camp")).toBe(false);
    expect(children.every(({ title }) => paintedTitles.has(title))).toBe(true);
    expect(paintedBottom).toBeLessThan(barTop);
  }, { timeout: 5_000 });
}, 12_000);
