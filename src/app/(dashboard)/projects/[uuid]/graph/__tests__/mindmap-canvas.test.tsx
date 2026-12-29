// @vitest-environment jsdom
//
// Canvas-level coverage for MindMapCanvas (Tech Design D2/D3 / AC #3 + AC #5).
//
// The canvas is a Canvas-2D painter, not a DOM renderer, so the test cannot
// directly assert on painted pixels. What it CAN — and must — assert is the
// contract that distinguishes T2's canvas from the previous revision:
//
//   1. No fetch-on-hover. Hovering a node previously triggered a per-entity
//      REST request (via the now-deleted useNodeDetail hook). With status on
//      the card payload, hover must issue zero network requests. (AC #3.)
//
//   2. The painter resolves status labels through the t() translator. Per
//      Tech Design D2, the painter receives a pure `statusLabels` resolver so
//      it stays i18n-driven — observable here as a t() call for each visible
//      node's `node-status.ts` labelKey.
//
// Canvas 2D is mocked: `HTMLCanvasElement.getContext` returns a recording stub
// whose methods are all no-ops (the painter only reads `measureText` for
// truncation; we return a constant width so the truncate loop terminates).

import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, fireEvent, act, waitFor, screen } from "@testing-library/react";
import { buildResourceGraphChains } from "@/lib/resource-graph-chains";
import { computeTreeLayout } from "@/lib/resource-graph-tree-layout";
import type { PresenceEntry } from "@/hooks/use-presence";
import type { AgentPresenceValue, ActiveIdeaSession } from "@/contexts/agent-presence-context";

const presenceEntries = new Map<string, PresenceEntry[]>();
vi.mock("@/hooks/use-presence", () => ({
  usePresence: () => ({ getPresence: (_type: string, id: string) => presenceEntries.get(id) ?? [] }),
}));

const agentPresence = vi.hoisted(() => ({
  value: null as AgentPresenceValue | null,
}));
vi.mock("@/contexts/agent-presence-context", () => ({
  useAgentPresenceOptional: () => agentPresence.value,
}));

// next-intl: capture every t(key) call so the test can assert the painter
// resolves the `node-status.ts` labelKey for the node being painted. Returns
// the key verbatim — the test asserts on call args, not the rendered label.
const tCalls: string[] = [];
function tStub(key: string) {
  tCalls.push(key);
  return key;
}
vi.mock("next-intl", () => ({
  useTranslations: () => tStub,
}));

// Polyfills for jsdom (the canvas mounts a ResizeObserver and reads matchMedia
// is not required here — only ResizeObserver + getContext + measureText).
class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const paintedAlpha = new Map<string, number>();
const paintedText = new Map<string, { font: string; scale: number; x: number; y: number }>();
const paintedCurves: number[][] = [];
const paintedDashes: number[][] = [];

