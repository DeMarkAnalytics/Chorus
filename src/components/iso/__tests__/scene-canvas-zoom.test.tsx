// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlacedAgent } from "@/lib/pixel-scene-layout";
import type { PlacedTag } from "@/lib/iso/render";
import type { SceneView } from "@/lib/iso/scene";

// Zoom and position of the scene. jsdom has no layout, so the scene box is stubbed to 900 x 500 CSS px with its top
// left at the page's origin: a client position is a box position. What a frame drew is read from the renderer's two
// entry points, which are wrapped to record the view they were given.

const drawn = vi.hoisted(() => ({
  floors: [] as Array<{ view: SceneView; cull?: boolean; spriteDpr?: number }>,
  items: [] as Array<{ view: SceneView; cull?: boolean; spriteDpr?: number; reused: boolean; tags: Map<string, PlacedTag> }>,
}));
vi.mock("@/lib/iso/render", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/iso/render")>();
  return {
    ...actual,
    drawFloor: (...args: Parameters<typeof actual.drawFloor>) => {
      drawn.floors.push({ view: args[2], cull: args[5]?.cull, spriteDpr: args[5]?.spriteDpr });
      return actual.drawFloor(...args);
    },
    drawItems: (input: Parameters<typeof actual.drawItems>[0]) => {
      const tags = actual.drawItems(input);
      drawn.items.push({ view: input.view, cull: input.cull, spriteDpr: input.spriteDpr, reused: input.tags !== undefined, tags });
      return tags;
    },
  };
});

const assetState = vi.hoisted(() => ({ loads: [] as number[] }));
vi.mock("@/lib/iso/assets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/iso/assets")>();
  return {
    ...actual,
    createAssetProvider: () => ({
      provider: new actual.PlaceholderProvider(),
      // Baked scales 1 and 2, as the real manifest has.
      load: async (dpr: number) => {
        assetState.loads.push(dpr);
        return dpr > 1 ? 2 : 1;
      },
      failedFrames: () => [],
    }),
  };
});

import { SceneCanvas, resetSceneAssetsForTests, type SceneCanvasProps } from "@/components/iso/scene-canvas";
import { buildLayout } from "@/lib/iso/layout";
import { settledAt } from "@/lib/iso/__tests__/settled";
import { PX_PER_M, gridToScreen } from "@/lib/iso/projection";
import { limits, panBy, reveal, viewFor, viewTop, zoomAt, type ViewBox, type Viewport } from "@/lib/iso/viewport";

const labels = { desks: "Desks", waiting: "Waiting", library: "Library", whiteboards: "Whiteboards", arcade: "Arcade" };
const zoomLabels = { zoomIn: "Zoom in", zoomOut: "Zoom out", wholeScene: "Show whole scene" };
const BOX = { width: 900, height: 500 };
const layout = buildLayout(2);
const boxOf = (right = 0): ViewBox => ({ bounds: layout.bounds, floors: layout.floors, ...BOX, covered: { right, bottom: 0 } });
const box = boxOf();
const MIDDLE = { sx: BOX.width / 2, sy: BOX.height / 2 };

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
let reducedMotion: boolean;

