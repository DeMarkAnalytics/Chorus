// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SceneCanvas } from "@/components/iso/scene-canvas";
import { buildLayout, roomCapacity, slotsInUse } from "@/lib/iso/layout";
import { IsoMotion, type MotionTarget } from "@/lib/iso/motion";
import { fitScene } from "@/lib/iso/scene";
import { Waiting, type WaitingInput } from "@/lib/iso/waiting";
import { ACTIVITY_ZONE, type PlacedAgent } from "@/lib/pixel-scene-layout";

// The canvas hands the waiting agents to the `Waiting` module on every frame, gives its targets to the motion, and
// keeps the room at its size until the module and the motion say nobody is left in the part that goes away. jsdom has
// no layout or canvas, so the box is stubbed and the two classes are watched from outside.

const labels = { desks: "Desks", waiting: "Waiting", library: "Library", whiteboards: "Whiteboards", arcade: "Arcade" };
const box = { width: 900 };
const ctx = new Proxy({} as Record<string, unknown>, {
  get(target, name: string) {
    if (!(name in target)) target[name] = () => (name === "measureText" ? { width: 40 } : undefined);
    return target[name];
  },
  set(target, name: string, value) {
    target[name] = value;
    return true;
  },
});

let frame: FrameRequestCallback;
let time: number;
let reduced: boolean;
let visibility: DocumentVisibilityState;
let inputs: WaitingInput[];
let moves: MotionTarget[][];