function stubCanvas2D(): CanvasRenderingContext2D {
  // Every method the painter calls — record nothing, return reasonable values
  // for the few reads (measureText). We don't assert on context method calls
  // because the painter's exact paint order is not the contract under test.
  const alphaStack: number[] = [];
  let transform = { scale: 1, x: 0, y: 0 };
  const ctx = {
    setTransform: (scale: number, _b: number, _c: number, _d: number, x: number, y: number) => {
      transform = { scale, x, y };
    },
    fillRect: () => {},
    save: () => { alphaStack.push(ctx.globalAlpha); },
    restore: () => { ctx.globalAlpha = alphaStack.pop() ?? 1; },
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    bezierCurveTo: (...points: number[]) => { paintedCurves.push(points); },
    quadraticCurveTo: () => {},
    arcTo: () => {},
    closePath: () => {},
    fill: () => {},
    stroke: (..._args: unknown[]) => {
      void _args;
    },
    arc: () => {},
    fillText: (text: string, x: number, y: number) => {
      paintedAlpha.set(text, ctx.globalAlpha);
      paintedText.set(text, {
        font: ctx.font, scale: transform.scale,
        x: x * transform.scale + transform.x, y: y * transform.scale + transform.y,
      });
    },
    measureText: (text: string) => ({ width: text.length * 6 }) as TextMetrics,
    setLineDash: (pattern: number[]) => { paintedDashes.push(pattern); },
    clearRect: () => {},
    drawImage: () => {},
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    font: "",
    textAlign: "left" as CanvasTextAlign,
    textBaseline: "alphabetic" as CanvasTextBaseline,
    globalAlpha: 1,
    shadowColor: "",
    shadowBlur: 0,
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

beforeEach(() => {
  tCalls.length = 0;
  paintedAlpha.clear();
  paintedText.clear();
  paintedCurves.length = 0;
  paintedDashes.length = 0;
  presenceEntries.clear();
  vi.restoreAllMocks();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  agentPresence.value = null;

  // ResizeObserver shim.
  (window as unknown as { ResizeObserver: typeof ResizeObserver }).ResizeObserver =
    StubResizeObserver as unknown as typeof ResizeObserver;

  // Path2D shim — jsdom doesn't ship it; the painter uses `new Path2D(d)` to
  // stroke lucide icon paths into the canvas chip. A pass-through stub is
  // enough since the stubbed ctx.stroke() is also a no-op.
  if (typeof (globalThis as { Path2D?: unknown }).Path2D === "undefined") {
    (globalThis as { Path2D: unknown }).Path2D = function (_d?: string) {
      void _d;
    } as unknown as typeof Path2D;
  }

  // Canvas 2D shim — apply to the prototype so any <canvas> mounted by the
  // component picks it up automatically.
  HTMLCanvasElement.prototype.getContext = vi.fn(
    () => stubCanvas2D(),
  ) as unknown as HTMLCanvasElement["getContext"];

  // rAF: drain ONE pending callback per tick so the painter runs but a
  // re-schedule from inside the painter (steady presence loop) gets queued for
  // the next tick instead of recursing. The test only needs the first paint to
  // run through the painter, which is enough to capture t() calls and prove
  // no fetch was issued. setTimeout(0) defers callback execution off the
  // current call stack — exactly the property we need.
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    return setTimeout(() => cb(performance.now()), 0) as unknown as number;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
});

import {
  fitTransformFor,
  graphActiveIndicatorGeometry,
  MindMapCanvas,
  type ForceNode,
} from "../mindmap-canvas";

function buildNodes(): ForceNode[] {
  return [
    {
      id: "task-1",
      type: "task",
      title: "Task one",
      status: "in_progress",
    },
    {
      id: "doc-1",
      type: "document",
      title: "Spec doc",
      status: "tech_design",
    },
    {
      id: "idea-1",
      type: "idea",
      title: "Idea one",
      status: "building",
    },
  ];
}

describe("MindMapCanvas — status pill + no fetch-on-hover", () => {
  it("does not issue any network request when a node is hovered (AC #3)", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(
      <MindMapCanvas
        nodes={buildNodes()}
        links={[]}
        selectedId={null}
        onNodeClick={() => {}}
      />,
    );

    // Move the pointer onto the canvas. We don't need to hit a specific node —
    // the contract under test is that hovering NEVER triggers a fetch, even if
    // a hit-test resolves to a node. Fire a series of pointer-move events at
    // arbitrary coords to exercise the hover code path.
    const canvas = container.querySelector("canvas");
    expect(canvas).not.toBeNull();
    await act(async () => {
      for (let i = 0; i < 5; i++) {
        fireEvent.pointerMove(canvas!, {
          clientX: 100 + i * 20,
          clientY: 80 + i * 10,
        });
      }
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("resolves status labels via t() during paint (painter is i18n-driven)", async () => {
    render(
      <MindMapCanvas
        nodes={buildNodes()}
        links={[]}
        selectedId={null}
        onNodeClick={() => {}}
      />,
    );

    // Per Tech Design D2 + node-status.ts, every visible node's status routes
    // through the shared resolver and its labelKey is fed to t(). The label
    // keys vary by type:
    //   task in_progress  → status.inProgress
    //   document tech_design → documents.typeTechDesign
    //   idea building     → ideaTracker.badge.building
    // We assert each of those three labelKeys is among the resolved t() calls,
    // which proves the painter received resolved status labels (not raw enum
    // values or undefined). The exact call count isn't load-bearing — the
    // statusLabels resolver runs through t() for every painted node.
    await waitFor(() => {
      expect(tCalls).toContain("status.inProgress");
      expect(tCalls).toContain("documents.typeTechDesign");
      expect(tCalls).toContain("ideaTracker.badge.building");
    });
  });
});

describe("MindMapCanvas — daemon activity indicator", () => {
  it.each([0.2, 0.5, 1, 2.5])(
    "keeps its entire hitbox beyond card, expand, lifecycle, and presence geometry at %sx zoom",
    (scale) => {
      const geometry = graphActiveIndicatorGeometry(
        { x: 300, y: 180 },
        { scale, tx: 17, ty: 23 },
      );

      expect(geometry.bounds.left).toBeGreaterThan(
        geometry.protectedCardBounds.right,
      );
      expect(geometry.scale).toBe(Math.min(1, scale));
    },
  );

  it("adds an isolated accessible hit target for an active Idea", async () => {
    const activeSession: ActiveIdeaSession = {
      sessionUuid: "session-1",
      ideaUuid: "idea-1",
      agentUuid: "agent-1",
      originConnectionUuid: "connection-1",
      activities: new Set(["activity-1"]),
      agentName: "Codex",
      host: "devbox",
      cwd: "/work/chorus",
      connectionAvailable: true,
      canOpen: true,
    };
    const openChatForActiveSession = vi.fn();
    agentPresence.value = {
      activeSessionsByIdea: new Map([["idea-1", [activeSession]]]),
      openChatForActiveSession,
    } as unknown as AgentPresenceValue;
    const onNodeClick = vi.fn();

    render(
      <MindMapCanvas
        nodes={buildNodes()}
        links={[]}
        selectedId={null}
        onNodeClick={onNodeClick}
      />,
    );

    const indicator = await waitFor(() =>
      screen.getByTestId("graph-active-session-indicator"),
    );
    fireEvent.click(indicator);

    expect(openChatForActiveSession).toHaveBeenCalledWith(activeSession);
    expect(onNodeClick).not.toHaveBeenCalled();
  });

  it("keeps card-body and expand-strip routing active beside the overlay", async () => {
    const activeSession: ActiveIdeaSession = {
      sessionUuid: "session-1",
      ideaUuid: "idea-1",
      agentUuid: "agent-1",
      originConnectionUuid: "connection-1",
      activities: new Set(["activity-1"]),
      agentName: "Codex",
      host: "devbox",
      cwd: "/work/chorus",
      connectionAvailable: true,
      canOpen: true,
    };
    agentPresence.value = {
      activeSessionsByIdea: new Map([["idea-1", [activeSession]]]),
      openChatForActiveSession: vi.fn(),
    } as unknown as AgentPresenceValue;
    const onNodeClick = vi.fn();
    const { container } = render(
      <MindMapCanvas
        nodes={[
          {
            id: "idea-1",
            type: "idea",
            title: "Idea one",
            status: "building",
            hasAffordance: true,
            childCount: 2,
          },
        ]}
        links={[]}
        selectedId={null}
        onNodeClick={onNodeClick}
      />,
    );
    await waitFor(() =>
      screen.getByTestId("graph-active-session-indicator"),
    );
    const canvas = container.querySelector("canvas")!;

    fireEvent.pointerDown(canvas, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 400,
      clientY: 300,
    });
    fireEvent.pointerUp(canvas, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 400,
      clientY: 300,
    });
    expect(onNodeClick).toHaveBeenLastCalledWith("idea-1", "idea", false);

    fireEvent.pointerDown(canvas, {
      pointerId: 2,
      pointerType: "mouse",
      clientX: 600,
      clientY: 300,
    });
    fireEvent.pointerUp(canvas, {
      pointerId: 2,
      pointerType: "mouse",
      clientX: 600,
      clientY: 300,
    });
    expect(onNodeClick).toHaveBeenLastCalledWith("idea-1", "idea", true);
  });

  it("covers zero/many sessions and removes the hit target after the final end", async () => {
    const first: ActiveIdeaSession = {
      sessionUuid: "session-1",
      ideaUuid: "idea-1",
      agentUuid: "agent-1",
      originConnectionUuid: "connection-1",
      activities: new Set(["activity-1"]),
      agentName: "Codex",
      host: "devbox",
      cwd: "/work/one",
      connectionAvailable: true,
      canOpen: true,
    };
    const second: ActiveIdeaSession = {
      ...first,
      sessionUuid: "session-2",
      agentName: "Claude",
      originConnectionUuid: "connection-2",
      cwd: "/work/two",
    };
    const openChatForActiveSession = vi.fn();
    agentPresence.value = {
      activeSessionsByIdea: new Map(),
      openChatForActiveSession,
    } as unknown as AgentPresenceValue;
    const onNodeClick = vi.fn();
    const props = {
      nodes: buildNodes(),
      links: [],
      selectedId: null,
      onNodeClick,
    };
    const { rerender } = render(<MindMapCanvas {...props} />);
    expect(
      screen.queryByTestId("graph-active-session-indicator"),
    ).toBeNull();

    agentPresence.value = {
      activeSessionsByIdea: new Map([["idea-1", [first, second]]]),
      openChatForActiveSession,
    } as unknown as AgentPresenceValue;
    rerender(<MindMapCanvas {...props} />);
    const indicator = await waitFor(() =>
      screen.getByTestId("graph-active-session-indicator"),
    );
    expect(indicator.textContent).toContain("2");
    fireEvent.click(indicator);
    fireEvent.click(screen.getByText("Claude"));
    expect(openChatForActiveSession).toHaveBeenCalledWith(second);
    expect(onNodeClick).not.toHaveBeenCalled();

    agentPresence.value = {
      activeSessionsByIdea: new Map(),
      openChatForActiveSession,
    } as unknown as AgentPresenceValue;
    rerender(<MindMapCanvas {...props} />);
    await waitFor(() => {
      expect(
        screen.queryByTestId("graph-active-session-indicator"),
      ).toBeNull();
    });
  });
});

it("lights both origins on hover and selection and dims the sibling proposal", async () => {
  const graph = buildResourceGraphChains({
    nodes: [
      { uuid: "ridge", type: "idea", title: "Ridge", status: "open" },
      { uuid: "lake", type: "idea", title: "Lake", status: "open" },
      { uuid: "survey", type: "proposal", title: "Survey", status: "draft", sourceIdeaUuids: ["ridge", "lake"] },
      { uuid: "notes", type: "proposal", title: "Notes", status: "draft", sourceIdeaUuids: ["ridge"] },
    ],
    edges: [],
  });
  const parents = graph.parentById(new Set());
  const nodes = graph.nodes.map(({ uuid, title, type }) => ({
    id: uuid, title, type, parentId: parents.get(uuid),
  }));
  const layout = computeTreeLayout(nodes);
  const props = { nodes, layout, links: [], chainOf: graph.chainOf, onNodeClick: vi.fn() };
  const view = render(<MindMapCanvas {...props} selectedId={null} />);
  await waitFor(() => expect(paintedAlpha.get("Notes")).toBe(1));

  const canvas = view.container.querySelector("canvas")!;
  const position = layout.positions.get("survey")!;
  const transform = fitTransformFor(layout, { width: 800, height: 600 })!;
  fireEvent.pointerMove(canvas, {
    pointerType: "mouse",
    clientX: position.x * transform.scale + transform.tx,
    clientY: position.y * transform.scale + transform.ty,
  });
  const expectChain = () => {
    expect(paintedAlpha.get("Ridge")).toBe(1);
    expect(paintedAlpha.get("Lake")).toBe(1);
    expect(paintedAlpha.get("Survey")).toBe(1);
    expect(paintedAlpha.get("Notes")).toBeLessThan(0.2);
  };
  await waitFor(expectChain);
  fireEvent.pointerLeave(canvas);
  view.rerender(<MindMapCanvas {...props} selectedId="survey" />);
  await waitFor(expectChain);

  view.rerender(<MindMapCanvas {...props} selectedId="survey" dimSelection={false} />);
  await waitFor(() => expect(paintedAlpha.get("Notes")).toBe(1));
});

it("fits into the measured area above the chain bar", async () => {
  const nodes: ForceNode[] = Array.from({ length: 8 }, (_, i) => ({
    id: `ridge-${i}`, type: "idea", title: `Ridge ${i}`,
  }));
  const layout = computeTreeLayout(nodes);
  const props = { nodes, layout, links: [], selectedId: null, onNodeClick: vi.fn() };
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === "chain-bar"
        ? new DOMRect(160, 488, 480, 100)
        : new DOMRect(0, 0, 800, 600);
    });
  const fitBarRef = { current: null as HTMLDivElement | null };
  const renderView = (focused: boolean) => (
    <>
      <MindMapCanvas
        {...props}
        fitRequest={focused ? 1 : 0}
        fitBarRef={focused ? fitBarRef : undefined}
      />
      <div ref={fitBarRef} data-testid="chain-bar" />
    </>
  );
  const view = render(renderView(false));
  const fullFit = fitTransformFor(layout, { width: 800, height: 600 })!;
  await waitFor(() => expect(paintedText.get("Ridge 0")?.scale).toBeCloseTo(fullFit.scale));

  const chainFit = fitTransformFor(layout, { width: 800, height: 488 })!;
  view.rerender(renderView(true));
  await waitFor(() => expect(paintedText.get("Ridge 0")?.scale).toBeCloseTo(chainFit.scale));

  rect.mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === "chain-bar"
      ? new DOMRect(160, 538, 480, 50)
      : new DOMRect(0, 0, 800, 600);
  });
  view.rerender(renderView(false));
  fireEvent.click(screen.getByTestId("graph-zoom-fit"));
  await waitFor(() => expect(paintedText.get("Ridge 0")?.scale).toBeCloseTo(fullFit.scale));
});