beforeEach(() => {
  drawn.floors.length = 0;
  drawn.items.length = 0;
  assetState.loads.length = 0;
  time = 0;
  reducedMotion = false;
  resetSceneAssetsForTests();
  vi.spyOn(performance, "now").mockImplementation(() => time);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => BOX.width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => BOX.height);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => ((frame = cb), 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduced-motion") && reducedMotion }));
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no assets in tests")));
  vi.stubGlobal("devicePixelRatio", 1);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const agent = (key: string, home: number): PlacedAgent => ({ key, name: key, activity: "working", zone: "workstation", home });
const roster = [agent("a", 0), agent("b", 1)];

function tick(ms = 16) {
  time += ms;
  act(() => frame(time));
}

function mount(props: Partial<SceneCanvasProps> = {}) {
  const all: SceneCanvasProps = { agents: roster, countText: "", labels, fill: true, zoomLabels, sceneLabel: "Workspace scene", ...props };
  const view = render(<SceneCanvas {...all} />);
  tick();
  return { ...view, update: (next: Partial<SceneCanvasProps>) => view.rerender(<SceneCanvas {...all} {...next} />) };
}

const canvas = () => screen.getByTestId("pixel-canvas") as HTMLCanvasElement;
const sceneBox = () => screen.getByRole("group", { name: "Workspace scene" });
const button = (name: string) => screen.getByRole("button", { name });
const lastView = () => drawn.items[drawn.items.length - 1].view;
const scaleOf = (view: SceneView) => view.camera.pxPerM / PX_PER_M;

/** The camera the scene last drew with, against the one a state gives. */
function expectDrawn(v: Viewport, at: ViewBox = box) {
  const want = viewFor(v, at);
  const got = lastView();
  expect(got.camera.pxPerM).toBeCloseTo(want.camera.pxPerM, 6);
  expect(got.camera.originX).toBeCloseTo(want.camera.originX, 6);
  expect(got.camera.originY).toBeCloseTo(want.camera.originY, 6);
  expect([got.width, got.height]).toEqual([want.width, want.height]);
}

const wheel = (deltaY: number, at = MIDDLE, init: WheelEventInit = {}) => fireEvent.wheel(sceneBox(), { deltaY, clientX: at.sx, clientY: at.sy, ...init });
const pointer = (type: "pointerDown" | "pointerMove" | "pointerUp" | "pointerCancel", x: number, y: number, init: PointerEventInit = {}) =>
  fireEvent[type](canvas(), { pointerId: 1, pointerType: "mouse", button: 0, clientX: x, clientY: y, ...init });
const key = (name: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(sceneBox(), { key: name, ...init });

/** A state zoomed in far enough to move on both axes. */
function zoomIn(times = 6): Viewport {
  let v: Viewport = null;
  for (let i = 0; i < times; i++) {
    wheel(-100);
    v = zoomAt(v, box, 1.2, MIDDLE.sx, MIDDLE.sy);
  }
  tick();
  return v;
}

describe("the whole scene", () => {
  it("is drawn as before: the fitted camera, on a canvas as tall as the scene, with nothing left out", () => {
    mount();
    const view = viewFor(null, box);
    expect(lastView()).toEqual(view);
    expect(drawn.items[0].cull).toBe(false);
    expect(drawn.floors[0].cull).toBe(false);
    expect([canvas().width, canvas().height]).toEqual([view.width, view.height]);
    expect(canvas().style.top).toBe(`${viewTop(view, box)}px`);
  });

  it("names the scene, takes the keyboard focus, and keeps the canvas out of the accessibility tree", () => {
    mount();
    expect(sceneBox().tabIndex).toBe(0);
    expect(canvas().getAttribute("aria-hidden")).toBe("true");
  });
});

describe("the wheel", () => {
  it("zooms at the pointer, about 1.2 times a notch, and covers the box with the canvas", () => {
    mount();
    const at = { sx: 300, sy: 200 };
    wheel(-100, at);
    tick();
    const v = zoomAt(null, box, 1.2, at.sx, at.sy);
    expectDrawn(v);
    expect([canvas().width, canvas().height]).toEqual([BOX.width, BOX.height]);
    expect(canvas().style.top).toBe("0px");
    wheel(100, at);
    tick();
    expectDrawn(null);
  });

  it("reads lines and pages into pixels, takes smaller steps for small movements, and larger ones for a pinch", () => {
    mount();
    // Three lines are one notch.
    wheel(-3, MIDDLE, { deltaMode: 1 });
    tick();
    expectDrawn(zoomAt(null, box, 1.2, MIDDLE.sx, MIDDLE.sy));
    wheel(1, MIDDLE, { deltaMode: 2 });
    tick();
    expectDrawn(null);
    // A trackpad sends many small steps.
    wheel(-10);
    tick();
    const small = scaleOf(lastView()) / scaleOf(viewFor(null, box));
    expect(small).toBeCloseTo(1.2 ** 0.2, 6);
    wheel(10);
    tick();
    // The same movement as a pinch (ctrlKey) zooms further.
    wheel(-10, MIDDLE, { ctrlKey: true });
    tick();
    expect(scaleOf(lastView()) / scaleOf(viewFor(null, box))).toBeCloseTo(Math.exp(0.1), 6);
  });

  it("is always cancelled, so the window never scrolls: at a zoom limit, and for a sideways movement", () => {
    mount();
    expect(wheel(100)).toBe(false);
    expect(fireEvent.wheel(sceneBox(), { deltaX: 40, deltaY: 0 })).toBe(false);
    for (let i = 0; i < 40; i++) expect(wheel(-100)).toBe(false);
    tick();
    expect(scaleOf(lastView())).toBe(1);
    const frames = drawn.items.length;
    // Sideways alone moves nothing.
    fireEvent.wheel(sceneBox(), { deltaX: 40, deltaY: 0 });
    tick();
    expect(drawn.items.length).toBe(frames);
  });
});

describe("a move", () => {
  it("redraws the floor, the agents and the name tags with the one new camera", () => {
    mount();
    const v = zoomIn();
    const before = drawn.items[drawn.items.length - 1];
    const tagBefore = before.tags.get("a")!.rect;
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", 370, 320);
    tick();
    const moved = panBy(v, box, -30, 20);
    expectDrawn(moved);
    const frameNow = drawn.items[drawn.items.length - 1];
    const floor = drawn.floors[drawn.floors.length - 1];
    expect(floor.view.camera).toEqual(frameNow.view.camera);
    // Placed again for the new camera, not reused: the tag moved with its agent.
    expect(frameNow.reused).toBe(false);
    const tag = frameNow.tags.get("a")!.rect;
    expect(tag.x - tagBefore.x).toBeCloseTo(-30, 6);
    expect(tag.y - tagBefore.y).toBeCloseTo(20, 6);
    // Zoomed, what lies outside the canvas is left out.
    expect([floor.cull, frameNow.cull]).toEqual([true, true]);
  });

  it("keeps the floor as a bitmap once the camera rests, and reuses the tags", () => {
    const view = mount();
    zoomIn();
    // The zoom has rested: the frame that takes the new sprite scale still draws its tiles straight onto the scene.
    tick(200);
    const floors = drawn.floors.length;
    // The next frame at the same camera builds the bitmap; the ones after it draw no floor tiles at all.
    view.update({ selectedKeys: ["a"] });
    tick();
    expect(drawn.floors.length).toBe(floors + 1);
    view.update({ selectedKeys: ["b"] });
    tick();
    view.update({ selectedKeys: [] });
    tick();
    expect(drawn.floors.length).toBe(floors + 1);
    expect(drawn.items[drawn.items.length - 1].reused).toBe(true);
  });
});

describe("clicks", () => {
  const feet = (v: Viewport, home: number) => {
    const at = settledAt(layout, "workstation", home);
    return gridToScreen(at.gx, at.gy, 0, viewFor(v, box).camera);
  };

  it("selects the agent that is drawn under the pointer after zooming and moving", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    let v = zoomIn();
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", 340, 330);
    pointer("pointerUp", 340, 330);
    v = panBy(v, box, -60, 30);
    tick();
    // The click that ends the drag selects nothing.
    fireEvent.click(canvas(), { clientX: 340, clientY: 330 });
    expect(onAgentsSelect).not.toHaveBeenCalled();
    for (const [name, home] of [["a", 0], ["b", 1]] as const) {
      const at = feet(v, home);
      fireEvent.click(canvas(), { clientX: at.sx, clientY: at.sy - 20 });
      expect(onAgentsSelect).toHaveBeenLastCalledWith([name]);
    }
    // Where agent a stood before the zoom there is nobody now.
    onAgentsSelect.mockClear();
    const was = feet(null, 0);
    fireEvent.click(canvas(), { clientX: was.sx, clientY: was.sy + viewTop(viewFor(null, box), box) - 20 });
    expect(onAgentsSelect).not.toHaveBeenCalled();
  });

  it("selects through a name tag where it is drawn now", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    zoomIn(3);
    const tag = drawn.items[drawn.items.length - 1].tags.get("b")!.rect;
    fireEvent.click(canvas(), { clientX: tag.x + tag.w / 2, clientY: tag.y + tag.h / 2 });
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["b"]);
  });
});

