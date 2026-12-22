// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SceneCanvas, slotsInUse } from "@/components/iso/scene-canvas";
import { buildLayout, tileCentre } from "@/lib/iso/layout";
import { gridToScreen } from "@/lib/iso/projection";
import { AGENT_HEIGHT_M, fitScene } from "@/lib/iso/scene";
import type { PlacedAgent } from "@/lib/pixel-scene-layout";

const layoutSpy = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/iso/layout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/iso/layout")>();
  return { ...actual, buildLayout: (...args: Parameters<typeof actual.buildLayout>) => (layoutSpy.calls++, actual.buildLayout(...args)) };
});

const labels = { desks: "Desks", waiting: "Waiting", library: "Library", whiteboards: "Whiteboards", arcade: "Arcade" };
const CSS_WIDTH = 900;

// Records calls on the one context every canvas shares, so sprite bitmaps and the scene itself are all visible.
const calls: Array<{ name: string; args: unknown[] }> = [];
const ctx = new Proxy({} as Record<string, unknown>, {
  get(target, name: string) {
    if (!(name in target)) {
      target[name] = (...args: unknown[]) => {
        calls.push({ name, args });
        return name === "measureText" ? { width: 40 } : undefined;
      };
    }
    return target[name];
  },
  set(target, name: string, value) {
    target[name] = value;
    return true;
  },
});

let frame: FrameRequestCallback;
let time: number;

