// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SceneCanvas } from "@/components/iso/scene-canvas";
import { buildLayout, tileCentre } from "@/lib/iso/layout";
import { gridToScreen } from "@/lib/iso/projection";
import { AGENT_HEIGHT_M, fitScene } from "@/lib/iso/scene";
import type { PlacedAgent } from "@/lib/pixel-scene-layout";

// The scene fits the height of its box as well as the width. jsdom has no layout, so the box is stubbed: `box.width`
// and `box.height` are what the wrapper measures, and `resize()` is the browser's resize observer firing.

const labels = { desks: "Desks", waiting: "Waiting", library: "Library", whiteboards: "Whiteboards", arcade: "Arcade" };
const box = { width: 900, height: 0 };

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
let observers: Array<() => void>;

beforeEach(() => {
  calls.length = 0;
  time = 0;
  observers = [];
  box.width = 900;
  box.height = 0;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => box.width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => box.height);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe() {
        observers.push(this.callback);
      }
      disconnect() {
        observers = observers.filter((cb) => cb !== this.callback);
      }
    },
  );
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

const agent = (key: string, home: number): PlacedAgent => ({ key, name: key, activity: "working", zone: "workstation", home });
const roster = [agent("a", 0), agent("b", 1)];
const layout = buildLayout(2);

function tick(ms = 16) {
  time += ms;
  act(() => frame(time));
}
const resize = () => act(() => observers.forEach((cb) => cb()));
const canvas = () => screen.getByTestId("pixel-canvas") as HTMLCanvasElement;
const wrapper = () => canvas().parentElement as HTMLElement;
const drawImages = () => calls.filter((c) => c.name === "drawImage").length;
const fit = (maxHeight?: number) => fitScene(layout.bounds, box.width, layout.floors, maxHeight);

// Where agent `home` stands on screen under `view`, and a click there (the canvas's own top-left is at 30, 10).
function feet(home: number, view: ReturnType<typeof fit>) {
  const slot = layout.zones.workstation.slots[home];
  const c = tileCentre(slot.tx, slot.ty);
  return gridToScreen(c.gx, c.gy, 0, view.camera);
}
function clickAt(sx: number, sy: number, view: ReturnType<typeof fit>) {
  vi.spyOn(canvas(), "getBoundingClientRect").mockReturnValue({ left: 30, top: 10, width: view.width, height: view.height } as DOMRect);
  fireEvent.click(canvas(), { clientX: 30 + sx, clientY: 10 + sy });
}