describe("dragging", () => {
  it("moves the scene with the left and with the right button, once the pointer has moved 4 px", () => {
    for (const button of [0, 2]) {
      const view = mount();
      const v = zoomIn();
      pointer("pointerDown", 400, 300, { button });
      // Less than 4 px is still a click.
      pointer("pointerMove", 402, 302, { button });
      tick();
      expectDrawn(v);
      pointer("pointerMove", 430, 280, { button });
      tick();
      expectDrawn(panBy(v, box, 30, -20));
      expect(canvas().style.cursor).toBe("grabbing");
      // The scene stays under the pointer: back at the start, it is where it was.
      pointer("pointerMove", 400, 300, { button });
      tick();
      expectDrawn(v);
      pointer("pointerUp", 400, 300, { button });
      view.unmount();
      drawn.items.length = 0;
    }
  });

  it("selects on a press that moves less than 4 px, with the left button only", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    const v = zoomIn();
    const at = settledAt(layout, "workstation", 0);
    const feet = gridToScreen(at.gx, at.gy, 0, viewFor(v, box).camera);
    const [x, y] = [feet.sx, feet.sy - 20];
    pointer("pointerDown", x, y);
    pointer("pointerMove", x + 2, y + 1);
    pointer("pointerUp", x + 2, y + 1);
    fireEvent.click(canvas(), { clientX: x + 2, clientY: y + 1 });
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["a"]);
    // The right button selects nothing: it sends no click.
    onAgentsSelect.mockClear();
    pointer("pointerDown", x, y, { button: 2 });
    pointer("pointerUp", x, y, { button: 2 });
    expect(onAgentsSelect).not.toHaveBeenCalled();
  });

  it("does not suppress a later click when the drag's own click never came", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    let v = zoomIn();
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", 430, 300);
    pointer("pointerUp", 430, 300);
    v = panBy(v, box, 30, 0);
    tick();
    const at = settledAt(layout, "workstation", 0);
    const feet = gridToScreen(at.gx, at.gy, 0, viewFor(v, box).camera);
    pointer("pointerDown", feet.sx, feet.sy - 20);
    pointer("pointerUp", feet.sx, feet.sy - 20);
    fireEvent.click(canvas(), { clientX: feet.sx, clientY: feet.sy - 20 });
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["a"]);
    // Nor a tap with a finger, which does not drag: on a laptop with a touch screen it can follow a mouse drag.
    onAgentsSelect.mockClear();
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", 430, 300);
    pointer("pointerUp", 430, 300);
    tick();
    const moved = gridToScreen(at.gx, at.gy, 0, viewFor(panBy(v, box, 30, 0), box).camera);
    pointer("pointerDown", moved.sx, moved.sy - 20, { pointerType: "touch" });
    pointer("pointerUp", moved.sx, moved.sy - 20, { pointerType: "touch" });
    fireEvent.click(canvas(), { clientX: moved.sx, clientY: moved.sy - 20 });
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["a"]);
  });

  it("ignores touch pointers and other buttons", () => {
    mount();
    const v = zoomIn();
    pointer("pointerDown", 400, 300, { pointerType: "touch" });
    pointer("pointerMove", 300, 200, { pointerType: "touch" });
    pointer("pointerUp", 300, 200, { pointerType: "touch" });
    pointer("pointerDown", 400, 300, { button: 1 });
    pointer("pointerMove", 300, 200, { button: 1 });
    pointer("pointerUp", 300, 200, { button: 1 });
    tick();
    expectDrawn(v);
    // A pen drags like a mouse.
    pointer("pointerDown", 400, 300, { pointerType: "pen" });
    pointer("pointerMove", 380, 300, { pointerType: "pen" });
    tick();
    expectDrawn(panBy(v, box, -20, 0));
  });

  it("ends on a cancelled pointer, and follows only the pointer that started it", () => {
    mount();
    const v = zoomIn();
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", 300, 300, { pointerId: 2 });
    tick();
    expectDrawn(v);
    pointer("pointerMove", 380, 300);
    pointer("pointerCancel", 380, 300);
    pointer("pointerMove", 200, 300);
    tick();
    expectDrawn(panBy(v, box, -20, 0));
    expect(canvas().style.cursor).not.toBe("grabbing");
  });

  it("shows a hand that can grab where the scene can move, and a pointing hand over an agent", () => {
    mount({ onAgentsSelect: vi.fn() });
    fireEvent.mouseMove(canvas(), { clientX: 5, clientY: 5 });
    expect(canvas().style.cursor).toBe("");
    const v = zoomIn();
    fireEvent.mouseMove(canvas(), { clientX: 5, clientY: 5 });
    expect(canvas().style.cursor).toBe("grab");
    const at = settledAt(layout, "workstation", 0);
    const feet = gridToScreen(at.gx, at.gy, 0, viewFor(v, box).camera);
    fireEvent.mouseMove(canvas(), { clientX: feet.sx, clientY: feet.sy - 20 });
    expect(canvas().style.cursor).toBe("pointer");
  });
});