beforeEach(() => {
  calls.length = 0;
  time = 0;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(CSS_WIDTH);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => ((frame = cb), 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no manifest in tests")));
  vi.stubGlobal("devicePixelRatio", 1);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const agent = (key: string, home: number, zone: PlacedAgent["zone"] = "workstation"): PlacedAgent => ({
  key,
  name: key,
  activity: zone === "workstation" ? "working" : "idle",
  zone,
  home,
});

function tick(ms = 16) {
  time += ms;
  act(() => frame(time));
}

const canvas = () => screen.getByTestId("pixel-canvas") as HTMLCanvasElement;
const drawImages = () => calls.filter((c) => c.name === "drawImage").length;

describe("SceneCanvas drawing", () => {
  it("paints the floor, props and agents on the first frame, sized to the container, at DPR 1 and DPR 2", () => {
    for (const dpr of [1, 2]) {
      calls.length = 0;
      vi.stubGlobal("devicePixelRatio", dpr);
      const props = { countText: "2 agents", labels, agents: [agent("a", 0), agent("b", 1, "arcade")] };
      const { unmount } = render(<SceneCanvas {...props} />);
      tick();
      const view = fitScene(buildLayout(2).bounds, CSS_WIDTH);
      expect([canvas().width, canvas().height]).toEqual([CSS_WIDTH * dpr, Math.round(view.height * dpr)]);
      expect(canvas().style.height).toBe(`${view.height}px`);
      // One floor bitmap, every wall and prop, two characters and two name tags.
      const layout = buildLayout(2);
      expect(drawImages()).toBeGreaterThanOrEqual(1 + layout.props.length + layout.walls.length + 4);
      expect(calls.some((c) => c.name === "setTransform" && c.args[0] === dpr)).toBe(true);
      expect(screen.getByText("2 agents")).toBeTruthy();
      unmount();
    }
  });

  it("draws nothing while collapsed, and redraws only when something moves", () => {
    const props = { countText: "", labels, agents: [agent("a", 0)] };
    const { rerender } = render(<SceneCanvas {...props} collapsed />);
    tick();
    expect(drawImages()).toBe(0);
    rerender(<SceneCanvas {...props} />);
    tick();
    const first = drawImages();
    expect(first).toBeGreaterThan(0);
    tick();
    expect(drawImages()).toBe(first);
    rerender(<SceneCanvas {...props} agents={[agent("a", 0, "arcade")]} />);
    tick();
    expect(drawImages()).toBeGreaterThan(first);
    const walking = drawImages();
    tick(500);
    expect(drawImages()).toBeGreaterThan(walking);
  });
});

describe("SceneCanvas clicks", () => {
  function clickAt(sx: number, sy: number) {
    const view = fitScene(buildLayout(2).bounds, CSS_WIDTH);
    vi.spyOn(canvas(), "getBoundingClientRect").mockReturnValue({ left: 30, top: 10, width: CSS_WIDTH, height: view.height } as DOMRect);
    fireEvent.click(canvas(), { clientX: 30 + sx, clientY: 10 + sy });
  }
  const feet = (_key: string, home: number, zone: "workstation" | "arcade" = "workstation") => {
    const layout = buildLayout(2);
    const slot = layout.zones[zone].slots[home];
    const c = tileCentre(slot.tx, slot.ty);
    return gridToScreen(c.gx, c.gy, 0, fitScene(layout.bounds, CSS_WIDTH).camera);
  };

  it("selects the agent under the click, and nothing on empty floor", () => {
    const onAgentsSelect = vi.fn();
    render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0), agent("b", 1)]} onAgentsSelect={onAgentsSelect} />);
    tick();
    const a = feet("a", 0);
    clickAt(a.sx, a.sy - 15);
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["a"]);
    onAgentsSelect.mockClear();
    clickAt(a.sx + 200, a.sy);
    expect(onAgentsSelect).not.toHaveBeenCalled();
  });

  it("selects every agent in a stack under one click, topmost first", () => {
    const onAgentsSelect = vi.fn();
    // Two agents on one spot: a walker passing through a seat does the same.
    render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0), agent("b", 0)]} onAgentsSelect={onAgentsSelect} />);
    tick();
    const p = feet("a", 0);
    clickAt(p.sx, p.sy - 15);
    expect(onAgentsSelect).toHaveBeenCalledTimes(1);
    expect([...onAgentsSelect.mock.calls[0][0]].sort()).toEqual(["a", "b"]);
  });

  // Head point of an agent in its slot: its name tag sits centred just above this.
  const head = (home: number, count = 2) => {
    const layout = buildLayout(count);
    const slot = layout.zones.workstation.slots[home];
    const c = tileCentre(slot.tx, slot.ty);
    return gridToScreen(c.gx, c.gy, AGENT_HEIGHT_M, fitScene(layout.bounds, CSS_WIDTH).camera);
  };

  it("selects an agent from a click on its name tag, beside the sprite", () => {
    const onAgentsSelect = vi.fn();
    render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0), agent("b", 1)]} onAgentsSelect={onAgentsSelect} />);
    tick();
    const h = head(0);
    // 16 px right of centre is past the 12 px minimum half-width of the sprite target, but inside the tag.
    clickAt(h.sx + 16, h.sy - 10);
    expect(onAgentsSelect).toHaveBeenCalledTimes(1);
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["a"]);
    // Past the end of the tag, nothing.
    onAgentsSelect.mockClear();
    clickAt(h.sx + 60, h.sy - 10);
    expect(onAgentsSelect).not.toHaveBeenCalled();
  });

  it("steps the tags of two agents on one spot apart, each selecting its own agent once", () => {
    const onAgentsSelect = vi.fn();
    render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0), agent("b", 0)]} onAgentsSelect={onAgentsSelect} />);
    tick();
    const h = head(0);
    // The nearer tag keeps its place above the head; the other steps up one tag height (15 px) plus a 2 px gap.
    clickAt(h.sx + 16, h.sy - 10);
    clickAt(h.sx + 16, h.sy - 10 - 17);
    expect(onAgentsSelect).toHaveBeenCalledTimes(2);
    const [lower, upper] = onAgentsSelect.mock.calls.map(([keys]) => keys);
    expect(lower).toHaveLength(1);
    expect(upper).toHaveLength(1);
    expect([...lower, ...upper].sort()).toEqual(["a", "b"]);
  });

  it("draws a leader line from a tag that stepped aside back to its agent, and none for a tag in place", () => {
    const { unmount } = render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0)]} />);
    tick();
    expect(calls.filter((c) => c.name === "lineTo")).toHaveLength(0);
    unmount();
    calls.length = 0;
    render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0), agent("b", 0)]} />);
    tick();
    const h = head(0);
    const lines = calls.filter((c) => c.name === "lineTo");
    expect(lines).toHaveLength(1);
    // Down to the bottom of the tag's spot above the head: 3 px above the head point.
    expect(lines[0].args[0]).toBeCloseTo(h.sx);
    expect(lines[0].args[1]).toBeCloseTo(h.sy - 3);
  });

  it("hit-tests hovers against the tags last drawn, without re-rendering any tag", () => {
    // More distinct names than the placeholder's 256-entry tag cache holds: re-placing tags per hover would redraw them all.
    const roster = Array.from({ length: 300 }, (_, i) => agent(`a${i}`, i));
    render(<SceneCanvas countText="" labels={labels} agents={roster} onAgentsSelect={vi.fn()} />);
    tick();
    const createElement = vi.spyOn(document, "createElement");
    vi.spyOn(canvas(), "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: CSS_WIDTH, height: 500 } as DOMRect);
    for (let x = 0; x < CSS_WIDTH; x += 90) fireEvent.mouseMove(canvas(), { clientX: x, clientY: 200 });
    expect(createElement.mock.calls.filter(([tag]) => tag === "canvas")).toHaveLength(0);
  });

  it("hits an agent where it walks to, not where it was", () => {
    const onAgentsSelect = vi.fn();
    const { rerender } = render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0)]} onAgentsSelect={onAgentsSelect} />);
    tick();
    const old = feet("a", 0);
    rerender(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0, "arcade")]} onAgentsSelect={onAgentsSelect} />);
    tick(60_000);
    clickAt(old.sx, old.sy - 15);
    expect(onAgentsSelect).not.toHaveBeenCalled();
    const there = feet("a", 0, "arcade");
    clickAt(there.sx, there.sy - 15);
    expect(onAgentsSelect).toHaveBeenCalledWith(["a"]);
  });
});