describe("SceneCanvas height fit", () => {
  it("asks for the height its width wants when not filling, and for none when filling", () => {
    const { rerender } = render(<SceneCanvas countText="" labels={labels} agents={roster} />);
    expect(wrapper().style.height).toBe(`${fit().height}px`);
    expect(wrapper().className).toContain("shrink");
    rerender(<SceneCanvas countText="" labels={labels} agents={roster} fill />);
    expect(wrapper().style.height).toBe("");
    expect(wrapper().className).toContain("flex-1");
    rerender(<SceneCanvas countText="" labels={labels} agents={roster} />);
    expect(wrapper().style.height).toBe(`${fit().height}px`);
  });

  it("asks for a new height when the layout changes without a resize", () => {
    const { rerender } = render(<SceneCanvas countText="" labels={labels} agents={roster} />);
    const before = wrapper().style.height;
    const many = Array.from({ length: 61 }, (_, i) => agent(`a${i}`, i));
    rerender(<SceneCanvas countText="" labels={labels} agents={many} />);
    const grown = buildLayout(61);
    expect(wrapper().style.height).toBe(`${fitScene(grown.bounds, box.width, grown.floors).height}px`);
    expect(wrapper().style.height).not.toBe(before);
  });

  it("draws at the width fit when the box is taller than the scene needs, centred on a whole pixel", () => {
    box.height = fit().height + 101;
    render(<SceneCanvas countText="" labels={labels} agents={roster} fill />);
    tick();
    expect([canvas().width, canvas().height]).toEqual([box.width, fit().height]);
    expect(canvas().style.height).toBe(`${fit().height}px`);
    expect(canvas().style.top).toBe("50px");
  });

  it("draws at the height fit when the box is shorter than the width fit", () => {
    box.height = 300;
    expect(fit().height).toBeGreaterThan(300);
    render(<SceneCanvas countText="" labels={labels} agents={roster} fill />);
    tick();
    expect([canvas().width, canvas().height]).toEqual([box.width, 300]);
    expect(canvas().style.height).toBe("300px");
    expect(canvas().style.top).toBe("0px");
  });

  it("redraws when only the height changes, and a click still selects the agent where it is now drawn", () => {
    const onAgentsSelect = vi.fn();
    box.height = 2000;
    render(<SceneCanvas countText="" labels={labels} agents={roster} fill onAgentsSelect={onAgentsSelect} />);
    tick();
    const tall = fit(2000);
    expect(tall).toEqual(fit());
    const first = drawImages();
    tick();
    // Nothing moved, so nothing is drawn again.
    expect(drawImages()).toBe(first);
    const before = feet(0, tall);
    clickAt(before.sx, before.sy - 15, tall);
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["a"]);
    const tagFills = () => calls.filter((c) => c.name === "drawImage").map((c) => c.args.slice(1, 3).join(","));
    const drawnTall = new Set(tagFills());

    // Same width, less height: the scene has to shrink.
    box.height = 300;
    resize();
    calls.length = 0;
    tick();
    const short = fit(300);
    expect(short.camera.pxPerM).toBeLessThan(tall.camera.pxPerM);
    expect(drawImages()).toBeGreaterThan(0);
    expect(canvas().height).toBe(300);
    // The frame was laid out again for the new scale: sprites and tags land at new positions, not the cached ones.
    expect(tagFills().some((at) => !drawnTall.has(at))).toBe(true);

    onAgentsSelect.mockClear();
    const after = feet(0, short);
    expect(Math.hypot(after.sx - before.sx, after.sy - before.sy)).toBeGreaterThan(40);
    clickAt(after.sx, after.sy - 8, short);
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["a"]);
    onAgentsSelect.mockClear();
    const other = feet(1, short);
    clickAt(other.sx, other.sy - 8, short);
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["b"]);
    // Where "a" stood at the old scale is empty floor now.
    onAgentsSelect.mockClear();
    clickAt(before.sx, before.sy - 15, short);
    expect(onAgentsSelect).not.toHaveBeenCalled();
  });

  it("selects an agent from its name tag after a height-only change, and not from where the tag used to be", () => {
    const onAgentsSelect = vi.fn();
    // One agent, so its tag sits in place above its head and never steps aside for another.
    const one = buildLayout(1);
    const head = (view: ReturnType<typeof fit>) => {
      const slot = one.zones.workstation.slots[0];
      const c = tileCentre(slot.tx, slot.ty);
      return gridToScreen(c.gx, c.gy, AGENT_HEIGHT_M, view.camera);
    };
    box.height = 2000;
    render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0)]} fill onAgentsSelect={onAgentsSelect} />);
    tick();
    const tall = fitScene(one.bounds, box.width, one.floors, 2000);
    const old = head(tall);
    // 16 px right of centre is past the sprite's 12 px minimum half-width but inside the tag.
    clickAt(old.sx + 16, old.sy - 10, tall);
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["a"]);

    box.height = 300;
    resize();
    tick();
    const short = fitScene(one.bounds, box.width, one.floors, 300);
    const now = head(short);
    expect(Math.hypot(now.sx - old.sx, now.sy - old.sy)).toBeGreaterThan(60);
    onAgentsSelect.mockClear();
    clickAt(now.sx + 16, now.sy - 10, short);
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["a"]);
    onAgentsSelect.mockClear();
    clickAt(old.sx + 16, old.sy - 10, short);
    expect(onAgentsSelect).not.toHaveBeenCalled();
  });

  it("keeps the canvas's CSS height in step when a new height rounds to the same backing size", () => {
    // Zoomed out to DPR 0.5, 101 and 102 CSS px both round to 51 device px.
    vi.stubGlobal("devicePixelRatio", 0.5);
    box.height = 101;
    render(<SceneCanvas countText="" labels={labels} agents={roster} fill />);
    tick();
    expect(fit(101).height).toBe(101);
    expect(canvas().height).toBe(51);
    expect(canvas().style.height).toBe("101px");
    box.height = 102;
    resize();
    tick();
    expect(canvas().height).toBe(51);
    expect(canvas().style.height).toBe("102px");
  });

  it("does not resize the box inside the resize observer's callback: the next frame does", () => {
    render(<SceneCanvas countText="" labels={labels} agents={roster} />);
    tick();
    const before = wrapper().style.height;
    // A narrower box wants a shorter scene. Setting that height in the callback would resize the element being
    // observed, which browsers report as a "ResizeObserver loop" error.
    box.width = 600;
    resize();
    expect(wrapper().style.height).toBe(before);
    tick();
    expect(wrapper().style.height).toBe(`${fit().height}px`);
    expect(wrapper().style.height).not.toBe(before);
    expect(canvas().width).toBe(600);
  });

  it("settles after one resize: measuring again without a change does not redraw", () => {
    box.height = 300;
    render(<SceneCanvas countText="" labels={labels} agents={roster} fill />);
    tick();
    const first = drawImages();
    resize();
    resize();
    tick();
    expect(drawImages()).toBe(first);
  });
});
