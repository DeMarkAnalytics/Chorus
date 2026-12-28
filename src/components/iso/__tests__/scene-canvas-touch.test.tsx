// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlacedAgent } from "@/lib/pixel-scene-layout";
import type { PlacedTag } from "@/lib/iso/render";
import type { SceneView } from "@/lib/iso/scene";

// Fingers on the scene. jsdom has no layout, so the scene box is stubbed to 900 x 500 CSS px with its top left at the
// page's origin: a client position is a box position. Fingers are sent as the pointer events a browser makes of them;
// what the real browser does with a touch (scrolling, zooming the page, the click after a tap) is checked in the built
// app, not here.

const drawn = vi.hoisted(() => ({
  items: [] as Array<{ view: SceneView; tags: Map<string, PlacedTag> }>,
  // Moves the name tags of a frame before the scene gets them, as tags that make room for each other do.
  place: null as null | ((view: SceneView, tags: Map<string, PlacedTag>) => void),
}));
vi.mock("@/lib/iso/render", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/iso/render")>();
  return {
    ...actual,
    drawItems: (input: Parameters<typeof actual.drawItems>[0]) => {
      const tags = actual.drawItems(input);
      drawn.place?.(input.view, tags);
      drawn.items.push({ view: input.view, tags });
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
import { zoomButtonsRect } from "@/components/iso/scene-zoom-buttons";
import { buildLayout } from "@/lib/iso/layout";
import { settledAt } from "@/lib/iso/__tests__/settled";
import { PX_PER_M, gridToScreen, screenToGrid } from "@/lib/iso/projection";
import { rectsTouch } from "@/lib/iso/render";
import { onDevicePixels } from "@/lib/iso/room-picture";
import { limits, panBy, viewFor, viewTop, zoomAt, type ViewBox, type Viewport } from "@/lib/iso/viewport";

const labels = { desks: "Desks", waiting: "Waiting", library: "Library", whiteboards: "Whiteboards", arcade: "Arcade" };
const zoomLabels = { zoomIn: "Zoom in", zoomOut: "Zoom out", wholeScene: "Show whole scene" };
const BOX = { width: 900, height: 500 };
// The scene box of an upright phone, as the approved frames have it.
const PHONE = { width: 356, height: 744 };
const layout = buildLayout(2);
const boxOf = (right = 0, bottom = 0, size = BOX): ViewBox => ({ bounds: layout.bounds, floors: layout.floors, ...size, covered: { right, bottom } });
const box = boxOf();

function contextFor(): CanvasRenderingContext2D {
  return new Proxy({} as Record<string, unknown>, {
    get(target, name: string) {
      if (!(name in target)) target[name] = () => (name === "measureText" ? { width: 40 } : undefined);
      return target[name];
    },
    set(target, name: string, value) {
      target[name] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}
const contexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
function getContext(this: HTMLCanvasElement) {
  let made = contexts.get(this);
  if (!made) contexts.set(this, (made = contextFor()));
  return made;
}

let frame: FrameRequestCallback;
let time: number;
let reducedMotion: boolean;
let size: { width: number; height: number };

beforeEach(() => {
  drawn.items.length = 0;
  drawn.place = null;
  assetState.loads.length = 0;
  time = 0;
  reducedMotion = false;
  size = BOX;
  resetSceneAssetsForTests();
  vi.spyOn(performance, "now").mockImplementation(() => time);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(getContext as unknown as typeof HTMLCanvasElement.prototype.getContext);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => size.width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => size.height);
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
const drawnFor = (v: Viewport, at: ViewBox = box): SceneView => (v === null ? viewFor(v, at) : onDevicePixels(viewFor(v, at), window.devicePixelRatio));

function expectDrawn(v: Viewport, at: ViewBox = box) {
  const want = drawnFor(v, at);
  const got = lastView();
  expect(got.camera.pxPerM).toBeCloseTo(want.camera.pxPerM, 6);
  expect(got.camera.originX).toBeCloseTo(want.camera.originX, 6);
  expect(got.camera.originY).toBeCloseTo(want.camera.originY, 6);
  expect([got.width, got.height]).toEqual([want.width, want.height]);
}

type Kind = "pointerDown" | "pointerMove" | "pointerUp" | "pointerCancel" | "lostPointerCapture";
/** One finger's event, at a position of the box. The first finger of a touch is the primary one. */
const finger = (type: Kind, id: number, x: number, y: number, on: Element = sceneBox(), init: PointerEventInit = {}) =>
  fireEvent[type](on, { pointerId: id, pointerType: "touch", button: 0, buttons: type === "pointerDown" || type === "pointerMove" ? 1 : 0, clientX: x, clientY: y, ...init });
const wheel = (deltaY: number, x = BOX.width / 2, y = BOX.height / 2) => fireEvent.wheel(sceneBox(), { deltaY, clientX: x, clientY: y });

/** A state zoomed in far enough to move on both axes, by the wheel. */
function zoomIn(times = 6, at: ViewBox = box): Viewport {
  let v: Viewport = null;
  for (let i = 0; i < times; i++) {
    wheel(-100);
    v = zoomAt(v, at, 1.2, BOX.width / 2, BOX.height / 2);
  }
  tick();
  return v;
}

/**
 * Two fingers that go from one distance to another around a middle that stays, in steps: each step is one move of
 * each finger, as a browser sends them, and then a frame of the scene.
 */
function pinch(mid: { x: number; y: number }, from: number, to: number, { steps = 8, lift = true, on = undefined as Element | undefined } = {}) {
  finger("pointerDown", 1, mid.x - from / 2, mid.y, on, { isPrimary: true });
  finger("pointerDown", 2, mid.x + from / 2, mid.y, on);
  for (let i = 1; i <= steps; i++) {
    const d = from + ((to - from) * i) / steps;
    finger("pointerMove", 1, mid.x - d / 2, mid.y);
    finger("pointerMove", 2, mid.x + d / 2, mid.y);
    tick();
  }
  if (!lift) return;
  finger("pointerUp", 1, mid.x - to / 2, mid.y);
  finger("pointerUp", 2, mid.x + to / 2, mid.y);
}

/** The state after such a pinch, worked out with the scene's own functions, frame by frame. */
function pinched(v: Viewport, mid: { x: number; y: number }, from: number, to: number, steps = 8, at: ViewBox = box): Viewport {
  let was = from;
  for (let i = 1; i <= steps; i++) {
    const d = from + ((to - from) * i) / steps;
    v = zoomAt(v, at, d / was, mid.x, mid.y);
    was = d;
  }
  return v;
}

/** Where agent `a` stands in a view, as a point a click hits it at. */
function onAgent(view: SceneView) {
  const at = settledAt(layout, "workstation", 0);
  const feet = gridToScreen(at.gx, at.gy, 0, view.camera);
  return { x: feet.sx, y: feet.sy - 10 * Math.max(1, scaleOf(view) * 4) };
}

describe("a pinch", () => {
  it("zooms at the point between the fingers, which stays between them", () => {
    mount();
    const start = zoomIn(4);
    const mid = { x: 380, y: 230 };
    const view = viewFor(start, box);
    const held = screenToGrid(mid.x, mid.y, 0, view.camera);
    pinch(mid, 100, 220);
    tick();
    const v = pinched(start, mid, 100, 220);
    expectDrawn(v);
    expect(scaleOf(lastView())).toBeCloseTo(scaleOf(view) * 2.2, 6);
    // Within the half pixel that the camera moves onto a whole one.
    const at = gridToScreen(held.gx, held.gy, 0, lastView().camera);
    expect(Math.abs(at.sx - mid.x)).toBeLessThanOrEqual(0.5 + 1e-6);
    expect(Math.abs(at.sy - mid.y)).toBeLessThanOrEqual(0.5 + 1e-6);
  });

  it("starts from the whole scene on the empty space above and below the room, where there is no canvas", () => {
    // An upright phone: the room is much lower than the box.
    size = PHONE;
    const tall = boxOf(0, 0, PHONE);
    mount();
    const whole = viewFor(null, tall);
    const top = viewTop(whole, tall);
    // The canvas is as tall as the room: there is space above and below it.
    expect(top).toBeGreaterThan(100);
    expect(top + whole.height).toBeLessThan(PHONE.height - 100);
    expect(canvas().style.top).toBe(`${top}px`);
    for (const y of [40, PHONE.height - 40]) {
      const mid = { x: 178, y };
      // On the box itself: nothing else is there.
      pinch(mid, 60, 180, { on: sceneBox() });
      tick();
      expectDrawn(pinched(null, mid, 60, 180, 8, tall), tall);
      expect(scaleOf(lastView())).toBeCloseTo(scaleOf(whole) * 3, 6);
      // The room is still lower than its space: it stays centred from top to bottom, wherever the fingers are.
      expect(limits(pinched(null, mid, 60, 180, 8, tall), tall)).toMatchObject({ canPanX: true, canPanY: false });
      // And all the way back out: the whole scene in its normal position.
      pinch(mid, 300, 20, { on: sceneBox() });
      tick();
      expect(lastView()).toEqual(whole);
    }
  });

  it("stops at both limits", () => {
    mount();
    pinch({ x: 450, y: 250 }, 20, 2000, { steps: 30 });
    tick();
    expect(scaleOf(lastView())).toBe(1);
    expect(button("Zoom in").getAttribute("aria-disabled")).toBe("true");
    pinch({ x: 450, y: 250 }, 2000, 20, { steps: 30 });
    tick();
    expect(lastView()).toEqual(viewFor(null, box));
    expect(button("Zoom out").getAttribute("aria-disabled")).toBe("true");
    expect(button("Show whole scene").getAttribute("aria-disabled")).toBe("true");
  });

  it("moves the scene when both fingers move together", () => {
    mount();
    const start = zoomIn();
    finger("pointerDown", 1, 300, 250, undefined, { isPrimary: true });
    finger("pointerDown", 2, 500, 250);
    finger("pointerMove", 1, 330, 230);
    finger("pointerMove", 2, 530, 230);
    tick();
    expectDrawn(panBy(start, box, 30, -20));
  });

  it("takes all the moves that arrive before a frame as one change of the scene", () => {
    mount();
    const start = zoomIn();
    const moves = vi.fn();
    sceneBox().addEventListener("pointermove", moves);
    finger("pointerDown", 1, 300, 250, undefined, { isPrimary: true });
    finger("pointerDown", 2, 500, 250);
    tick();
    const draws = drawn.items.length;
    // Several moves of each finger, and nothing is drawn or changed until the frame.
    finger("pointerMove", 1, 290, 250);
    finger("pointerMove", 2, 520, 250);
    finger("pointerMove", 1, 250, 260);
    finger("pointerMove", 2, 550, 260);
    expect(moves).toHaveBeenCalledTimes(4);
    expect(drawn.items.length).toBe(draws);
    tick();
    expect(drawn.items.length).toBe(draws + 1);
    expectDrawn(panBy(zoomAt(start, box, 1.5, 400, 250), box, 0, 10));
    // A frame without a move changes nothing.
    tick();
    expect(drawn.items.length).toBe(draws + 1);
  });

  it("keeps the zoom at both limits when the fingers move together along their line, whichever moves first", () => {
    mount();
    // The closest zoom. Along the line between them each finger's move alone changes their distance: one by one,
    // the limit would swallow one half of the pair and keep the other.
    pinch({ x: 450, y: 250 }, 20, 2000, { lift: false });
    const most = lastView();
    expect(button("Zoom in").getAttribute("aria-disabled")).toBe("true");
    for (const order of [[1, 2], [2, 1], [1, 2], [2, 1]]) {
      const at = { 1: -550, 2: 1450 };
      for (const id of order) finger("pointerMove", id, at[id as 1 | 2] + (order[0] === 1 ? 40 : -40), 250);
      tick();
      expect(scaleOf(lastView())).toBe(scaleOf(most));
      for (const id of order) finger("pointerMove", id, at[id as 1 | 2], 250);
      tick();
    }
    expect(button("Zoom in").getAttribute("aria-disabled")).toBe("true");
    finger("pointerUp", 1, -550, 250);
    finger("pointerUp", 2, 1450, 250);
    // The whole scene: it stays the whole scene, and one finger could still scroll the window.
    fireEvent.click(button("Show whole scene"));
    tick(400);
    expectDrawn(null);
    finger("pointerDown", 1, 300, 250, undefined, { isPrimary: true });
    finger("pointerDown", 2, 500, 250);
    for (const order of [[1, 2], [2, 1]]) {
      for (const shift of [-40, 40, 0]) {
        for (const id of order) finger("pointerMove", id, (id === 1 ? 300 : 500) + shift, 250);
        tick();
        expectDrawn(null);
        expect(button("Show whole scene").getAttribute("aria-disabled")).toBe("true");
      }
    }
  });

  it("follows the fingers as far as they got when one comes up before the next frame", () => {
    mount();
    const start = zoomIn();
    finger("pointerDown", 1, 300, 250, undefined, { isPrimary: true });
    finger("pointerDown", 2, 500, 250);
    finger("pointerMove", 1, 250, 250);
    finger("pointerMove", 2, 550, 250);
    finger("pointerUp", 1, 250, 250);
    // The finger that is left drags from where the pinch ended.
    finger("pointerMove", 2, 570, 240);
    finger("pointerUp", 2, 570, 240);
    tick();
    expectDrawn(panBy(zoomAt(start, box, 1.5, 400, 250), box, 20, -10));
  });

  it("keeps what one finger did when the second goes down before the next frame", () => {
    mount();
    const v = zoomIn();
    finger("pointerDown", 1, 400, 300, undefined, { isPrimary: true });
    finger("pointerMove", 1, 440, 320);
    // No frame yet, and the pinch begins: the drag up to here is not lost with it.
    finger("pointerDown", 2, 500, 320);
    tick();
    const dragged = panBy(v, box, 40, 20);
    expectDrawn(dragged);
    // And the pinch counts from where both fingers are then.
    finger("pointerMove", 2, 560, 320);
    tick();
    expectDrawn(panBy(zoomAt(dragged, box, 120 / 60, 470, 320), box, 30, 0));
    finger("pointerUp", 1, 440, 320);
    finger("pointerUp", 2, 560, 320);
  });

  it("goes on from where a key's zoom ends when the key is pressed during the pinch", () => {
    mount();
    const mid = { x: 450, y: 250 };
    pinch(mid, 100, 200, { lift: false });
    const before = pinched(null, mid, 100, 200);
    expectDrawn(before);
    // The key's zoom slides for 200 ms. The fingers move on at once: nothing of it is lost.
    fireEvent.keyDown(sceneBox(), { key: "+" });
    const zoomed = zoomAt(before, box, 1.5, BOX.width / 2, BOX.height / 2);
    finger("pointerMove", 1, 350 + 10, 250);
    finger("pointerMove", 2, 550 + 10, 250);
    tick();
    expectDrawn(panBy(zoomed, box, 10, 0));
    finger("pointerUp", 1, 360, 250);
    finger("pointerUp", 2, 560, 250);
  });

  it("ignores a third finger", () => {
    mount();
    const start = zoomIn();
    finger("pointerDown", 1, 300, 250, undefined, { isPrimary: true });
    finger("pointerDown", 2, 500, 250);
    finger("pointerDown", 3, 700, 400);
    finger("pointerMove", 3, 100, 100);
    tick();
    expectDrawn(start);
    finger("pointerUp", 3, 100, 100);
    finger("pointerMove", 2, 530, 250);
    tick();
    expectDrawn(panBy(zoomAt(start, box, 230 / 200, 400, 250), box, 15, 0));
  });

  it("goes on as a drag with the finger that is left, without a jump", () => {
    mount();
    const start = zoomIn(4);
    const mid = { x: 400, y: 250 };
    pinch(mid, 100, 200, { lift: false });
    tick();
    const v = pinched(start, mid, 100, 200);
    expectDrawn(v);
    // The first finger lifts: nothing moves.
    finger("pointerUp", 1, 300, 250);
    tick();
    expectDrawn(v);
    // The other one drags from where it is, by as much as it moves.
    finger("pointerMove", 2, 503, 251);
    tick();
    expectDrawn(panBy(v, box, 3, 1));
    finger("pointerMove", 2, 440, 300);
    tick();
    expectDrawn(panBy(v, box, -60, 50));
  });

  it("asks for no sharper furniture while it only passes through a closer zoom", async () => {
    vi.stubGlobal("devicePixelRatio", 3);
    mount();
    await act(async () => {});
    const before = [...assetState.loads];
    // In to the closest zoom and out again, with frames drawn on the way, in less than the 150 ms a zoom has to rest.
    finger("pointerDown", 1, 440, 250, undefined, { isPrimary: true });
    finger("pointerDown", 2, 460, 250);
    for (let i = 1; i <= 6; i++) {
      finger("pointerMove", 2, 460 + 300 * i, 250);
      tick(10);
    }
    expect(scaleOf(lastView())).toBe(1);
    for (let i = 5; i >= 0; i--) {
      finger("pointerMove", 2, 460 + 300 * i, 250);
      tick(10);
    }
    finger("pointerMove", 2, 445, 250);
    finger("pointerUp", 2, 445, 250);
    finger("pointerUp", 1, 440, 250);
    tick(10);
    expect(lastView()).toEqual(viewFor(null, box));
    tick(400);
    await act(async () => {});
    expect(assetState.loads).toEqual(before);
  });
});

describe("one finger", () => {
  it("moves the zoomed scene once it has moved 10 px, counted from where it went down", () => {
    mount();
    const v = zoomIn();
    finger("pointerDown", 1, 400, 300, undefined, { isPrimary: true });
    finger("pointerMove", 1, 406, 305);
    tick();
    expectDrawn(v);
    finger("pointerMove", 1, 430, 280);
    tick();
    expectDrawn(panBy(v, box, 30, -20));
    finger("pointerUp", 1, 430, 280);
    // A finger of another touch drags from there.
    finger("pointerDown", 2, 100, 100, undefined, { isPrimary: true });
    finger("pointerMove", 2, 60, 100);
    tick();
    expectDrawn(panBy(panBy(v, box, 30, -20), box, -40, 0));
  });

  it("stops at the scene's edge, and waits there until the finger is back", () => {
    mount();
    const v = zoomIn();
    finger("pointerDown", 1, 400, 300, undefined, { isPrimary: true });
    finger("pointerMove", 1, 5000, 300);
    tick();
    const edge = lastView().camera;
    expect(limits(panBy(v, box, 4600, 0), box).canPanX).toBe(true);
    expect(edge.originX).toBeCloseTo(drawnFor(panBy(v, box, 4600, 0)).camera.originX, 6);
    finger("pointerMove", 1, 4000, 300);
    tick();
    expect(lastView().camera).toEqual(edge);
    finger("pointerMove", 1, 420, 300);
    tick();
    expectDrawn(panBy(v, box, 20, 0));
  });

  it("starts on the empty space below the room as well, once the scene can move there", () => {
    // A panel along the bottom of an upright phone: the whole scene may move up until its bottom edge meets the panel.
    size = PHONE;
    const at = boxOf(0, 330, PHONE);
    mount({ covered: { right: 0, bottom: 330 } });
    expect(limits(null, at)).toMatchObject({ whole: true, canPanY: true });
    const whole = viewFor(null, at);
    const below = viewTop(whole, at) + whole.height + 5;
    expect(below).toBeLessThan(PHONE.height);
    finger("pointerDown", 1, 178, below, sceneBox(), { isPrimary: true });
    finger("pointerMove", 1, 178, below - 40);
    tick();
    expectDrawn(panBy(null, at, 0, -40), at);
    expect(lastView().camera.originY).not.toBe(whole.camera.originY + viewTop(whole, at));
  });

  it("is not undone by a key that moves the scene during the drag", () => {
    mount();
    const v = zoomIn();
    finger("pointerDown", 1, 400, 300, undefined, { isPrimary: true });
    finger("pointerMove", 1, 430, 300);
    tick();
    fireEvent.keyDown(sceneBox(), { key: "ArrowLeft" });
    const moved = panBy(panBy(v, box, 30, 0), box, 80, 0);
    tick();
    expectDrawn(moved);
    // The drag goes on from there, counted from where the finger is now.
    finger("pointerMove", 1, 440, 310);
    tick();
    expectDrawn(panBy(moved, box, 10, 10));
  });

  it("stops a slide where it is when it goes down, and drags from there", () => {
    mount();
    fireEvent.click(button("Zoom in"));
    tick(60);
    const during = lastView();
    expect(scaleOf(during)).toBeGreaterThan(scaleOf(viewFor(null, box)));
    expect(scaleOf(during)).toBeLessThan(scaleOf(viewFor(null, box)) * 1.5);
    finger("pointerDown", 1, 400, 300, undefined, { isPrimary: true });
    tick(300);
    // Where the slide was at the touch, drawn 60 ms into it: no further.
    expect(lastView().camera).toEqual(during.camera);
    finger("pointerMove", 1, 400, 330);
    tick();
    expect(scaleOf(lastView())).toBe(scaleOf(during));
  });
});

describe("a tap", () => {
  it("selects the agent under it once, with the whole scene showing and zoomed in", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    const tap = (x: number, y: number) => {
      finger("pointerDown", 1, x, y, canvas(), { isPrimary: true });
      finger("pointerUp", 1, x, y, canvas());
      // The browser's click for the tap, at the canvas: client positions are canvas positions here.
      fireEvent.click(canvas(), { clientX: x, clientY: y });
    };
    let at = onAgent(viewFor(null, box));
    tap(at.x, at.y);
    expect(onAgentsSelect.mock.calls).toEqual([[["a"]]]);
    const v = zoomIn();
    at = onAgent(drawnFor(v));
    tap(at.x, at.y);
    expect(onAgentsSelect.mock.calls).toEqual([[["a"]], [["a"]]]);
    // A finger that moves less than 10 px is still a tap, and moves nothing.
    finger("pointerDown", 1, at.x, at.y, canvas(), { isPrimary: true });
    finger("pointerMove", 1, at.x + 6, at.y + 5, canvas());
    finger("pointerUp", 1, at.x + 6, at.y + 5, canvas());
    fireEvent.click(canvas(), { clientX: at.x + 6, clientY: at.y + 5 });
    tick();
    expect(onAgentsSelect).toHaveBeenCalledTimes(3);
    expectDrawn(v);
  });

  it("is measured from the canvas, which lies lower than the box's top edge while a low room is centred", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    const whole = viewFor(null, box);
    const top = 130;
    vi.spyOn(canvas(), "getBoundingClientRect").mockReturnValue({ left: 0, top, x: 0, y: top, width: whole.width, height: whole.height, right: whole.width, bottom: top + whole.height, toJSON: () => ({}) });
    const at = onAgent(whole);
    const tap = (x: number, y: number) => {
      finger("pointerDown", 1, x, y, canvas(), { isPrimary: true });
      finger("pointerUp", 1, x, y, canvas());
      fireEvent.click(canvas(), { clientX: x, clientY: y });
    };
    // Where the agent is drawn in the window.
    tap(at.x, at.y + top);
    expect(onAgentsSelect.mock.calls).toEqual([[["a"]]]);
    // And not where it would be if the canvas began at the box's top edge.
    tap(at.x, at.y);
    expect(onAgentsSelect).toHaveBeenCalledTimes(1);
  });

  it("selects nobody after a drag or a pinch that starts or ends on an agent, also where the scene cannot move", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    // The whole scene: nothing can move, and a mouse press that moved this far would still select.
    let at = onAgent(viewFor(null, box));
    finger("pointerDown", 1, at.x, at.y, canvas(), { isPrimary: true });
    finger("pointerMove", 1, at.x + 12, at.y, canvas());
    finger("pointerUp", 1, at.x + 12, at.y, canvas());
    fireEvent.click(canvas(), { clientX: at.x + 12, clientY: at.y });
    expect(onAgentsSelect).not.toHaveBeenCalled();
    const v = zoomIn();
    at = onAgent(drawnFor(v));
    // A drag that starts on the agent.
    finger("pointerDown", 1, at.x, at.y, canvas(), { isPrimary: true });
    finger("pointerMove", 1, at.x + 40, at.y, canvas());
    finger("pointerUp", 1, at.x + 40, at.y, canvas());
    fireEvent.click(canvas(), { clientX: at.x + 40, clientY: at.y });
    tick();
    // One that ends on it, after the scene has moved under the finger.
    at = onAgent(lastView());
    finger("pointerDown", 1, at.x - 50, at.y, canvas(), { isPrimary: true });
    finger("pointerMove", 1, at.x, at.y, canvas());
    finger("pointerUp", 1, at.x, at.y, canvas());
    tick();
    at = onAgent(lastView());
    fireEvent.click(canvas(), { clientX: at.x, clientY: at.y });
    // A pinch with one finger on the agent, and a click for either finger.
    finger("pointerDown", 1, at.x, at.y, canvas(), { isPrimary: true });
    finger("pointerDown", 2, at.x + 100, at.y, canvas());
    finger("pointerUp", 2, at.x + 100, at.y, canvas());
    fireEvent.click(canvas(), { clientX: at.x, clientY: at.y });
    finger("pointerUp", 1, at.x, at.y, canvas());
    fireEvent.click(canvas(), { clientX: at.x, clientY: at.y });
    expect(onAgentsSelect).not.toHaveBeenCalled();
    // The next tap selects again: a touch whose click never came holds nothing back.
    finger("pointerDown", 1, at.x, at.y, canvas(), { isPrimary: true });
    finger("pointerUp", 1, at.x, at.y, canvas());
    fireEvent.click(canvas(), { clientX: at.x, clientY: at.y });
    expect(onAgentsSelect.mock.calls).toEqual([[["a"]]]);
  });

  it("selects nobody while another finger is still on the scene", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    const at = onAgent(viewFor(null, box));
    finger("pointerDown", 1, 100, 100, canvas(), { isPrimary: true });
    fireEvent.click(canvas(), { clientX: at.x, clientY: at.y });
    expect(onAgentsSelect).not.toHaveBeenCalled();
  });
});

describe("a touch the browser takes away", () => {
  it("leaves the scene where it is, selects nobody, and lets the next touch work", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    const v = zoomIn();
    finger("pointerDown", 1, 400, 300, undefined, { isPrimary: true });
    finger("pointerMove", 1, 430, 300);
    finger("pointerCancel", 1, 430, 300);
    finger("pointerMove", 1, 600, 300);
    tick();
    const moved = panBy(v, box, 30, 0);
    expectDrawn(moved);
    // A cancel in the middle of a pinch, for both fingers, as a system swipe sends it.
    finger("pointerDown", 1, 300, 250, undefined, { isPrimary: true });
    finger("pointerDown", 2, 500, 250);
    finger("pointerMove", 2, 600, 250);
    tick();
    const zoomed = panBy(zoomAt(moved, box, 1.5, 400, 250), box, 50, 0);
    expectDrawn(zoomed);
    finger("pointerCancel", 1, 300, 250);
    finger("pointerCancel", 2, 600, 250);
    finger("pointerMove", 2, 900, 250);
    tick();
    expectDrawn(zoomed);
    // A tap that is cancelled before it is over selects nobody.
    const at = onAgent(lastView());
    finger("pointerDown", 1, at.x, at.y, canvas(), { isPrimary: true });
    finger("pointerCancel", 1, at.x, at.y, canvas());
    fireEvent.click(canvas(), { clientX: at.x, clientY: at.y });
    expect(onAgentsSelect).not.toHaveBeenCalled();
    // The next touch is one finger again: it taps, and it drags.
    finger("pointerDown", 1, at.x, at.y, canvas(), { isPrimary: true });
    finger("pointerUp", 1, at.x, at.y, canvas());
    fireEvent.click(canvas(), { clientX: at.x, clientY: at.y });
    expect(onAgentsSelect.mock.calls).toEqual([[["a"]]]);
    finger("pointerDown", 1, 400, 300, undefined, { isPrimary: true });
    finger("pointerMove", 1, 400, 340);
    tick();
    expectDrawn(panBy(zoomed, box, 0, 40));
  });

  it("ends a finger whose pointer the box loses, and takes its last word after a release for nothing", () => {
    mount();
    const v = zoomIn();
    finger("pointerDown", 1, 400, 300, undefined, { isPrimary: true });
    finger("pointerMove", 1, 430, 300);
    finger("lostPointerCapture", 1, 430, 300);
    finger("pointerMove", 1, 600, 300);
    tick();
    const moved = panBy(v, box, 30, 0);
    expectDrawn(moved);
    // After a pinch, the first finger's release is followed by its lost capture: the other finger still drags.
    finger("pointerDown", 1, 300, 250, undefined, { isPrimary: true });
    finger("pointerDown", 2, 500, 250);
    finger("pointerUp", 1, 300, 250);
    finger("lostPointerCapture", 1, 300, 250);
    finger("pointerMove", 2, 520, 250);
    tick();
    expectDrawn(panBy(moved, box, 20, 0));
  });

  it("starts over with a first finger when fingers it never got back still count", () => {
    mount();
    const v = zoomIn();
    // Two fingers go down, and nothing more is heard of them.
    finger("pointerDown", 1, 300, 250, undefined, { isPrimary: true });
    finger("pointerDown", 2, 500, 250);
    // A new first finger drags: it does not pinch against a finger that is gone.
    finger("pointerDown", 7, 400, 300, undefined, { isPrimary: true });
    finger("pointerMove", 7, 400, 340);
    tick();
    expectDrawn(panBy(v, box, 0, 40));
  });

  it("captures each finger on the box and lets it go again", () => {
    const captured: number[] = [];
    const proto = HTMLDivElement.prototype as unknown as Record<string, unknown>;
    proto.setPointerCapture = function (id: number) {
      captured.push(id);
    };
    proto.hasPointerCapture = (id: number) => captured.includes(id);
    proto.releasePointerCapture = function (id: number) {
      captured.splice(captured.indexOf(id), 1);
    };
    try {
      mount();
      finger("pointerDown", 1, 300, 250, canvas(), { isPrimary: true });
      finger("pointerDown", 2, 500, 250, canvas());
      expect(captured).toEqual([1, 2]);
      // A third finger takes no part, and is not captured.
      finger("pointerDown", 3, 600, 250, canvas());
      expect(captured).toEqual([1, 2]);
      finger("pointerUp", 1, 300, 250);
      finger("pointerCancel", 2, 500, 250);
      expect(captured).toEqual([]);
    } finally {
      delete proto.setPointerCapture;
      delete proto.hasPointerCapture;
      delete proto.releasePointerCapture;
    }
  });
});

describe("fingers and the mouse", () => {
  it("keep out of each other's way", () => {
    mount();
    const v = zoomIn();
    // A finger during a mouse drag takes no part.
    fireEvent.pointerDown(canvas(), { pointerId: 9, pointerType: "mouse", button: 0, buttons: 1, clientX: 400, clientY: 300 });
    fireEvent.pointerMove(canvas(), { pointerId: 9, pointerType: "mouse", button: 0, buttons: 1, clientX: 420, clientY: 300 });
    finger("pointerDown", 1, 100, 100, undefined, { isPrimary: true });
    finger("pointerMove", 1, 300, 300);
    finger("pointerUp", 1, 300, 300);
    fireEvent.pointerMove(canvas(), { pointerId: 9, pointerType: "mouse", button: 0, buttons: 1, clientX: 430, clientY: 300 });
    fireEvent.pointerUp(canvas(), { pointerId: 9, pointerType: "mouse", button: 0, buttons: 0, clientX: 430, clientY: 300 });
    tick();
    const moved = panBy(v, box, 30, 0);
    expectDrawn(moved);
    // A mouse button pressed while a finger drags takes no part either.
    finger("pointerDown", 1, 400, 300, undefined, { isPrimary: true });
    finger("pointerMove", 1, 400, 320);
    fireEvent.pointerDown(canvas(), { pointerId: 9, pointerType: "mouse", button: 0, buttons: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(canvas(), { pointerId: 9, pointerType: "mouse", button: 0, buttons: 1, clientX: 300, clientY: 100 });
    tick();
    expectDrawn(panBy(moved, box, 0, 20));
  });
});

describe("a press that is not the scene's", () => {
  const mouse = (type: "pointerDown" | "pointerUp", on: Element, x: number, y: number) =>
    fireEvent[type](on, { pointerId: 9, pointerType: "mouse", button: 0, buttons: type === "pointerDown" ? 1 : 0, clientX: x, clientY: y });

  it("selects nobody behind a zoom button when a mouse press on the scene is released over the button", () => {
    const onAgentsSelect = vi.fn();
    const view = mount({ onAgentsSelect });
    zoomIn();
    // Agent `a` is moved behind the column of buttons, at the bottom left.
    const from = onAgent(lastView());
    finger("pointerDown", 1, 450, 250, undefined, { isPrimary: true });
    finger("pointerMove", 1, 450 + 24 - from.x, 250 + 440 - from.y);
    tick();
    finger("pointerUp", 1, 450 + 24 - from.x, 250 + 440 - from.y);
    const at = onAgent(lastView());
    expect(at.x).toBeCloseTo(24, 0);
    expect(at.y).toBeCloseTo(440, 0);
    // The browser sends the click of such a press to the box, with the place of the release.
    mouse("pointerDown", canvas(), 450, 100);
    mouse("pointerUp", button("Zoom out"), at.x, at.y);
    fireEvent.click(sceneBox(), { clientX: at.x, clientY: at.y });
    expect(onAgentsSelect).not.toHaveBeenCalled();
    // Without the buttons the same click selects the agent there.
    view.update({ onAgentsSelect, zoomLabels: null });
    mouse("pointerDown", canvas(), 450, 100);
    mouse("pointerUp", canvas(), at.x, at.y);
    fireEvent.click(sceneBox(), { clientX: at.x, clientY: at.y });
    expect(onAgentsSelect.mock.calls).toEqual([[["a"]]]);
  });

  it("selects nobody when a mouse press on a button is released over an agent, and the next click selects again", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    const at = onAgent(viewFor(null, box));
    // The browser sends the click of such a press to the nearest element that holds both places: the scene box.
    mouse("pointerDown", button("Zoom in"), 30, 400);
    mouse("pointerUp", canvas(), at.x, at.y);
    fireEvent.click(sceneBox(), { clientX: at.x, clientY: at.y });
    expect(onAgentsSelect).not.toHaveBeenCalled();
    // A press and release on the agent itself.
    mouse("pointerDown", canvas(), at.x, at.y);
    mouse("pointerUp", canvas(), at.x, at.y);
    fireEvent.click(sceneBox(), { clientX: at.x, clientY: at.y });
    expect(onAgentsSelect.mock.calls).toEqual([[["a"]]]);
  });

  it("selects the agent that a mouse press on the empty space above the room is released over, where the scene cannot move", () => {
    // A window of phone size: the room is much lower than the box, with empty space above and below it.
    size = PHONE;
    const tall = boxOf(0, 0, PHONE);
    const onAgentsSelect = vi.fn();
    const view = mount({ onAgentsSelect });
    const whole = viewFor(null, tall);
    const top = viewTop(whole, tall);
    expect(top).toBeGreaterThan(100);
    expect(limits(null, tall)).toMatchObject({ whole: true, canPanX: false, canPanY: false });
    vi.spyOn(canvas(), "getBoundingClientRect").mockReturnValue({ left: 0, top, x: 0, y: top, width: whole.width, height: whole.height, right: whole.width, bottom: top + whole.height, toJSON: () => ({}) });
    const at = onAgent(whole);
    // A press on the box itself, above the canvas, that moves far more than the 4 px of a drag before it is released.
    // The browser sends its click to the box, the nearest element that holds both places.
    const press = (x: number, y: number, on: Element) => {
      mouse("pointerDown", sceneBox(), 178, 40);
      for (const part of [0.5, 1]) {
        fireEvent.pointerMove(sceneBox(), { pointerId: 9, pointerType: "mouse", button: -1, buttons: 1, clientX: 178 + (x - 178) * part, clientY: 40 + (y - 40) * part });
      }
      mouse("pointerUp", on, x, y);
      fireEvent.click(sceneBox(), { clientX: x, clientY: y });
    };
    // Nothing can move, so no drag starts and the place of the release decides, as for a press on the room.
    press(at.x, at.y + top, canvas());
    expect(onAgentsSelect.mock.calls).toEqual([[["a"]]]);
    expect(lastView().camera).toEqual(whole.camera);
    // Released on the empty space, it selects nobody.
    press(188, 70, sceneBox());
    expect(onAgentsSelect).toHaveBeenCalledTimes(1);
    // A panel along the bottom gives the whole scene room to move: the same press is a drag now, and selects nobody.
    view.update({ onAgentsSelect, covered: { right: 0, bottom: 330 } });
    expect(limits(null, boxOf(0, 330, PHONE))).toMatchObject({ whole: true, canPanY: true });
    press(at.x, at.y + top, canvas());
    expect(onAgentsSelect).toHaveBeenCalledTimes(1);
  });

  it("leaves a finger's tap on the scene alone while the mouse is pressed on a button", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    const at = onAgent(viewFor(null, box));
    mouse("pointerDown", button("Zoom in"), 30, 400);
    finger("pointerDown", 1, at.x, at.y, canvas(), { isPrimary: true });
    finger("pointerUp", 1, at.x, at.y, canvas());
    fireEvent.click(canvas(), { clientX: at.x, clientY: at.y });
    expect(onAgentsSelect.mock.calls).toEqual([[["a"]]]);
  });

  it("lets a mouse click on the scene select while a finger lifts from a button", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    const at = onAgent(viewFor(null, box));
    // A touch that was no tap, so the scene knows of no tap when the next finger comes up.
    finger("pointerDown", 1, 400, 300, undefined, { isPrimary: true });
    finger("pointerMove", 1, 440, 300);
    finger("pointerUp", 1, 440, 300);
    // A finger on a button, which the scene does not count, goes down and lifts between the press and the release
    // of the mouse.
    mouse("pointerDown", canvas(), at.x, at.y);
    finger("pointerDown", 1, 30, 400, button("Zoom in"), { isPrimary: true });
    finger("pointerUp", 1, 30, 400, button("Zoom in"));
    mouse("pointerUp", canvas(), at.x, at.y);
    fireEvent.click(sceneBox(), { clientX: at.x, clientY: at.y });
    expect(onAgentsSelect.mock.calls).toEqual([[["a"]]]);
  });
});

describe("fingers that change nothing", () => {
  const sizeOf = () => [canvas().width, canvas().height];

  it("two that rest and tremble on the whole scene leave it whole, and nothing is drawn for them", () => {
    mount();
    finger("pointerDown", 1, 400, 250, undefined, { isPrimary: true });
    finger("pointerDown", 2, 500, 250);
    tick();
    tick();
    const frames = drawn.items.length;
    const size = sizeOf();
    for (let i = 0; i < 6; i++) {
      finger("pointerMove", 2, 500 + (i % 2 === 0 ? 0.6 : -0.6), 250);
      tick();
    }
    expect(drawn.items.length).toBe(frames);
    expect(sizeOf()).toEqual(size);
    expect(button("Show whole scene").getAttribute("aria-disabled")).toBe("true");
    // The pinch itself is not held up: apart for good, the scene follows the whole change, from 100 px to 150 px,
    // at the point that was between the fingers, and moves as far as that point did.
    finger("pointerMove", 2, 550, 250);
    tick();
    expectDrawn(panBy(zoomAt(null, box, 1.5, 450, 250), box, 25, 0));
  });

  it("two that rest and tremble leave the whole scene whole where a panel gives it room to move", () => {
    // The point between the fingers trembles towards the panel and back: along the bottom of a phone, and on the
    // right of a wide box.
    for (const [box, covered, dx, dy] of [[PHONE, { right: 0, bottom: 335 }, 0, 0.6], [BOX, { right: 320, bottom: 0 }, 0.5, 0]] as const) {
      size = box;
      const view = mount({ covered });
      const at = boxOf(covered.right, covered.bottom, box);
      expect(limits(null, at).canPanX || limits(null, at).canPanY).toBe(true);
      finger("pointerDown", 1, 100, 200, undefined, { isPrimary: true });
      finger("pointerDown", 2, 220, 200);
      tick();
      tick();
      const frames = drawn.items.length;
      const canvasSize = sizeOf();
      for (let i = 0; i < 8; i++) {
        const sign = i % 2 === 0 ? 1 : -1;
        finger("pointerMove", 1, 100 + sign * dx, 200 + sign * dy);
        finger("pointerMove", 2, 220 + sign * dx, 200 + sign * dy);
        tick();
        expect(button("Show whole scene").getAttribute("aria-disabled")).toBe("true");
      }
      expect(drawn.items.length).toBe(frames);
      expect(sizeOf()).toEqual(canvasSize);
      // Moved for good, the whole scene follows.
      finger("pointerMove", 1, 100 - 8 * Math.sign(dx), 200 - 8 * Math.sign(dy));
      finger("pointerMove", 2, 220 - 8 * Math.sign(dx), 200 - 8 * Math.sign(dy));
      tick();
      expect(button("Show whole scene").getAttribute("aria-disabled")).toBe("false");
      view.unmount();
    }
  });

  it("two that tremble at the zoom limit leave the scene at the limit", () => {
    mount();
    pinch({ x: 450, y: 250 }, 20, 2000, { steps: 30, lift: false });
    tick(200);
    expect(scaleOf(lastView())).toBe(1);
    expect(button("Zoom in").getAttribute("aria-disabled")).toBe("true");
    for (let i = 0; i < 6; i++) {
      finger("pointerMove", 1, -550 + (i % 2 === 0 ? 0.6 : -0.6), 250);
      finger("pointerMove", 2, 1450 + (i % 2 === 0 ? -0.6 : 0.6), 250);
      tick();
      expect(button("Zoom in").getAttribute("aria-disabled")).toBe("true");
      expect(scaleOf(lastView())).toBe(1);
    }
  });

  it("one that moves on a whole scene with no room to move has nothing drawn for it", () => {
    mount();
    expect(limits(null, box)).toMatchObject({ canPanX: false, canPanY: false });
    finger("pointerDown", 1, 400, 250, undefined, { isPrimary: true });
    tick();
    tick();
    const frames = drawn.items.length;
    for (let i = 1; i <= 6; i++) {
      finger("pointerMove", 1, 400 + 15 * i, 250 + 10 * i);
      tick();
    }
    expect(drawn.items.length).toBe(frames);
    expectDrawn(null);
  });
});

describe("who handles the touch", () => {
  const touchAction = () => [sceneBox().style.touchAction, canvas().style.touchAction];

  it("leaves a one-finger scroll to the browser only at normal size with the whole scene showing", () => {
    const view = mount({ fill: false });
    expect(touchAction()).toEqual(["pan-y", "pan-y"]);
    // Zoomed in: every touch is the scene's.
    wheel(-100);
    tick();
    expect(touchAction()).toEqual(["none", "none"]);
    // On the slide back the scene is still drawn zoomed, and a finger would stop it there: not the browser's yet.
    fireEvent.click(button("Show whole scene"));
    expect(touchAction()).toEqual(["none", "none"]);
    tick(100);
    expect(touchAction()).toEqual(["none", "none"]);
    tick(300);
    expect(touchAction()).toEqual(["pan-y", "pan-y"]);
    // Full size, and a phone, which is always full size.
    view.update({ fill: true });
    expect(touchAction()).toEqual(["none", "none"]);
  });

  it("takes every touch while a panel leaves the whole scene room to move", () => {
    const view = mount({ fill: true });
    expect(touchAction()).toEqual(["none", "none"]);
    view.update({ fill: true, covered: { right: 0, bottom: 220 } });
    expect(touchAction()).toEqual(["none", "none"]);
    // Also where the box is not full size: what can move is never scrolled by the browser.
    view.update({ fill: false, covered: { right: 320, bottom: 0 } });
    tick();
    expect(limits(null, boxOf(320))).toMatchObject({ whole: true, canPanX: true });
    expect(touchAction()).toEqual(["none", "none"]);
    // The same for room to move up and down only.
    view.update({ fill: false, covered: { right: 0, bottom: 220 } });
    tick();
    expect(limits(null, boxOf(0, 220))).toMatchObject({ whole: true, canPanX: false, canPanY: true });
    expect(touchAction()).toEqual(["none", "none"]);
  });
});

describe("the buttons under a finger", () => {
  it("are 44 px with a 20 px icon when asked for, and 32 px with a 16 px icon otherwise", () => {
    const view = mount();
    const classes = (name: string) => button(name).className.split(/\s+/);
    for (const name of Object.values(zoomLabels)) {
      expect(classes(name)).toContain("size-8");
      expect(classes(name)).not.toContain("size-11");
      expect(button(name).querySelector("svg")!.getAttribute("class")).toContain("size-4");
    }
    view.update({ largeButtons: true });
    for (const name of Object.values(zoomLabels)) {
      // 2.75 rem: 44 px.
      expect(classes(name)).toContain("size-11");
      expect(classes(name)).not.toContain("size-8");
      expect(button(name).querySelector("svg")!.getAttribute("class")).toContain("size-5");
    }
  });

  it("sit 8 px from the bottom edge, and 8 px above a panel along the bottom, whatever its height", () => {
    const view = mount({ largeButtons: true });
    const column = () => screen.getByTestId("pixel-zoom-buttons");
    expect(column().style.bottom).toBe("8px");
    expect(column().className.split(/\s+/)).toEqual(expect.arrayContaining(["left-2", "gap-1.5"]));
    // The scene box sets the cursor of the scene. The gaps between the buttons are not the scene: they keep the arrow.
    expect(column().className.split(/\s+/)).toContain("cursor-default");
    view.update({ largeButtons: true, covered: { right: 0, bottom: 180 } });
    expect(column().style.bottom).toBe("188px");
    view.update({ largeButtons: true, covered: { right: 0, bottom: 231.5 } });
    expect(column().style.bottom).toBe("239.5px");
    // A panel on the right is not under them.
    view.update({ largeButtons: true, covered: { right: 320, bottom: 0 } });
    expect(column().style.bottom).toBe("8px");
  });

  it("are hidden while the panel leaves less than they need, and back when it closes", () => {
    // 152 px: three buttons of 44 px, two gaps of 6 px, and 8 px below.
    expect(zoomButtonsRect(500, 348, true)).toEqual({ x: 8, y: 0, w: 44, h: 144 });
    expect(zoomButtonsRect(500, 349, true)).toBeNull();
    expect(zoomButtonsRect(500, 0, true)).toEqual({ x: 8, y: 348, w: 44, h: 144 });
    expect(zoomButtonsRect(500, 0, false)).toEqual({ x: 8, y: 384, w: 32, h: 108 });
    // Without a panel they are never hidden, however low the box.
    expect(zoomButtonsRect(100, 0, true)).not.toBeNull();
    const view = mount({ largeButtons: true, covered: { right: 0, bottom: 348 } });
    expect(screen.queryByTestId("pixel-zoom-buttons")).not.toBeNull();
    view.update({ largeButtons: true, covered: { right: 0, bottom: 349 } });
    expect(screen.queryByTestId("pixel-zoom-buttons")).toBeNull();
    view.update({ largeButtons: true, covered: { right: 0, bottom: 0 } });
    expect(screen.queryByTestId("pixel-zoom-buttons")).not.toBeNull();
    // A box that is lower with the panel open hides them as well. The scene measures its box again when the view
    // changes size; a real resize reaches it through its ResizeObserver, which this test does not have.
    view.update({ largeButtons: true, covered: { right: 0, bottom: 200 } });
    expect(screen.queryByTestId("pixel-zoom-buttons")).not.toBeNull();
    size = { width: 900, height: 340 };
    view.update({ largeButtons: true, covered: { right: 0, bottom: 200 }, fill: false });
    view.update({ largeButtons: true, covered: { right: 0, bottom: 200 }, fill: true });
    expect(screen.queryByTestId("pixel-zoom-buttons")).toBeNull();
  });

  it("start no gesture and select nobody behind them", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect, largeButtons: true });
    const v = zoomIn();
    // A finger that goes down on a button and moves: the scene stays.
    finger("pointerDown", 1, 30, 470, button("Zoom out"), { isPrimary: true });
    finger("pointerMove", 1, 200, 300, button("Zoom out"));
    finger("pointerUp", 1, 200, 300, button("Zoom out"));
    tick();
    expectDrawn(v);
    // The same for the mouse.
    fireEvent.pointerDown(button("Zoom out"), { pointerId: 9, pointerType: "mouse", button: 0, buttons: 1, clientX: 30, clientY: 470 });
    fireEvent.pointerMove(button("Zoom out"), { pointerId: 9, pointerType: "mouse", button: 0, buttons: 1, clientX: 200, clientY: 300 });
    fireEvent.pointerUp(button("Zoom out"), { pointerId: 9, pointerType: "mouse", button: 0, buttons: 0, clientX: 200, clientY: 300 });
    tick();
    expectDrawn(v);
    // A click on a button at the place of an agent is the button's click only.
    const at = onAgent(lastView());
    reducedMotion = true;
    fireEvent.click(button("Show whole scene"), { clientX: at.x, clientY: at.y });
    expect(onAgentsSelect).not.toHaveBeenCalled();
    // And it does not use up what a drag left for the scene's next click.
    finger("pointerDown", 1, 400, 300, undefined, { isPrimary: true });
    finger("pointerMove", 1, 440, 300);
    finger("pointerUp", 1, 440, 300);
    fireEvent.click(button("Zoom in"));
    const hit = onAgent(viewFor(null, box));
    fireEvent.click(canvas(), { clientX: hit.x, clientY: hit.y });
    expect(onAgentsSelect).not.toHaveBeenCalled();
  });

  it("keep the keyboard's click to themselves, also when it comes with the place of an agent", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    const at = onAgent(viewFor(null, box));
    // Enter or Space on a button: a click with no press before it.
    fireEvent.click(button("Zoom out"), { clientX: at.x, clientY: at.y });
    expect(onAgentsSelect).not.toHaveBeenCalled();
    // And the scene's next click is the scene's.
    fireEvent.click(canvas(), { clientX: at.x, clientY: at.y });
    expect(onAgentsSelect.mock.calls).toEqual([[["a"]]]);
  });

  it("open no tooltip for a tap, and still open it for the keyboard and the mouse", () => {
    // The tooltip places itself with a ResizeObserver, which jsdom does not have.
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    mount({ largeButtons: true });
    const tips = () => screen.queryAllByRole("tooltip");
    const zoom = button("Zoom in");
    // A tap as the browser sends it: the finger down and up, then the focus that the tap moves to the button, then the click.
    fireEvent.pointerDown(zoom, { pointerId: 1, pointerType: "touch" });
    fireEvent.pointerUp(zoom, { pointerId: 1, pointerType: "touch" });
    fireEvent.pointerUp(document, { pointerId: 1, pointerType: "touch" });
    act(() => zoom.focus());
    expect(tips()).toHaveLength(0);
    fireEvent.click(zoom);
    expect(tips()).toHaveLength(0);
    // A second tap on the button that has the focus already.
    fireEvent.pointerDown(zoom, { pointerId: 1, pointerType: "touch" });
    fireEvent.pointerUp(document, { pointerId: 1, pointerType: "touch" });
    fireEvent.click(zoom);
    expect(tips()).toHaveLength(0);
    // The keyboard: the focus leaves and comes back.
    act(() => button("Zoom out").focus());
    act(() => zoom.focus());
    expect(tips().length).toBeGreaterThan(0);
    expect(tips()[0].textContent).toContain("Zoom in");
    act(() => zoom.blur());
    expect(tips()).toHaveLength(0);
    // The mouse.
    fireEvent.pointerMove(button("Zoom out"), { pointerType: "mouse" });
    expect(tips().length).toBeGreaterThan(0);
    expect(tips()[0].textContent).toContain("Zoom out");
  });

  it("open the tooltip for the keyboard after a tap that moved no focus, and after a finger that was taken away", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    mount({ largeButtons: true });
    const tips = () => screen.queryAllByRole("tooltip");
    const touch = { pointerId: 1, pointerType: "touch" };
    // A tap in a browser that moves no focus to a tapped button: the tap ends with its click.
    const zoom = button("Zoom in");
    fireEvent.pointerDown(zoom, touch);
    fireEvent.pointerUp(zoom, touch);
    fireEvent.pointerUp(document, touch);
    fireEvent.click(zoom);
    expect(tips()).toHaveLength(0);
    act(() => zoom.focus());
    expect(tips().length).toBeGreaterThan(0);
    expect(tips()[0].textContent).toContain("Zoom in");
    act(() => zoom.blur());
    // A finger that the browser took away has no click. Some later touch ends elsewhere on the page.
    const out = button("Zoom out");
    fireEvent.pointerDown(out, touch);
    fireEvent.pointerCancel(out, touch);
    fireEvent.pointerUp(document, touch);
    act(() => out.focus());
    expect(tips().length).toBeGreaterThan(0);
    expect(tips()[0].textContent).toContain("Zoom out");
    act(() => out.blur());
    expect(tips()).toHaveLength(0);
    // A finger that slid off the button has no click either. The focus that follows may be the tap's own; once the
    // focus has left, the next one is not.
    const whole = button("Show whole scene");
    fireEvent.pointerDown(whole, touch);
    fireEvent.pointerUp(document, touch);
    act(() => whole.focus());
    expect(tips()).toHaveLength(0);
    act(() => whole.blur());
    act(() => whole.focus());
    expect(tips().length).toBeGreaterThan(0);
    expect(tips()[0].textContent).toContain("Show whole scene");
    act(() => whole.blur());
    // A mouse press that slid off a button is no finger: the keyboard's next focus opens the tooltip.
    fireEvent.pointerDown(zoom, { pointerId: 2, pointerType: "mouse" });
    fireEvent.pointerUp(document, { pointerId: 2, pointerType: "mouse" });
    act(() => zoom.focus());
    expect(tips().length).toBeGreaterThan(0);
    expect(tips()[0].textContent).toContain("Zoom in");
  });
});