describe("slotsInUse", () => {
  it("is one past the highest home, even when fewer agents are online", () => {
    expect(slotsInUse([])).toBe(0);
    expect(slotsInUse([agent("a", 0), agent("b", 1)])).toBe(2);
    expect(slotsInUse([agent("a", 40)])).toBe(41);
  });
});

describe("SceneCanvas layout and repaint", () => {
  it("seats 20 agents in the 22 slots the widget handed out, not 10% more", () => {
    // The widget's highest home is 21 here; 22 slots cover it, and 10% on top of 22 would not be what it handed out.
    const roster = Array.from({ length: 20 }, (_, i) => agent(`a${i}`, i === 19 ? 21 : i));
    render(<SceneCanvas countText="" labels={labels} agents={roster} />);
    tick();
    const layout = buildLayout(20);
    expect(layout.capacity).toBe(22);
    // Every floor tile and the floor bitmap, every wall and prop of a 22-slot layout, and a character and tag for each agent.
    const floorTiles = layout.bounds.maxGx * layout.bounds.maxGy;
    expect(drawImages()).toBe(floorTiles + 1 + layout.props.length + layout.walls.length + 40);
    const first = drawImages();
    tick();
    expect(drawImages()).toBe(first);
  });

  it("ends the canvas at the floor of an L-shaped room, not at the corner of the box round it", () => {
    const roster = Array.from({ length: 61 }, (_, i) => agent(`a${i}`, i));
    render(<SceneCanvas countText="" labels={labels} agents={roster} />);
    tick();
    const layout = buildLayout(61);
    expect(layout.floors).toHaveLength(2);
    const fitted = fitScene(layout.bounds, CSS_WIDTH, layout.floors);
    expect(fitted.height).toBeLessThan(fitScene(layout.bounds, CSS_WIDTH).height);
    expect(screen.getByTestId("pixel-canvas").style.height).toBe(`${fitted.height}px`);
  });

  it("keeps an in-flight walk when a refresh returns the same roster as a new array", () => {
    const { rerender } = render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0)]} />);
    tick();
    const built = layoutSpy.calls;
    rerender(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0, "arcade")]} />);
    tick(300);
    const before = drawImages();
    rerender(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0, "arcade")]} />);
    tick(16);
    expect(drawImages()).toBeGreaterThan(before);
    expect(layoutSpy.calls).toBe(built);
    // The walk carried on from where it was: it is still walking a second later.
    tick(1000);
    const walkingDraws = drawImages();
    tick(16);
    expect(drawImages()).toBeGreaterThan(walkingDraws);
  });

  it("snaps a walk in flight when reduced motion is switched on mid-walk", () => {
    const listeners = new Set<() => void>();
    const query = {
      matches: false,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    };
    vi.stubGlobal("matchMedia", () => query);
    const { rerender, unmount } = render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0)]} />);
    tick();
    rerender(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0, "arcade")]} />);
    tick(300);
    const before = drawImages();
    tick(16);
    expect(drawImages()).toBeGreaterThan(before);
    query.matches = true;
    act(() => listeners.forEach((fn) => fn()));
    tick(16);
    const snapped = drawImages();
    tick(16);
    expect(drawImages()).toBe(snapped);
    unmount();
    expect(listeners.size).toBe(0);
  });

  it("repaints the arrival pose when a hit test finished the walk between frames", () => {
    const { rerender } = render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0)]} onAgentsSelect={vi.fn()} />);
    tick();
    rerender(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0, "arcade")]} onAgentsSelect={vi.fn()} />);
    tick(100);
    time += 60_000;
    vi.spyOn(canvas(), "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: CSS_WIDTH, height: 500 } as DOMRect);
    fireEvent.mouseMove(canvas(), { clientX: 1, clientY: 1 });
    const before = drawImages();
    tick(16);
    expect(drawImages()).toBeGreaterThan(before);
  });

  it("repaints at the new pixel ratio when only the DPR changes", () => {
    render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0)]} />);
    tick();
    expect(canvas().width).toBe(CSS_WIDTH);
    vi.stubGlobal("devicePixelRatio", 2);
    tick();
    expect(canvas().width).toBe(CSS_WIDTH * 2);
  });
});