describe("the browser's menu", () => {
  it("does not open over the scene", () => {
    mount();
    expect(fireEvent.contextMenu(canvas())).toBe(false);
    expect(fireEvent.contextMenu(sceneBox())).toBe(false);
    // Elsewhere it is left alone.
    expect(fireEvent.contextMenu(document.body)).toBe(true);
  });

  it("is held back once where a right-drag ends outside the scene, on systems that open it on release", () => {
    vi.useFakeTimers();
    mount();
    zoomIn();
    pointer("pointerDown", 400, 300, { button: 2 });
    pointer("pointerMove", 900, 700, { button: 2 });
    pointer("pointerUp", 900, 700, { button: 2 });
    expect(fireEvent.contextMenu(document.body)).toBe(false);
    // Only that one.
    expect(fireEvent.contextMenu(document.body)).toBe(true);
    vi.useRealTimers();
  });

  it("is held back with the press on systems that open it then, and no menu after the release is taken", () => {
    mount();
    zoomIn();
    pointer("pointerDown", 400, 300, { button: 2 });
    expect(fireEvent.contextMenu(canvas())).toBe(false);
    pointer("pointerMove", 900, 700, { button: 2 });
    pointer("pointerUp", 900, 700, { button: 2 });
    expect(fireEvent.contextMenu(document.body)).toBe(true);
  });

  it("stops waiting for a menu after a moment, at the next press anywhere, and when the scene goes away", () => {
    vi.useFakeTimers();
    const rightDrag = () => {
      pointer("pointerDown", 400, 300, { button: 2 });
      pointer("pointerMove", 900, 700, { button: 2 });
      pointer("pointerUp", 900, 700, { button: 2 });
    };
    const view = mount();
    zoomIn();
    rightDrag();
    vi.advanceTimersByTime(600);
    expect(fireEvent.contextMenu(document.body)).toBe(true);
    rightDrag();
    fireEvent.pointerDown(document.body, { button: 2 });
    expect(fireEvent.contextMenu(document.body)).toBe(true);
    pointer("pointerDown", 400, 300, { button: 2 });
    view.unmount();
    expect(fireEvent.contextMenu(document.body)).toBe(true);
    vi.useRealTimers();
  });
});