it("fits every card even when the view requires a scale below 20 percent", () => {
  const nodes: ForceNode[] = Array.from({ length: 600 }, (_, index) => ({
    id: String(index), type: "task", title: "Survey point",
  }));
  const layout = computeTreeLayout(nodes);
  const dims = { width: 390, height: 600 };
  const view = fitTransformFor(layout, dims)!;
  expect(view.scale).toBeLessThan(0.2);
  for (const { x, y } of layout.positions.values()) {
    expect((x - 100) * view.scale + view.tx).toBeGreaterThanOrEqual(0);
    expect((x + 100) * view.scale + view.tx).toBeLessThanOrEqual(dims.width);
    expect((y - 23) * view.scale + view.ty).toBeGreaterThanOrEqual(0);
    expect((y + 23) * view.scale + view.ty).toBeLessThanOrEqual(dims.height);
  }
});

it("curves a secondary same-column source outside the cards", async () => {
  const nodes: ForceNode[] = [
    { id: "parent", type: "idea", title: "Trail" },
    { id: "source", type: "idea", title: "Fork", parentId: "parent" },
    { id: "target", type: "proposal", title: "Map", parentId: "parent" },
  ];
  const layout = computeTreeLayout(nodes);
  const { x, y } = layout.positions.get("target")!;
  render(<MindMapCanvas
    nodes={nodes}
    links={[{ source: "source", target: "target", kind: "derive" }]}
    layout={layout}
    selectedId={null}
    onNodeClick={vi.fn()}
  />);

  await waitFor(() => {
    const curve = paintedCurves.find((points) => points[5] === y);
    expect(curve?.[4]).toBe(x + 100);
    expect(curve?.[2]).toBeGreaterThan(x + 100);
  });
});