describe("an agent that is brought into view", () => {
  /** The agent's name tag as the last frame drew it, in box px. */
  const tagOf = (key: string) => drawn.items[drawn.items.length - 1].tags.get(key)!.rect;

  it("does not end up behind the buttons, which lie over the scene as well", () => {
    reducedMotion = true;
    const view = mount({ largeButtons: true });
    zoomIn(8);
    // Put agent a under the column of buttons: at the bottom left of the box.
    const column = zoomButtonsRect(BOX.height, 0, true)!;
    const tag = tagOf("a");
    finger("pointerDown", 1, 400, 250, undefined, { isPrimary: true });
    finger("pointerMove", 1, 400 + (column.x + 10 - tag.x), 250 + (column.y + 30 - tag.y));
    finger("pointerUp", 1, 0, 0);
    tick();
    const under = tagOf("a");
    expect(rectsTouch(under, column)).toBe(true);
    // In view already, so nothing would move it but the buttons.
    expect(under.x).toBeGreaterThanOrEqual(16);
    view.update({ largeButtons: true, reveal: { key: "a" } });
    tick(1);
    tick(1);
    const shown = tagOf("a");
    // Clear of the column, by the room an agent gets around it, less the half pixel of a whole-pixel camera.
    expect(shown.x).toBeGreaterThanOrEqual(column.x + column.w + 16 - 0.5);
    expect(shown.x).toBeLessThan(column.x + column.w + 60);
  });

  it("does not end up behind the buttons where a panel along the bottom has raised them", () => {
    reducedMotion = true;
    const bottom = 250;
    const view = mount({ largeButtons: true, covered: { right: 0, bottom } });
    zoomIn(8);
    const column = zoomButtonsRect(BOX.height, bottom, true)!;
    // Nowhere near where the column is without a panel.
    expect(column.y + column.h).toBeLessThan(zoomButtonsRect(BOX.height, 0, true)!.y - 60);
    const tag = tagOf("a");
    finger("pointerDown", 1, 400, 150, undefined, { isPrimary: true });
    finger("pointerMove", 1, 400 + (column.x + 10 - tag.x), 150 + (column.y + 4 - tag.y));
    finger("pointerUp", 1, 0, 0);
    tick();
    expect(rectsTouch(tagOf("a"), column)).toBe(true);
    view.update({ largeButtons: true, covered: { right: 0, bottom }, reveal: { key: "a" } });
    tick(1);
    tick(1);
    expect(tagOf("a").x).toBeGreaterThanOrEqual(column.x + column.w + 16 - 0.5);
  });

  it("is looked at once: what moves the scene right after it is not taken back", () => {
    reducedMotion = true;
    const view = mount({ zoomLabels: null });
    zoomIn(8);
    // Agent a out of view on the left, and brought back.
    const tag = tagOf("a");
    finger("pointerDown", 1, 400, 250, undefined, { isPrimary: true });
    finger("pointerMove", 1, 400 - (tag.x + tag.w + 40), 250);
    finger("pointerUp", 1, 0, 0);
    tick();
    expect(tagOf("a").x + tagOf("a").w).toBeLessThan(0);
    view.update({ zoomLabels: null, reveal: { key: "a" } });
    tick(1);
    const shown = tagOf("a");
    expect(shown.x).toBeGreaterThanOrEqual(16 - 0.5);
    // The arrow key shows what lies to the right: the agent leaves on the left again, and stays out.
    for (let i = 0; i < 3; i++) fireEvent.keyDown(sceneBox(), { key: "ArrowRight" });
    tick(1);
    expect(tagOf("a").x).toBeCloseTo(shown.x - 240, 0);
    tick(1);
    expect(tagOf("a").x).toBeCloseTo(shown.x - 240, 0);
  });

  it("stays where it is when the buttons are hidden, or not there", () => {
    reducedMotion = true;
    const view = mount({ zoomLabels: null });
    zoomIn(8);
    const column = zoomButtonsRect(BOX.height, 0, true)!;
    const tag = tagOf("a");
    finger("pointerDown", 1, 400, 250, undefined, { isPrimary: true });
    finger("pointerMove", 1, 400 + (column.x + 10 - tag.x), 250 + (column.y + 30 - tag.y));
    finger("pointerUp", 1, 0, 0);
    tick();
    const under = tagOf("a");
    view.update({ zoomLabels: null, reveal: { key: "a" } });
    tick(1);
    tick(1);
    // Not sideways: only the buttons would ask for that.
    expect(tagOf("a").x).toBeCloseTo(under.x, 6);
  });

  it("is shown above a panel along the bottom, with the whole scene showing, and the zoom stays", () => {
    reducedMotion = true;
    const view = mount({ largeButtons: true });
    const whole = viewFor(null, box);
    const top = viewTop(whole, box);
    // The agent that is drawn lowest, and a panel that covers it.
    const [lowest] = [...drawn.items[drawn.items.length - 1].tags.entries()].sort((p, q) => q[1].rect.y - p[1].rect.y);
    const bottom = Math.ceil(BOX.height - (top + lowest[1].rect.y)) + 60;
    view.update({ largeButtons: true, covered: { right: 0, bottom }, reveal: { key: lowest[0] } });
    tick(1);
    tick(1);
    const at = boxOf(0, bottom);
    const shown = lastView();
    expect(scaleOf(shown)).toBeCloseTo(scaleOf(whole), 9);
    // The scene moved up: a canvas over the whole box now, with the agent above the panel.
    const feet = settledAt(layout, "workstation", lowest[0] === "a" ? 0 : 1);
    const drawnFeet = gridToScreen(feet.gx, feet.gy, 0, shown.camera);
    expect(drawnFeet.sy + viewTop(shown, at)).toBeLessThanOrEqual(BOX.height - bottom - 16 + 0.5);
    // The panel closes: the normal limits again, which is the whole scene in its place.
    view.update({ largeButtons: true, covered: { right: 0, bottom: 0 } });
    tick();
    expect(lastView()).toEqual(whole);
  });

  it("stays as small as it gets when the device is turned, also when a panel had moved the whole scene", () => {
    reducedMotion = true;
    // A phone held sideways: a wide and low box.
    const level = { width: 810, height: 312 };
    size = level;
    // The scene measures its box again when the browser says it has changed.
    const observers: ResizeObserverCallback[] = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const view = mount({ largeButtons: true });
    const whole = viewFor(null, boxOf(0, 0, level));
    expect(lastView()).toEqual(whole);
    // A panel on the right that covers the agent drawn furthest right: the whole scene moves left, at the scale it has.
    const [last] = [...drawn.items[drawn.items.length - 1].tags.entries()].sort((p, q) => q[1].rect.x - p[1].rect.x);
    const right = Math.ceil(level.width - last[1].rect.x) + 60;
    view.update({ largeButtons: true, covered: { right, bottom: 0 }, reveal: { key: last[0] } });
    tick(1);
    tick(1);
    expect(scaleOf(lastView())).toBeCloseTo(scaleOf(whole), 9);
    expect(lastView().camera.originX).toBeLessThan(whole.camera.originX - 1);
    const turn = (to: { width: number; height: number }, covered: { right: number; bottom: number }) => {
      size = to;
      // The scene measures its new box at its next frame, and the panel is measured after that.
      act(() => observers.forEach((changed) => changed([], {} as ResizeObserver)));
      tick(1);
      view.update({ largeButtons: true, covered, reveal: { key: last[0] } });
      tick(1);
      tick(1);
    };
    // Turned upright: the whole scene is smaller there. Kept at the scale of the wide box it would be zoomed in.
    const upright = scaleOf(viewFor(null, boxOf(0, 0, PHONE)));
    expect(scaleOf(whole)).toBeGreaterThan(upright * 1.2);
    turn(PHONE, { right: 0, bottom: 166 });
    expect(scaleOf(lastView())).toBeCloseTo(upright, 9);
    expect(button("Zoom out").getAttribute("aria-disabled")).toBe("true");
    // And back, where the panel covers the agent again.
    turn(level, { right, bottom: 0 });
    expect(scaleOf(lastView())).toBeCloseTo(scaleOf(whole), 9);
    expect(lastView().camera.originX).toBeLessThan(whole.camera.originX - 1);
    // The panel closes: the whole scene in its place.
    view.update({ largeButtons: true, covered: { right: 0, bottom: 0 } });
    tick();
    expect(lastView()).toEqual(whole);
  });

  it("looks once more after a turn, when the name tag sits elsewhere at the new scale", () => {
    reducedMotion = true;
    size = PHONE;
    const observers: ResizeObserverCallback[] = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const level = { width: 810, height: 312 };
    const upright = scaleOf(viewFor(null, boxOf(0, 0, PHONE)));
    // Name tags make room for each other, so where one sits depends on the scale: here the tag of the agent on the
    // left is 30 px further right once the scene is larger than on the upright phone.
    let key = "";
    drawn.place = (view, tags) => {
      const tag = tags.get(key);
      if (tag && scaleOf(view) > upright * 1.2) tag.rect = { ...tag.rect, x: tag.rect.x + 30 };
    };
    const view = mount({ largeButtons: true });
    [key] = [...drawn.items[drawn.items.length - 1].tags.entries()].sort((p, q) => p[1].rect.x - q[1].rect.x)[0];
    // Selected with a panel along the bottom that covers nothing of it: the scene stays the whole scene.
    view.update({ largeButtons: true, covered: { right: 0, bottom: 100 }, reveal: { key } });
    tick(1);
    tick(1);
    expectDrawn(null, boxOf(0, 100, PHONE));
    // Turned: the panel is on the right now and covers the agent. The frame that measures the new box also brings
    // the agent into view, and has only the tag of the upright scene to go by.
    size = level;
    const right = 500;
    act(() => observers.forEach((changed) => changed([], {} as ResizeObserver)));
    view.update({ largeButtons: true, covered: { right, bottom: 0 }, reveal: { key } });
    tick(1);
    const tagAt = () => drawn.items[drawn.items.length - 1].tags.get(key)!.rect;
    // That frame leaves the tag as it is drawn at this scale closer to the panel than an agent in view is given.
    expect(tagAt().x + tagAt().w).toBeGreaterThan(level.width - right - 16 + 1);
    // The next one has seen it, and moves the scene the rest of the way.
    tick(1);
    tick(1);
    // Within the half pixel that tags and the camera are rounded by.
    expect(Math.abs(tagAt().x + tagAt().w - (level.width - right - 16))).toBeLessThan(1);
  });
});