describe("keys", () => {
  it("zoom with plus and minus, in steps of 1.5 at the middle, and show the whole scene with 0", () => {
    reducedMotion = true;
    mount();
    let v: Viewport = null;
    for (const name of ["+", "="]) {
      expect(key(name)).toBe(false);
      v = zoomAt(v, box, 1.5, MIDDLE.sx, MIDDLE.sy);
      tick();
      expectDrawn(v);
    }
    for (const name of ["-", "_"]) {
      expect(key(name)).toBe(false);
      v = zoomAt(v, box, 1 / 1.5, MIDDLE.sx, MIDDLE.sy);
      tick();
      expectDrawn(v);
    }
    key("+");
    expect(key("0")).toBe(false);
    tick();
    expectDrawn(null);
  });

  it("move the view by 80 px with the arrows: an arrow shows what lies in its direction", () => {
    mount();
    let v = zoomIn();
    const steps: Array<[string, number, number]> = [["ArrowRight", -80, 0], ["ArrowDown", 0, -80], ["ArrowLeft", 80, 0], ["ArrowUp", 0, 80]];
    for (const [name, dx, dy] of steps) {
      expect(key(name)).toBe(false);
      v = panBy(v, box, dx, dy);
      tick();
      expectDrawn(v);
    }
  });

  it("leave an arrow to the browser on an axis where the scene cannot move", () => {
    mount();
    // The whole scene cannot move at all.
    for (const name of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) expect(key(name)).toBe(true);
    // Zoomed in a little, the scene is larger than its box on one axis only.
    wheel(-10);
    tick();
    const can = limits(zoomAt(null, box, 1.2 ** 0.2, MIDDLE.sx, MIDDLE.sy), box);
    expect(can.canPanX).not.toBe(can.canPanY);
    expect(key("ArrowLeft")).toBe(!can.canPanX);
    expect(key("ArrowUp")).toBe(!can.canPanY);
  });

  it("stay with the browser with Ctrl, Cmd or Alt, and for keys the scene does not know", () => {
    mount();
    const v = zoomIn();
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      for (const name of ["+", "-", "0", "ArrowLeft"]) expect(key(name, init)).toBe(true);
    }
    expect(key("a")).toBe(true);
    expect(key("Enter")).toBe(true);
    tick();
    expectDrawn(v);
  });

  it("work from a zoom button that has the focus", () => {
    reducedMotion = true;
    mount();
    fireEvent.keyDown(button("Zoom out"), { key: "+" });
    tick();
    expectDrawn(zoomAt(null, box, 1.5, MIDDLE.sx, MIDDLE.sy));
  });
});