beforeEach(() => {
  time = 0;
  reduced = false;
  visibility = "visible";
  inputs = [];
  moves = [];
  box.width = 900;
  // The same choices in every run.
  let seed = 11;
  vi.spyOn(Math, "random").mockImplementation(() => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  });
  vi.spyOn(performance, "now").mockImplementation(() => time);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => box.width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => 0);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => ((frame = cb), 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no manifest in tests")));
  vi.stubGlobal("devicePixelRatio", 1);
  const update = Waiting.prototype.update;
  vi.spyOn(Waiting.prototype, "update").mockImplementation(function (this: Waiting, input: WaitingInput) {
    inputs.push(input);
    return update.call(this, input);
  });
  const move = IsoMotion.prototype.update;
  vi.spyOn(IsoMotion.prototype, "update").mockImplementation(function (this: IsoMotion, ...args: Parameters<IsoMotion["update"]>) {
    moves.push([...args[0]]);
    return move.apply(this, args);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const agent = (key: string, home: number, activity: PlacedAgent["activity"] = "waiting"): PlacedAgent => ({ key, name: key, activity, zone: ACTIVITY_ZONE[activity], home });
const waiters = (count: number) => Array.from({ length: count }, (_, i) => agent(`w${i}`, i));
const scene = (agents: PlacedAgent[], collapsed = false) => <SceneCanvas countText="" labels={labels} agents={agents} collapsed={collapsed} />;

function tick(ms = 100, times = 1) {
  for (let i = 0; i < times; i++) {
    time += ms;
    act(() => frame(time));
  }
}
const wrapper = () => (screen.getByTestId("pixel-canvas") as HTMLCanvasElement).parentElement as HTMLElement;
const last = () => inputs.at(-1)!;
// The height the wrapper asks for tells which room is drawn.
const heightFor = (capacity: number) => {
  const layout = buildLayout(0, capacity);
  return `${fitScene(layout.bounds, box.width, layout.floors).height}px`;
};
const STOOLS = buildLayout(20).zones.waiting.slots;
const stool = (home: number) => STOOLS[home];
// The stools every walk into the waiting area crosses: a waiting agent takes them last.
const ENTRANCES = [0, 2];

describe("SceneCanvas and the waiting agents", () => {
  it("asks the module on every frame, and gives it the waiting agents, the researchers' seats and the walks", () => {
    const roster = [...waiters(3), agent("r", 5, "researching"), agent("d", 2, "working")];
    render(scene(roster));
    expect(inputs).toHaveLength(1);
    tick(100, 5);
    expect(inputs).toHaveLength(6);
    expect(inputs.map((i) => i.now)).toEqual([0, 100, 200, 300, 400, 500]);
    expect(last().waiting.map((w) => w.key)).toEqual(["w0", "w1", "w2"]);
    expect([...last().readers]).toEqual([5]);
    expect(last()).toMatchObject({ running: true, reducedMotion: false });
    expect(last().layout).toBe(last().keep);
    expect(last().layout.capacity).toBe(roomCapacity(roster.length, slotsInUse(roster)));
    expect(last().route("w1")).toEqual({ settled: true, tiles: [{ tx: stool(1).tx, ty: stool(1).ty }] });
    expect(last().route("nobody")).toBeUndefined();
  });

  it("seats each waiting agent at first, on its stool unless that is in an entrance, then walks the ones the module sends to a spot", () => {
    render(scene(waiters(12)));
    // The roster's places are set once; a frame in which no waiting agent moved sets none.
    expect(moves).toHaveLength(1);
    for (const t of moves[0]) {
      const home = Number(t.key.slice(1));
      expect(t).toMatchObject({ clip: "sit-wait" });
      if (!ENTRANCES.includes(home)) expect(t).toMatchObject({ tx: stool(home).tx, ty: stool(home).ty });
      for (const i of ENTRANCES) expect({ tx: t.tx, ty: t.ty }, t.key).not.toEqual({ tx: stool(i).tx, ty: stool(i).ty });
    }
    tick(100, 100);
    expect(moves).toHaveLength(1);
    // Within the longest time an agent sits, somebody has got up: a target off its stool, standing.
    tick(100, 600);
    expect(moves.length).toBeGreaterThan(1);
    // The stools of the room as drawn: a bigger room has stools where this one has open floor.
    const stools = new Set(last().layout.zones.waiting.slots.map((s) => `${s.tx}:${s.ty}`));
    const standing = moves.flat().filter((t) => t.clip !== "sit-wait");
    expect(standing.length).toBeGreaterThan(0);
    for (const t of standing) expect(stools.has(`${t.tx}:${t.ty}`), `${t.key} at ${t.tx}:${t.ty}`).toBe(false);
    // Every set of places still has all twelve agents in it.
    for (const targets of moves) expect(targets.map((t) => t.key).sort()).toEqual(waiters(12).map((a) => a.key).sort());
  });

  it("stops the module's timers while the scene is collapsed, the tab is hidden or the characters are too small to see", () => {
    const { rerender } = render(scene(waiters(3)));
    tick();
    expect(last().running).toBe(true);
    rerender(scene(waiters(3), true));
    tick();
    expect(last().running).toBe(false);
    rerender(scene(waiters(3)));
    tick();
    expect(last().running).toBe(true);

    visibility = "hidden";
    tick();
    expect(last().running).toBe(false);
    visibility = "visible";
    tick();
    expect(last().running).toBe(true);
  });

  it("does not run the timers in a box too narrow for the characters, or before the box is measured", () => {
    box.width = 60;
    const { unmount } = render(scene(waiters(3)));
    tick();
    expect(last().running).toBe(false);
    unmount();
    box.width = 0;
    render(scene(waiters(3)));
    tick();
    expect(last().running).toBe(false);
  });

  it("reports 'render' and stops the loop when the agents' step throws, so the flat view can take over", () => {
    const onFallback = vi.fn();
    render(<SceneCanvas countText="" labels={labels} agents={waiters(3)} collapsed={false} onFallback={onFallback} />);
    tick();
    vi.spyOn(Waiting.prototype, "update").mockImplementation(() => {
      throw new Error("boom");
    });
    const again = vi.fn();
    vi.stubGlobal("requestAnimationFrame", again);
    tick();
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledWith("render", expect.objectContaining({ message: "boom" }));
    expect(again).not.toHaveBeenCalled();
  });

  it("passes reduced motion on, and then sets no places of the module's", () => {
    reduced = true;
    render(scene(waiters(12)));
    tick(100, 700);
    expect(inputs.every((i) => i.reducedMotion)).toBe(true);
    expect(moves).toHaveLength(1);
    for (const t of moves[0]) expect(t).toMatchObject({ tx: stool(Number(t.key.slice(1))).tx, ty: stool(Number(t.key.slice(1))).ty });
  });

  it("draws the bigger room at once, and the smaller one only when the module and the motion have nobody in the part that goes away", () => {
    const many = waiters(20);
    const few = many.slice(0, 10);
    const big = roomCapacity(20, 20);
    const small = roomCapacity(10, 10);
    expect(small).toBeLessThan(big);
    expect(heightFor(small)).not.toBe(heightFor(big));

    const { rerender } = render(scene(few));
    expect(wrapper().style.height).toBe(heightFor(small));
    rerender(scene(many));
    expect(wrapper().style.height).toBe(heightFor(big));
    tick();
    expect(last().layout.capacity).toBe(big);
    expect(last().layout).toBe(last().keep);

    // Somebody is still in the part that goes away, by the module's word and then by the motion's.
    const held = vi.spyOn(Waiting.prototype, "within").mockReturnValue(false);
    rerender(scene(few));
    tick(100, 5);
    expect(wrapper().style.height).toBe(heightFor(big));
    expect(last().layout.capacity).toBe(big);
    expect(last().keep.capacity).toBe(small);
    expect(held).toHaveBeenLastCalledWith(last().keep);
    held.mockReturnValue(true);
    const walking = vi.spyOn(IsoMotion.prototype, "within").mockReturnValue(false);
    tick(100, 5);
    expect(wrapper().style.height).toBe(heightFor(big));
    expect(walking).toHaveBeenLastCalledWith(last().keep.walkable);

    // Nobody is: the room shrinks, and the places are set again for it.
    walking.mockReturnValue(true);
    const before = moves.length;
    tick();
    expect(wrapper().style.height).toBe(heightFor(small));
    expect(moves.length).toBe(before + 1);
    tick();
    expect(last().layout.capacity).toBe(small);
    expect(last().layout).toBe(last().keep);
  });
});