it("keeps agent names and read dashes legible on plain blocks at low zoom", async () => {
  presenceEntries.set("idea-0", [{
    agentUuid: "worker-1", agentName: "River", action: "view", timestamp: Date.now(),
  }]);
  presenceEntries.set("idea-1", [{
    agentUuid: "worker-2", agentName: "Dune", action: "mutate", timestamp: Date.now(),
  }]);
  const nodes: ForceNode[] = Array.from({ length: 60 }, (_, index) => ({
    id: `idea-${index}`, type: "idea", title: `Trail ${index}`,
  }));
  const layout = computeTreeLayout(nodes);
  const fit = fitTransformFor(layout, { width: 800, height: 600 })!;
  expect(fit.scale).toBeLessThan(0.1);
  render(<MindMapCanvas nodes={nodes} links={[]} layout={layout} selectedId={null} onNodeClick={vi.fn()} />);
  await waitFor(() => expect(paintedText.has("River") && paintedText.has("Dune")).toBe(true));
  const river = paintedText.get("River")!;
  const dune = paintedText.get("Dune")!;
  expect(Math.abs(river.y - dune.y) >= 15 || Math.abs(river.x - dune.x) >= 36).toBe(true);
  const fontSize = Number(river.font.match(/([\d.]+)px/)?.[1]);
  expect(fontSize * river.scale).toBeCloseTo(9);
  expect(paintedDashes.some(([dash, gap, ...rest]) =>
    rest.length === 0 && dash * fit.scale >= 4.99 && gap * fit.scale >= 3.99,
  )).toBe(true);
  expect(paintedAlpha.has("Trail 0")).toBe(false);
});