describe("the buttons", () => {
  it("are hidden without their names", () => {
    mount({ zoomLabels: null });
    expect(screen.queryByTestId("pixel-zoom-buttons")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("zoom in steps of 1.5 at the middle of the part that is not covered, and bring back the whole scene", () => {
    reducedMotion = true;
    const covered = { right: 320, bottom: 0 };
    mount({ covered });
    const at = boxOf(320);
    fireEvent.click(button("Zoom in"));
    tick();
    let v = zoomAt(null, at, 1.5, (BOX.width - 320) / 2, BOX.height / 2);
    expectDrawn(v, at);
    fireEvent.click(button("Zoom in"));
    fireEvent.click(button("Zoom out"));
    tick();
    v = zoomAt(zoomAt(v, at, 1.5, 290, 250), at, 1 / 1.5, 290, 250);
    expectDrawn(v, at);
    fireEvent.click(button("Show whole scene"));
    tick();
    expectDrawn(null, at);
  });

  it("are each disabled by their own condition, and keep the focus when they reach it", () => {
    reducedMotion = true;
    mount();
    const disabled = (name: string) => button(name).getAttribute("aria-disabled") === "true";
    // The whole scene: nothing to zoom out to, and nothing to go back to.
    expect([disabled("Zoom in"), disabled("Zoom out"), disabled("Show whole scene")]).toEqual([false, true, true]);
    // A disabled button does nothing, and is still a button that can be focused.
    fireEvent.click(button("Zoom out"));
    expect(button("Zoom out").hasAttribute("disabled")).toBe(false);
    button("Zoom in").focus();
    for (let i = 0; i < 12; i++) fireEvent.click(button("Zoom in"));
    tick();
    expect(scaleOf(lastView())).toBe(1);
    expect([disabled("Zoom in"), disabled("Zoom out"), disabled("Show whole scene")]).toEqual([true, false, false]);
    expect(document.activeElement).toBe(button("Zoom in"));
    fireEvent.click(button("Show whole scene"));
    expect([disabled("Zoom in"), disabled("Zoom out"), disabled("Show whole scene")]).toEqual([false, true, true]);
  });

  it("tell zoom out and whole scene apart when the scene is moved for a panel at the fitted scale", () => {
    const covered = { right: 320, bottom: 0 };
    mount({ covered });
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", 300, 300);
    pointer("pointerUp", 300, 300);
    tick();
    expectDrawn(panBy(null, boxOf(320), -100, 0), boxOf(320));
    const disabled = (name: string) => button(name).getAttribute("aria-disabled") === "true";
    expect([disabled("Zoom out"), disabled("Show whole scene")]).toEqual([true, false]);
  });

  it("name each button for screen readers and tell its key", () => {
    mount();
    expect(button("Zoom in").getAttribute("aria-keyshortcuts")).toBe("+");
    expect(button("Zoom out").getAttribute("aria-keyshortcuts")).toBe("-");
    expect(button("Show whole scene").getAttribute("aria-keyshortcuts")).toBe("0");
  });
});

describe("a slide", () => {
  it("takes the scene to a button's zoom in at most 200 ms", () => {
    mount();
    fireEvent.click(button("Zoom in"));
    const target = zoomAt(null, box, 1.5, MIDDLE.sx, MIDDLE.sy);
    const fit = scaleOf(viewFor(null, box));
    const goal = scaleOf(viewFor(target, box));
    tick(50);
    const early = scaleOf(lastView());
    expect(early).toBeGreaterThan(fit);
    expect(early).toBeLessThan(goal);
    tick(100);
    expect(scaleOf(lastView())).toBeGreaterThan(early);
    tick(50);
    expectDrawn(target);
    // And stops there: an idle scene is not drawn again for it.
    const frames = drawn.items.length;
    tick(5);
    expect(drawn.items.length).toBe(frames);
  });

  it("counts a second press from where the first one is going, so two fast presses zoom as far as two slow ones", () => {
    mount();
    fireEvent.click(button("Zoom in"));
    tick(40);
    fireEvent.click(button("Zoom in"));
    tick(250);
    expectDrawn(zoomAt(zoomAt(null, box, 1.5, MIDDLE.sx, MIDDLE.sy), box, 1.5, MIDDLE.sx, MIDDLE.sy));
  });

  it("is replaced by a new input, which starts from where the scene is", () => {
    mount();
    fireEvent.click(button("Zoom in"));
    tick(60);
    const mid = scaleOf(lastView());
    // The wheel does not slide: it zooms from where the slide had got to, and the slide is over.
    wheel(-100);
    tick(1);
    const after = scaleOf(lastView());
    expect(after).toBeGreaterThan(mid);
    expect(after).toBeLessThan(mid * 1.2 * 1.02);
    tick(300);
    expect(scaleOf(lastView())).toBeCloseTo(after, 9);
  });

  it("also takes the keys, the whole scene and a picked agent there, but not the wheel, a drag or an arrow", () => {
    mount();
    const moving = () => {
      tick(50);
      const a = scaleOf(lastView());
      const ax = lastView().camera.originX;
      tick(50);
      return scaleOf(lastView()) !== a || lastView().camera.originX !== ax;
    };
    key("+");
    expect(moving()).toBe(true);
    tick(300);
    key("0");
    expect(moving()).toBe(true);
    tick(300);
    wheel(-100);
    tick(1);
    expect(moving()).toBe(false);
    zoomIn();
    key("ArrowLeft");
    tick(1);
    expect(moving()).toBe(false);
  });

  it("does not happen with reduced motion: the scene is there on the next frame", () => {
    reducedMotion = true;
    mount();
    fireEvent.click(button("Zoom in"));
    tick(1);
    expectDrawn(zoomAt(null, box, 1.5, MIDDLE.sx, MIDDLE.sy));
    key("0");
    tick(1);
    expectDrawn(null);
  });
});

describe("a new scope, size or panel", () => {
  it("shows the whole scene again when the view key changes, and only then", () => {
    const view = mount({ viewKey: "all" });
    const v = zoomIn();
    view.update({ viewKey: "all", agents: [...roster] });
    tick();
    expectDrawn(v);
    view.update({ viewKey: "project:p" });
    tick();
    expectDrawn(null);
    expect(button("Show whole scene").getAttribute("aria-disabled")).toBe("true");
  });

  it("keeps the zoom and the middle on a resize", () => {
    mount();
    const v = zoomIn();
    BOX.width = 700;
    BOX.height = 420;
    try {
      // Without a ResizeObserver the scene measures again when its layout or fill changes; a new roster of the same size does neither.
      const wider: ViewBox = { ...box, width: 700, height: 420 };
      act(() => window.dispatchEvent(new Event("resize")));
      cleanup();
      drawn.items.length = 0;
      mount();
      expect(lastView()).toEqual(viewFor(null, wider));
      expect(scaleOf(viewFor(v, wider))).toBeCloseTo(scaleOf(viewFor(v, box)), 9);
    } finally {
      BOX.width = 900;
      BOX.height = 500;
    }
  });

  it("brings the scene back within its normal limits when the panel closes", () => {
    const view = mount({ covered: { right: 320, bottom: 0 } });
    const at = boxOf(320);
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", -400, 300);
    pointer("pointerUp", -400, 300);
    tick();
    expectDrawn(panBy(null, at, -800, 0), at);
    expect(lastView()).not.toEqual(viewFor(null, box));
    view.update({ covered: { right: 0, bottom: 0 } });
    tick();
    expectDrawn(null);
  });
});

describe("a picked agent", () => {
  /** The rectangle the scene is asked to show: the agent's body and tag as drawn, plus 16 px, in box px. */
  function rectOf(agentKey: string) {
    const last = drawn.items[drawn.items.length - 1];
    const tag = last.tags.get(agentKey)!.rect;
    return { tag, top: viewTop(last.view, box) };
  }

  it("is brought into view when it is outside, by a slide that keeps the zoom", () => {
    const view = mount();
    let v = zoomIn(8);
    // Push the scene so that agent a is far off to the left.
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", -2000, 300);
    pointer("pointerUp", -2000, 300);
    v = panBy(v, box, -2400, 0);
    tick();
    const { tag } = rectOf("a");
    expect(tag.x + tag.w).toBeLessThan(0);
    view.update({ reveal: { key: "a" } });
    tick(1);
    tick(300);
    const shown = drawn.items[drawn.items.length - 1].tags.get("a")!.rect;
    // Just enough: the tag (or the body, whichever reaches further left) is 16 px inside the box.
    expect(shown.x).toBeGreaterThanOrEqual(16 - 1e-6);
    expect(shown.x).toBeLessThan(120);
    expect(scaleOf(lastView())).toBeCloseTo(scaleOf(viewFor(v, box)), 9);
  });

  it("is not moved when it is in view, and again when it is asked for again", () => {
    const view = mount();
    const v = zoomIn(2);
    view.update({ reveal: { key: "a" } });
    tick(1);
    tick(300);
    expectDrawn(v);
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", -2000, 300);
    pointer("pointerUp", -2000, 300);
    tick();
    const away = lastView().camera.originX;
    // The same agent, asked for again with a new request.
    view.update({ reveal: { key: "a" } });
    tick(1);
    tick(300);
    expect(lastView().camera.originX).toBeGreaterThan(away);
  });

  it("is moved out from under the panel, also with the whole scene showing", () => {
    reducedMotion = true;
    const view = mount();
    const whole = drawn.items[drawn.items.length - 1];
    // The agent that is drawn furthest right, and a panel that covers it.
    const [rightmost] = [...whole.tags.entries()].sort((p, q) => q[1].rect.x - p[1].rect.x);
    const tag = rightmost[1].rect;
    const right = Math.ceil(BOX.width - tag.x + 40);
    view.update({ covered: { right, bottom: 0 }, reveal: { key: rightmost[0] } });
    tick(1);
    const at = boxOf(right);
    const shown = drawn.items[drawn.items.length - 1].tags.get(rightmost[0])!.rect;
    expect(shown.x + shown.w).toBeLessThanOrEqual(BOX.width - right - 16 + 1e-6);
    // At the fitted scale: only the position changed.
    expect(scaleOf(lastView())).toBeCloseTo(scaleOf(viewFor(null, at)), 9);
    expect(reveal(null, at, { x: tag.x, y: tag.y, w: tag.w, h: tag.h })).not.toBeNull();
  });

  it("does nothing for an agent the scene does not have", () => {
    const view = mount();
    const v = zoomIn();
    view.update({ reveal: { key: "nobody" } });
    tick(1);
    tick(300);
    expectDrawn(v);
  });
});

describe("the sprite scale", () => {
  it("follows a zoom only once the zoom has been still for 150 ms, and then asks for the sharper props", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    mount();
    await act(async () => {});
    const first = [...assetState.loads];
    expect(first).toHaveLength(1);
    expect(first[0]).toBeLessThanOrEqual(1);
    const held = drawn.items[drawn.items.length - 1].spriteDpr;
    // Zooming: each step moves the zoom again.
    for (let i = 0; i < 8; i++) {
      wheel(-100);
      tick(40);
    }
    expect(scaleOf(lastView()) * 2).toBeGreaterThan(1);
    expect(drawn.items[drawn.items.length - 1].spriteDpr).toBe(held);
    expect(assetState.loads).toEqual(first);
    tick(100);
    expect(assetState.loads).toEqual(first);
    // Still for 150 ms: the new scale is taken, and its props are asked for once.
    tick(60);
    await act(async () => {});
    expect(assetState.loads).toHaveLength(2);
    expect(assetState.loads[1]).toBeGreaterThan(1);
    expect(drawn.items[drawn.items.length - 1].spriteDpr).toBe(assetState.loads[1]);
    tick(500);
    expect(assetState.loads).toHaveLength(2);
  });

  it("is never asked for by a zoom that only passes through", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    mount();
    await act(async () => {});
    const first = [...assetState.loads];
    for (let i = 0; i < 8; i++) {
      wheel(-100);
      tick(16);
    }
    expect(scaleOf(lastView()) * 2).toBeGreaterThan(1);
    for (let i = 0; i < 8; i++) {
      wheel(100);
      tick(16);
    }
    expectDrawn(null);
    tick(400);
    tick(400);
    await act(async () => {});
    expect(assetState.loads).toEqual(first);
  });

  it("is held during a button's slide as well", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    mount();
    await act(async () => {});
    const held = drawn.items[drawn.items.length - 1].spriteDpr;
    for (let i = 0; i < 4; i++) fireEvent.click(button("Zoom in"));
    tick(100);
    expect(drawn.items[drawn.items.length - 1].spriteDpr).toBe(held);
    tick(120);
    expect(assetState.loads).toHaveLength(1);
    tick(160);
    await act(async () => {});
    expect(assetState.loads).toHaveLength(2);
  });
});
