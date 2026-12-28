// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlacedAgent } from "@/lib/pixel-scene-layout";
import type { PlacedTag } from "@/lib/iso/render";
import type { SceneView } from "@/lib/iso/scene";

// Zoom and position of the scene. jsdom has no layout, so the scene box is stubbed to 900 x 500 CSS px with its top
// left at the page's origin: a client position is a box position. What a frame drew is read from the renderer's
// entry points, which are wrapped to record the view they were given, and from the copies of one canvas onto another.

const drawn = vi.hoisted(() => ({
  floors: [] as Array<{ view: SceneView; cull?: boolean; spriteDpr?: number }>,
  items: [] as Array<{ view: SceneView; cull?: boolean; spriteDpr?: number; reused: boolean; tags: Map<string, PlacedTag>; over?: readonly unknown[]; drawn?: boolean }>,
  // Pictures the scene keeps: of the room (no agents in `order`), or of the scene around an agent.
  pictures: [] as Array<{ view: SceneView; cull?: boolean; spriteDpr?: number; agents: number; to?: number; from?: number }>,
  // Copies of a kept picture: its size, and where it went on the scene's canvas or on another picture.
  copies: [] as Array<{ w: number; h: number; at: number[] }>,
  // The area of every agent, as the last frame that used pictures worked them out.
  areas: [] as Array<{ id: string; rect: { x: number; y: number; w: number; h: number }; inView: boolean }>,
  // The canvases the scene drew a picture into, by their contexts.
  kept: new Set<unknown>(),
  canvasOf: new WeakMap<object, unknown>(),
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
      drawn.items.push({ view: input.view, cull: input.cull, spriteDpr: input.spriteDpr, reused: input.tags !== undefined, tags, over: input.over, drawn: input.drawn });
      return tags;
    },
    agentAreas: (...args: Parameters<typeof actual.agentAreas>) => (drawn.areas = actual.agentAreas(...args)),
    drawPicture: (input: Parameters<typeof actual.drawPicture>[0]) => {
      drawn.kept.add(drawn.canvasOf.get(input.ctx));
      drawn.pictures.push({ view: input.view, cull: input.cull, spriteDpr: input.spriteDpr, agents: input.order.filter((item) => item.kind === "agent").length, to: input.to, from: input.from });
      return actual.drawPicture(input);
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
import { rectsTouch } from "@/lib/iso/render";
import { onDevicePixels, pieceCount, pieceSide, piecesInView, piecesKept, piecesPerFrame, wholeRect } from "@/lib/iso/room-picture";
import { limits, panBy, reveal, viewFor, viewTop, zoomAt, type ViewBox, type Viewport } from "@/lib/iso/viewport";

const labels = { desks: "Desks", waiting: "Waiting", library: "Library", whiteboards: "Whiteboards", arcade: "Arcade" };
const zoomLabels = { zoomIn: "Zoom in", zoomOut: "Zoom out", wholeScene: "Show whole scene" };
const BOX = { width: 900, height: 500 };
const layout = buildLayout(2);
const boxOf = (right = 0): ViewBox => ({ bounds: layout.bounds, floors: layout.floors, ...BOX, covered: { right, bottom: 0 } });
const box = boxOf();
const MIDDLE = { sx: BOX.width / 2, sy: BOX.height / 2 };

// A context for each canvas that does nothing but note the copies of kept pictures.
function contextFor(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const made = new Proxy({} as Record<string, unknown>, {
    get(target, name: string) {
      if (!(name in target)) {
        target[name] = (...args: unknown[]) => {
          if (name === "drawImage" && drawn.kept.has(args[0])) {
            const from = args[0] as HTMLCanvasElement;
            drawn.copies.push({ w: from.width, h: from.height, at: args.slice(1) as number[] });
          }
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
  drawn.canvasOf.set(made, canvas);
  return made as unknown as CanvasRenderingContext2D;
}
const contexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
function getContext(this: HTMLCanvasElement) {
  let made = contexts.get(this);
  if (!made) contexts.set(this, (made = contextFor(this)));
  return made;
}

let frame: FrameRequestCallback;
let time: number;
let reducedMotion: boolean;

beforeEach(() => {
  drawn.floors.length = 0;
  drawn.items.length = 0;
  drawn.pictures.length = 0;
  drawn.copies.length = 0;
  drawn.areas = [];
  copiesBefore = 0;
  assetState.loads.length = 0;
  time = 0;
  reducedMotion = false;
  resetSceneAssetsForTests();
  vi.spyOn(performance, "now").mockImplementation(() => time);
  drawn.kept.clear();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(getContext as unknown as typeof HTMLCanvasElement.prototype.getContext);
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
  const copies = drawn.copies.length;
  const frames = drawn.items.length;
  act(() => frame(time));
  if (drawn.items.length > frames) copiesBefore = copies;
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

/** The view a state is drawn with: zoomed or moved, the camera sits on a whole device pixel. */
const drawnFor = (v: Viewport, at: ViewBox = box): SceneView => (v === null ? viewFor(v, at) : onDevicePixels(viewFor(v, at), window.devicePixelRatio));

/** The camera the scene last drew with, against the one a state gives. */
function expectDrawn(v: Viewport, at: ViewBox = box) {
  const want = drawnFor(v, at);
  const got = lastView();
  expect(got.camera.pxPerM).toBeCloseTo(want.camera.pxPerM, 6);
  expect(got.camera.originX).toBeCloseTo(want.camera.originX, 6);
  expect(got.camera.originY).toBeCloseTo(want.camera.originY, 6);
  expect([got.width, got.height]).toEqual([want.width, want.height]);
}

const wheel = (deltaY: number, at = MIDDLE, init: WheelEventInit = {}) => fireEvent.wheel(sceneBox(), { deltaY, clientX: at.sx, clientY: at.sy, ...init });
// As a mouse sends them: while a button is down, `buttons` holds it (1 for the left button, 2 for the right).
const pointer = (type: "pointerDown" | "pointerMove" | "pointerUp" | "pointerCancel", x: number, y: number, init: PointerEventInit = {}) =>
  fireEvent[type](canvas(), { pointerId: 1, pointerType: "mouse", button: 0, buttons: type === "pointerUp" || type === "pointerCancel" ? 0 : init.button === 2 ? 2 : 1, clientX: x, clientY: y, ...init });
const key = (name: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(sceneBox(), { key: name, ...init });

/** Lets the zoom rest until the room is drawn sharp at the new scale: 150 ms, and the frames that draw its pieces. */
function rest() {
  tick(200);
  for (let i = 0; i < 20 && drawn.items[drawn.items.length - 1].over; i++) tick();
  expect(drawn.items[drawn.items.length - 1].drawn).toBe(true);
}

let copiesBefore = 0;
/** The copies of kept canvases that the last frame made. */
const lastCopies = () => drawn.copies.slice(copiesBefore);
const isPiece = (copy: { w: number; h: number }) => copy.w === pieceSide(window.devicePixelRatio) && copy.h === copy.w;

/** The pieces of the room picture that show in a view of the 900 x 500 box at DPR 1. */
function pieceKeys(view: SceneView): string[] {
  const range = piecesInView(view, viewFor(null, box), 1);
  const keys: string[] = [];
  for (let iy = range.y0; iy <= range.y1; iy++) for (let ix = range.x0; ix <= range.x1; ix++) keys.push(`${ix},${iy}`);
  return keys;
}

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
    expect(drawn.floors[0].cull).toBeFalsy();
    expect(drawn.floors[0].view).toEqual(view);
    // No picture of the room is made for it, and nothing is left to a picture.
    expect(drawn.pictures).toHaveLength(0);
    expect([drawn.items[0].over, drawn.items[0].drawn]).toEqual([undefined, undefined]);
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
  it("redraws the room, the agents and the name tags with the one new camera", () => {
    mount();
    const v = zoomIn();
    rest();
    const before = drawn.items[drawn.items.length - 1];
    const tagBefore = before.tags.get("a")!.rect;
    const piecesBefore = lastCopies().filter(isPiece);
    const keysBefore = pieceKeys(before.view);
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", 370, 320);
    tick();
    const moved = panBy(v, box, -30, 20);
    expectDrawn(moved);
    const frameNow = drawn.items[drawn.items.length - 1];
    // Placed again for the new camera, not reused: the tag moved with its agent.
    expect(frameNow.reused).toBe(false);
    const tag = frameNow.tags.get("a")!.rect;
    expect(tag.x - tagBefore.x).toBeCloseTo(-30, 6);
    expect(tag.y - tagBefore.y).toBeCloseTo(20, 6);
    // Zoomed, what lies outside the canvas is left out.
    expect(frameNow.cull).toBe(true);
    // The room moved with them: the same pieces, 30 px to the left and 20 px down, on whole pixels.
    const pieces = lastCopies().filter(isPiece);
    expect(pieces.length).toBeGreaterThan(0);
    for (const piece of pieces) expect(piece.at.every(Number.isInteger)).toBe(true);
    const was = new Set(piecesBefore.map((piece) => piece.at.join(",")));
    const stayed = pieceKeys(frameNow.view).filter((piece) => keysBefore.includes(piece));
    expect(stayed.length).toBeGreaterThan(0);
    expect(pieces.filter((piece) => was.has([piece.at[0] + 30, piece.at[1] - 20].join(","))).length).toBe(stayed.length);
  });

  it("reuses the name tags while nothing moves", () => {
    const view = mount();
    zoomIn();
    rest();
    view.update({ selectedKeys: ["a"] });
    tick();
    view.update({ selectedKeys: [] });
    tick();
    expect(drawn.items[drawn.items.length - 1].reused).toBe(true);
    // No floor is drawn straight onto a zoomed scene: it is in the pictures of the room.
    expect(drawn.floors.filter((floor) => floor.cull)).toHaveLength(0);
  });
});

describe("the room picture", () => {
  const roomPictures = () => drawn.pictures.filter((picture) => picture.agents === 0);
  const piecePictures = () => roomPictures().filter((picture) => picture.cull);
  const areaPictures = () => drawn.pictures.filter((picture) => picture.agents > 0);
  // The canvases of kept pictures that still hold pixels: one that is let go is set to no size.
  const held = () => [...drawn.kept].filter((canvas) => (canvas as HTMLCanvasElement).width > 0);

  it("stretches a picture of the whole scene under the agents while the zoom moves, so no part of the view is empty", () => {
    mount();
    const fit = viewFor(null, box);
    wheel(-100);
    wheel(-100);
    tick();
    // The room at its fitted scale, with nothing left out and no agents in it.
    expect(drawn.pictures).toEqual([{ view: fit, cull: false, spriteDpr: drawn.items[0].spriteDpr, agents: 0, to: undefined, from: undefined }]);
    const view = lastView();
    const at = wholeRect(view, fit);
    expect(lastCopies()).toEqual([{ w: fit.width, h: fit.height, at: [at.x, at.y, at.w, at.h] }]);
    expect(at.x + at.w).toBeGreaterThanOrEqual(BOX.width);
    // The agents are drawn over it, each inside its own rectangle.
    const frame = drawn.items[drawn.items.length - 1];
    expect(frame.over).toHaveLength(2);
    expect(frame.drawn).toBeUndefined();
    // The picture is kept: the next frames of the zoom stretch it again.
    wheel(-100);
    tick();
    wheel(100);
    wheel(100);
    tick();
    expect(drawn.pictures).toHaveLength(1);
    expect(lastCopies()).toHaveLength(1);
  });

  it("draws the room sharp once the zoom has rested for 150 ms, a few pieces per frame, and then only copies them", () => {
    BOX.width = 1800;
    BOX.height = 1000;
    try {
      const large: ViewBox = { ...box, ...BOX };
      const view = mount();
      for (let i = 0; i < 8; i++) wheel(-100, { sx: 900, sy: 500 });
      tick();
      const shown = lastView();
      const count = pieceCount(piecesInView(shown, viewFor(null, large), 1));
      expect(count).toBeGreaterThan(piecesPerFrame(1));
      tick(100);
      expect(piecePictures()).toHaveLength(0);
      // Rested: the first pieces are drawn, and the stretched picture stays up until all of them are there.
      tick(60);
      expect(piecePictures()).toHaveLength(piecesPerFrame(1));
      expect(drawn.items[drawn.items.length - 1].over).toBeDefined();
      expect(lastCopies().filter(isPiece)).toHaveLength(0);
      let frames = 1;
      while (drawn.items[drawn.items.length - 1].over) {
        tick();
        frames++;
        expect(frames).toBeLessThan(20);
      }
      expect(frames).toBe(Math.ceil(count / piecesPerFrame(1)));
      expect(piecePictures()).toHaveLength(count);
      for (const piece of piecePictures()) {
        expect(piece.view.camera.pxPerM).toBe(shown.camera.pxPerM);
        expect([piece.view.width, piece.view.height]).toEqual([256, 256]);
      }
      // That frame is all copies: every piece once, in its place on whole pixels, and the agents' areas over them.
      const last = drawn.items[drawn.items.length - 1];
      expect([last.drawn, last.over]).toEqual([true, undefined]);
      const copied = lastCopies().filter(isPiece);
      expect(copied).toHaveLength(count);
      expect(new Set(copied.map((piece) => piece.at.join(","))).size).toBe(count);
      for (const piece of copied) expect(piece.at.length === 2 && piece.at.every(Number.isInteger)).toBe(true);
      expect(Math.min(...copied.map((piece) => piece.at[0]))).toBeLessThanOrEqual(0);
      expect(Math.max(...copied.map((piece) => piece.at[0])) + 256).toBeGreaterThanOrEqual(BOX.width);
      expect(Math.min(...copied.map((piece) => piece.at[1]))).toBeLessThanOrEqual(0);
      expect(Math.max(...copied.map((piece) => piece.at[1])) + 256).toBeGreaterThanOrEqual(BOX.height);
      // Later frames at the same camera draw no piece again.
      view.update({ selectedKeys: ["a"] });
      tick();
      expect(piecePictures()).toHaveLength(count);
      expect(lastCopies().filter(isPiece)).toHaveLength(count);
    } finally {
      BOX.width = 900;
      BOX.height = 500;
    }
  });

  it("makes fewer pieces in a frame when they are slow to draw: the first, and those begun within 4 ms of the frame's start", () => {
    BOX.width = 1800;
    BOX.height = 1000;
    try {
      const large: ViewBox = { ...box, ...BOX };
      mount();
      for (let i = 0; i < 8; i++) wheel(-100, { sx: 900, sy: 500 });
      tick();
      const count = pieceCount(piecesInView(lastView(), viewFor(null, large), 1));
      // Every look at the clock is 3 ms after the one before: the second piece ends after the 4 ms.
      let clock = 0;
      vi.spyOn(performance, "now").mockImplementation(() => (clock += 3));
      tick(160);
      expect(piecePictures()).toHaveLength(2);
      expect(piecesPerFrame(1)).toBeGreaterThan(2);
      expect(drawn.items[drawn.items.length - 1].over).toBeDefined();
      let frames = 1;
      while (drawn.items[drawn.items.length - 1].over) {
        tick();
        frames++;
        expect(frames).toBeLessThan(60);
      }
      expect(frames).toBe(Math.ceil(count / 2));
      expect(piecePictures()).toHaveLength(count);
      expect(lastCopies().filter(isPiece)).toHaveLength(count);
    } finally {
      BOX.width = 900;
      BOX.height = 500;
    }
  });

  it("keeps the pieces in the making to the same limit while the scene is moved faster than they are drawn", () => {
    BOX.width = 300;
    BOX.height = 200;
    try {
      const small: ViewBox = { ...box, ...BOX };
      mount();
      // To the zoom limit, where the room is many views wide.
      for (let i = 0; i < 40; i++) wheel(-100, { sx: 150, sy: 100 });
      tick();
      // Slow drawing: two pieces a frame, as in the test above.
      let clock = 0;
      vi.spyOn(performance, "now").mockImplementation(() => (clock += 3));
      const heldPieces = () => held().filter((canvas) => (canvas as HTMLCanvasElement).width === pieceSide(1) && (canvas as HTMLCanvasElement).height === pieceSide(1)).length;
      pointer("pointerDown", 150, 100);
      const seen = new Set<string>();
      let most = 0;
      let limit = 0;
      // Two views further on every frame, row after row through the room: no frame ever has all of its view.
      for (let i = 1; i <= 20; i++) {
        const row = Math.floor((i - 1) / 5);
        const col = row % 2 === 0 ? (i - 1) % 5 : 4 - ((i - 1) % 5);
        pointer("pointerMove", 150 + col * 560 - 600, 100 + row * 520 - 700);
        tick(i === 1 ? 200 : 16);
        // Still the stretched picture: this frame did not have all of its view either.
        expect(drawn.items[drawn.items.length - 1].over).toBeDefined();
        const range = piecesInView(lastView(), viewFor(null, small), 1);
        for (let iy = range.y0; iy <= range.y1; iy++) for (let ix = range.x0; ix <= range.x1; ix++) seen.add(`${ix},${iy}`);
        limit = Math.max(limit, piecesKept(range));
        most = Math.max(most, heldPieces());
        expect(heldPieces()).toBeLessThanOrEqual(piecesKept(range));
      }
      // The drag went through more of the room than is ever kept, pieces were drawn all the way, and some were let go.
      expect(seen.size).toBeGreaterThan(2 * limit);
      expect(piecePictures().length).toBeGreaterThan(limit);
      expect(most).toBeGreaterThan(limit / 2);
    } finally {
      BOX.width = 900;
      BOX.height = 500;
    }
  });

  it("draws only the pieces that a drag brings into view, and keeps the agents' areas", () => {
    mount();
    const v = zoomIn(8);
    rest();
    const before = pieceKeys(lastView());
    const pieces = piecePictures().length;
    const areas = areaPictures().length;
    expect(pieces).toBe(before.length);
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", 100, 200);
    tick();
    expectDrawn(panBy(v, box, -300, -100));
    const fresh = pieceKeys(lastView()).filter((piece) => !before.includes(piece));
    expect(fresh.length).toBeGreaterThan(0);
    expect(piecePictures()).toHaveLength(pieces + fresh.length);
    expect(areaPictures()).toHaveLength(areas);
    expect(drawn.items[drawn.items.length - 1].drawn).toBe(true);
    // Back where it was: the pieces of a moment ago are still there.
    pointer("pointerMove", 400, 300);
    tick();
    expectDrawn(v);
    expect(piecePictures()).toHaveLength(pieces + fresh.length);
  });

  it("keeps the pieces of the view and of one ring around it, and lets go of the oldest when a drag goes far", () => {
    mount();
    zoomIn(8);
    rest();
    // One drag, read at four places: near the left edge of the room, 1300 px and 2600 px to the right, and back.
    pointer("pointerDown", 400, 250);
    const at = (x: number) => {
      pointer("pointerMove", 400 + x, 250);
      tick();
      return pieceKeys(lastView());
    };
    const start = at(1400);
    const middle = at(100);
    const far = at(-1200);
    // Three views with no piece in common.
    expect(new Set([...start, ...middle, ...far]).size).toBe(start.length + middle.length + far.length);
    const made = piecePictures().length;
    // What the view at the far place may keep: its own columns and rows, and one more on every side.
    const range = piecesInView(lastView(), viewFor(null, box), 1);
    const kept = [...start, ...middle, ...far].slice(-piecesKept(range));
    const gone = start.filter((piece) => !kept.includes(piece));
    expect(gone.length).toBeGreaterThan(0);
    expect(gone.length).toBeLessThan(start.length);
    // The pieces that were let go hold no pixels any more.
    expect(drawn.kept.size - held().length).toBeGreaterThanOrEqual(gone.length);
    // Back at the start: the pieces that were let go are drawn again, and no other.
    expect(at(1400)).toEqual(start);
    expect(piecePictures()).toHaveLength(made + gone.length);
    expect(lastCopies().filter(isPiece)).toHaveLength(start.length);
  });

  it("keeps the scene around each agent, and draws it again only when that agent's look changes", () => {
    const view = mount();
    // Not so far in that an agent is outside the view.
    zoomIn(2);
    rest();
    // For each of the two agents: the area up to its first agent, and the area from there on.
    expect(areaPictures().filter((picture) => picture.to !== undefined && picture.from === undefined)).toHaveLength(2);
    expect(areaPictures().filter((picture) => picture.from !== undefined && picture.to === undefined)).toHaveLength(2);
    for (const picture of areaPictures()) expect(picture.cull).toBe(true);
    const behind = () => areaPictures().filter((picture) => picture.to !== undefined).length;
    const lastArea = () => lastCopies().filter((copy) => !isPiece(copy)).pop()!;
    let made = areaPictures().length;
    const pieces = piecePictures().length;
    // Agent a is selected: its area is drawn again from what lies behind it, and copied last.
    view.update({ selectedKeys: ["a"] });
    tick();
    expect(areaPictures()).toHaveLength((made += 1));
    const overA = lastArea();
    // Agent b as well: only b's area.
    view.update({ selectedKeys: ["a", "b"] });
    tick();
    expect(areaPictures()).toHaveLength((made += 1));
    const overB = lastArea();
    expect(overB.at).not.toEqual(overA.at);
    view.update({ selectedKeys: ["b"] });
    tick();
    expect(areaPictures()).toHaveLength((made += 1));
    expect(lastArea().at).toEqual(overA.at);
    // A frame in which nothing changed draws nothing again, and copies both areas.
    view.update({ selectedKeys: ["b"], countText: "2 agents" });
    tick();
    expect(areaPictures()).toHaveLength(made);
    expect(behind()).toBe(2);
    expect(piecePictures()).toHaveLength(pieces);
    // Each area is copied in place of the room: cleared first, then put there whole.
    expect(lastCopies().filter((copy) => !isPiece(copy) && copy.at.length === 2)).toHaveLength(2);
  });

  it("draws an agent's area again for every step of another agent that walks in it, and once more when that agent has left it", () => {
    const seated = [agent("a", 0), agent("b", 1)];
    const idle: PlacedAgent = { key: "c", name: "c", activity: "idle", zone: "arcade", home: 0 };
    const view = mount({ agents: [...seated, idle] });
    zoomIn(2);
    rest();
    type Rect = { x: number; y: number; w: number; h: number };
    const rectOf = (id: string): Rect => drawn.areas.find((area) => area.id === id)!.rect;
    const same = (p: Rect, q: Rect) => p.x === q.x && p.y === q.y && p.w === q.w && p.h === q.h;
    const inView = (id: string) => drawn.areas.find((area) => area.id === id)!.inView;
    // The agents whose areas a frame drew again: a picture of an area is drawn with the camera moved to its corner.
    const redrawnSince = (from: number): string[] => {
      const { camera } = lastView();
      return areaPictures()
        .slice(from)
        .filter((picture) => picture.from !== undefined)
        .map((picture) => {
          const rect = { x: camera.originX - picture.view.camera.originX, y: camera.originY - picture.view.camera.originY, w: picture.view.width, h: picture.view.height };
          return drawn.areas.find((area) => Math.abs(area.rect.x - rect.x) < 1e-6 && Math.abs(area.rect.y - rect.y) < 1e-6 && area.rect.w === rect.w && area.rect.h === rect.h)!.id;
        });
    };
    const seen = { inside: 0, left: 0, apart: 0 };
    const walk = (agents: PlacedAgent[]) => {
      view.update({ agents });
      let still = 0;
      for (let i = 0; i < 2000 && still < 10; i++) {
        const before = { a: rectOf("a"), b: rectOf("b"), c: rectOf("c") };
        const made = areaPictures().length;
        tick(40);
        const redrawn = redrawnSince(made);
        const c = rectOf("c");
        const moved = !same(c, before.c);
        still = moved ? 0 : still + 1;
        for (const id of ["a", "b"] as const) {
          if (!inView(id)) continue;
          const touches = rectsTouch(c, rectOf(id));
          const touched = rectsTouch(before.c, before[id]);
          if (touches && moved) {
            // c took a step inside the area.
            expect(redrawn).toContain(id);
            seen.inside++;
          } else if (touched && !touches) {
            // c has just left it: without this drawing, the area would keep c where it last was.
            expect(redrawn).toContain(id);
            seen.left++;
          } else if (!touched && !touches) {
            // c walks somewhere else: the area is kept as it is.
            expect(redrawn).not.toContain(id);
            seen.apart++;
          }
        }
      }
      expect(still).toBe(10);
    };
    // From the arcade to a desk next to the two, and back.
    walk([...seated, agent("c", 2)]);
    walk([...seated, idle]);
    expect(seen.inside).toBeGreaterThan(0);
    expect(seen.left).toBeGreaterThan(0);
    expect(seen.apart).toBeGreaterThan(0);
  });

  it("shows the pieces it has, stretched, when the zoom moves again, with the whole scene under them when they do not cover the view", () => {
    mount();
    zoomIn(8);
    rest();
    const fit = viewFor(null, box);
    const isWhole = (copy: { w: number; h: number }) => copy.w === fit.width && copy.h === fit.height;
    // One notch further in: every piece 1.2 times as large, sharing its edges with the next one.
    wheel(-100);
    tick();
    const larger = lastCopies().filter(isPiece);
    expect(larger.length).toBeGreaterThan(0);
    for (const piece of larger) {
      expect(piece.at.every(Number.isInteger)).toBe(true);
      expect(Math.abs(piece.at[2] - 256 * 1.2)).toBeLessThanOrEqual(1);
    }
    expect(drawn.items[drawn.items.length - 1].over).toBeDefined();
    // Zooming out quickly: the pieces get smaller than the view, and the whole scene is drawn first, under them.
    wheel(100);
    wheel(100);
    wheel(100);
    tick();
    const copies = lastCopies();
    expect(isWhole(copies[0])).toBe(true);
    expect(copies.slice(1).every(isPiece)).toBe(true);
    expect(copies.length).toBeGreaterThan(1);
    // Below half their size the pieces are left out: the picture of the whole scene is as sharp there.
    wheel(100);
    wheel(100);
    wheel(100);
    tick();
    expect(scaleOf(lastView())).toBeGreaterThan(scaleOf(fit));
    expect(lastCopies()).toHaveLength(1);
    expect(isWhole(lastCopies()[0])).toBe(true);
  });

  it("lets the pieces go with the whole scene, and draws them again for the next zoom", () => {
    mount();
    zoomIn();
    rest();
    const pieces = piecePictures().length;
    const wholes = roomPictures().length - pieces;
    key("0");
    tick();
    tick(300);
    expectDrawn(null);
    const whole = drawn.items[drawn.items.length - 1];
    expect([whole.over, whole.drawn, whole.cull]).toEqual([undefined, undefined, false]);
    // Of all the pictures only the one of the whole scene still holds pixels.
    expect(drawn.kept.size).toBeGreaterThan(pieces);
    expect(held()).toHaveLength(1);
    zoomIn();
    rest();
    expect(piecePictures().length).toBe(2 * pieces);
    // The picture of the whole scene was kept for it.
    expect(roomPictures().length - piecePictures().length).toBe(wholes);
  });

  it("lets go of pieces in the making when the zoom goes back to the scale of the kept ones", () => {
    BOX.width = 1800;
    BOX.height = 1000;
    try {
      mount();
      // At the zoom limit, with all pieces there.
      for (let i = 0; i < 40; i++) wheel(-100, { sx: 900, sy: 500 });
      tick();
      rest();
      const kept = held().length;
      // One notch out, long enough for the first new pieces, then in again: the limit is the same scale as before.
      wheel(100, { sx: 900, sy: 500 });
      tick();
      tick(160);
      expect(drawn.items[drawn.items.length - 1].over).toBeDefined();
      expect(held().length).toBeGreaterThan(kept);
      wheel(-100, { sx: 900, sy: 500 });
      tick();
      rest();
      expect(held()).toHaveLength(kept);
    } finally {
      BOX.width = 900;
      BOX.height = 500;
    }
  });

  it("lets every picture go when the scene is taken down", () => {
    const view = mount();
    zoomIn();
    rest();
    expect(held().length).toBeGreaterThan(1);
    view.unmount();
    expect(held()).toHaveLength(0);
  });

  it("is drawn again for another device pixel ratio and for another room", async () => {
    const view = mount();
    zoomIn();
    rest();
    expect(lastCopies().filter(isPiece).length).toBeGreaterThan(0);
    const pieces = piecePictures().length;
    vi.stubGlobal("devicePixelRatio", 2);
    view.update({ selectedKeys: ["a"] });
    tick();
    await act(async () => {});
    for (let i = 0; i < 12; i++) tick();
    expect(piecePictures().length).toBeGreaterThan(pieces);
    expect(drawn.items[drawn.items.length - 1].drawn).toBe(true);
    // Pieces of twice as many device pixels now.
    expect(pieceSide(2)).toBe(512);
    expect(lastCopies().filter(isPiece).length).toBeGreaterThan(0);
    const before = piecePictures().length;
    view.update({ agents: Array.from({ length: 30 }, (_, i) => agent(`n${i}`, i)) });
    tick();
    for (let i = 0; i < 40; i++) tick(40);
    expect(piecePictures().length).toBeGreaterThan(before);
  });

  it("draws the frame directly when a picture cannot be made", () => {
    mount();
    // No context for a canvas of the size of the whole scene's picture, or of a piece.
    const fit = viewFor(null, box);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      const picture = this.dataset.testid !== "pixel-canvas" && ((this.width === fit.width && this.height === fit.height) || (this.width === 256 && this.height === 256));
      return picture ? null : getContext.call(this);
    } as unknown as typeof HTMLCanvasElement.prototype.getContext);
    const v = zoomIn();
    // While the zoom moves, and at rest: the floor and everything in view, straight onto the scene.
    for (const wait of [0, 200]) {
      if (wait) tick(wait);
      expectDrawn(v);
      const frame = drawn.items[drawn.items.length - 1];
      expect([frame.over, frame.drawn, frame.cull]).toEqual([undefined, undefined, true]);
      const floor = drawn.floors[drawn.floors.length - 1];
      expect(floor.cull).toBe(true);
      expect(floor.view).toEqual(frame.view);
    }
    expect(lastCopies()).toHaveLength(0);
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

  it("starts no drag where the scene has no room to move: a press that moves more than 4 px on an agent selects it", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    const at = settledAt(layout, "workstation", 0);
    const press = (v: Viewport, button = 0) => {
      const feet = gridToScreen(at.gx, at.gy, 0, drawnFor(v).camera);
      const [x, y] = [feet.sx, feet.sy - 10];
      pointer("pointerDown", x, y, { button });
      pointer("pointerMove", x + 6, y + 3, { button });
      const cursor = canvas().style.cursor;
      tick();
      pointer("pointerUp", x + 6, y + 3, { button });
      // A left button sends a click after its release; the right button sends none.
      if (button === 0) fireEvent.click(canvas(), { clientX: x + 6, clientY: y + 3 });
      return cursor;
    };
    // The whole scene, no panel: nothing can move.
    expect(press(null)).not.toBe("grabbing");
    expectDrawn(null);
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["a"]);
    // The right button does nothing there, and the browser's menu stays closed.
    onAgentsSelect.mockClear();
    expect(press(null, 2)).not.toBe("grabbing");
    expectDrawn(null);
    expect(onAgentsSelect).not.toHaveBeenCalled();
    expect(fireEvent.contextMenu(canvas())).toBe(false);
    // Once the scene can move, the same press is a drag and selects nobody.
    const v = zoomIn();
    expect(press(v)).toBe("grabbing");
    expectDrawn(panBy(v, box, 6, 3));
    expect(onAgentsSelect).not.toHaveBeenCalled();
  });

  it("counts a drag from where the pointer is when the scene gets room to move while the button is down", () => {
    mount();
    // The whole scene: a long press across it is no drag.
    pointer("pointerDown", 300, 250);
    pointer("pointerMove", 450, 250);
    tick();
    expectDrawn(null);
    // The wheel gives the scene room. The pointer's next small move is not a drag yet, and moves nothing.
    const v = zoomIn();
    pointer("pointerMove", 451, 250);
    tick();
    expectDrawn(v);
    expect(canvas().style.cursor).not.toBe("grabbing");
    // 4 px or more from there is one, by that much and no more.
    pointer("pointerMove", 460, 250);
    tick();
    expectDrawn(panBy(v, box, 10, 0));
    expect(canvas().style.cursor).toBe("grabbing");
    pointer("pointerUp", 460, 250);
  });

  it("drags with room on one axis only, whatever the direction of the press, and selects nobody", () => {
    const onAgentsSelect = vi.fn();
    // The whole scene with the details panel over its right part: it can move sideways, not up or down.
    mount({ onAgentsSelect, covered: { right: 320, bottom: 0 } });
    const before = lastView().camera;
    const at = settledAt(layout, "workstation", 0);
    const feet = gridToScreen(at.gx, at.gy, 0, before);
    const [x, y] = [feet.sx, feet.sy - 10];
    pointer("pointerDown", x, y);
    pointer("pointerMove", x, y + 10);
    expect(canvas().style.cursor).toBe("grabbing");
    pointer("pointerUp", x, y + 10);
    fireEvent.click(canvas(), { clientX: x, clientY: y + 10 });
    tick();
    expect(lastView().camera).toEqual(before);
    expect(onAgentsSelect).not.toHaveBeenCalled();
    // Sideways it moves.
    pointer("pointerDown", x, y);
    pointer("pointerMove", x - 40, y);
    pointer("pointerUp", x - 40, y);
    tick();
    expect(lastView().camera.originX).toBeLessThan(before.originX);
  });

  it("waits at an edge until the pointer is back: a drag past the edge and back ends where it began", () => {
    mount();
    const v = zoomIn();
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", 430, 300);
    tick();
    expectDrawn(panBy(v, box, 30, 0));
    pointer("pointerMove", 400 + 5000, 300);
    tick();
    const edge = lastView().camera.originX;
    // Halfway back the scene still waits at the edge.
    pointer("pointerMove", 400 + 2500, 300);
    tick();
    expect(lastView().camera.originX).toBe(edge);
    pointer("pointerMove", 400, 300);
    tick();
    expectDrawn(v);
    pointer("pointerUp", 400, 300);
  });

  it("drags at an edge too, and selects nobody there: the scene can move, only not that way", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    zoomIn();
    // As far right as the scene goes.
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", 400 + 5000, 300);
    pointer("pointerUp", 400 + 5000, 300);
    fireEvent.click(canvas(), { clientX: 400, clientY: 300 });
    tick();
    const edge = lastView().camera;
    const at = settledAt(layout, "workstation", 0);
    const feet = gridToScreen(at.gx, at.gy, 0, edge);
    onAgentsSelect.mockClear();
    pointer("pointerDown", feet.sx, feet.sy - 10);
    pointer("pointerMove", feet.sx + 8, feet.sy - 10);
    expect(canvas().style.cursor).toBe("grabbing");
    pointer("pointerUp", feet.sx + 8, feet.sy - 10);
    fireEvent.click(canvas(), { clientX: feet.sx + 8, clientY: feet.sy - 10 });
    tick();
    expect(lastView().camera).toEqual(edge);
    expect(onAgentsSelect).not.toHaveBeenCalled();
  });

  it("captures the pointer on the press, lets it go on the release, and ends when the capture is lost", () => {
    const captured: number[] = [];
    const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
    proto.setPointerCapture = function (id: number) {
      captured.push(id);
    };
    proto.hasPointerCapture = (id: number) => captured.includes(id);
    proto.releasePointerCapture = function (id: number) {
      captured.splice(captured.indexOf(id), 1);
    };
    try {
      mount();
      const v = zoomIn();
      pointer("pointerDown", 400, 300, { pointerId: 5 });
      // The drag goes on when the pointer leaves the scene: its moves and its release still come to the canvas.
      expect(captured).toEqual([5]);
      pointer("pointerMove", 430, 280, { pointerId: 5 });
      pointer("pointerUp", 430, 280, { pointerId: 5 });
      expect(captured).toEqual([]);
      tick();
      const moved = panBy(v, box, 30, -20);
      expectDrawn(moved);
      // The browser takes the capture away (the window lost the pointer): the drag is over, as with a cancel.
      pointer("pointerDown", 400, 300, { pointerId: 6 });
      pointer("pointerMove", 420, 300, { pointerId: 6 });
      fireEvent.lostPointerCapture(canvas(), { pointerId: 6 });
      pointer("pointerMove", 500, 300, { pointerId: 6 });
      tick();
      expectDrawn(panBy(moved, box, 20, 0));
      expect(canvas().style.cursor).not.toBe("grabbing");
      // Chromium lets go of the capture when another button is clicked in the middle of a drag. The drag's own button
      // is still down: the drag takes the pointer again and goes on.
      const again = panBy(moved, box, 20, 0);
      pointer("pointerDown", 400, 300, { pointerId: 7, button: 2 });
      pointer("pointerMove", 420, 300, { pointerId: 7, button: 2 });
      captured.length = 0;
      fireEvent.lostPointerCapture(canvas(), { pointerId: 7, buttons: 2 });
      expect(captured).toEqual([7]);
      pointer("pointerMove", 450, 300, { pointerId: 7, button: 2 });
      tick();
      expectDrawn(panBy(again, box, 50, 0));
      expect(canvas().style.cursor).toBe("grabbing");
      // Where the pointer cannot be taken again, the drag is over.
      proto.setPointerCapture = () => {
        throw new DOMException("gone", "NotFoundError");
      };
      fireEvent.lostPointerCapture(canvas(), { pointerId: 7, buttons: 2 });
      pointer("pointerMove", 500, 300, { pointerId: 7, button: 2 });
      tick();
      expectDrawn(panBy(again, box, 50, 0));
      expect(canvas().style.cursor).not.toBe("grabbing");
    } finally {
      delete proto.setPointerCapture;
      delete proto.hasPointerCapture;
      delete proto.releasePointerCapture;
    }
  });

  it("ends a left drag when the left button comes up with the right one still down, and that click selects nobody", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    const v = zoomIn();
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", 430, 300);
    // The right button goes down during the drag: a move with both buttons, and no second pointerdown.
    pointer("pointerMove", 440, 300, { button: 2, buttons: 3 });
    tick();
    const dragged = panBy(v, box, 40, 0);
    expectDrawn(dragged);
    // The left button comes up over an agent: a move with the right button only, no pointerup, and then the click.
    const at = settledAt(layout, "workstation", 0);
    const feet = gridToScreen(at.gx, at.gy, 0, lastView().camera);
    pointer("pointerMove", 440, 300, { button: 0, buttons: 2 });
    expect(canvas().style.cursor).not.toBe("grabbing");
    fireEvent.click(canvas(), { clientX: feet.sx, clientY: feet.sy - 10 });
    expect(onAgentsSelect).not.toHaveBeenCalled();
    // The scene no longer follows the pointer, and the right button's release ends nothing more.
    pointer("pointerMove", 600, 300, { button: -1, buttons: 2 });
    pointer("pointerUp", 600, 300, { button: 2 });
    tick();
    expectDrawn(dragged);
    // The next click selects again.
    fireEvent.click(canvas(), { clientX: feet.sx, clientY: feet.sy - 10 });
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["a"]);
  });

  it("goes on with a right drag when the left button is clicked during it, and that click selects nobody", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    const v = zoomIn();
    pointer("pointerDown", 400, 300, { button: 2 });
    pointer("pointerMove", 430, 300, { button: 2 });
    tick();
    expectDrawn(panBy(v, box, 30, 0));
    // A left click over an agent in the middle of it: two moves and a click, no pointerdown and no pointerup.
    const at = settledAt(layout, "workstation", 0);
    const feet = gridToScreen(at.gx, at.gy, 0, lastView().camera);
    pointer("pointerMove", 430, 300, { button: 0, buttons: 3 });
    pointer("pointerMove", 430, 300, { button: 0, buttons: 2 });
    fireEvent.click(canvas(), { clientX: feet.sx, clientY: feet.sy - 10 });
    expect(onAgentsSelect).not.toHaveBeenCalled();
    expect(canvas().style.cursor).toBe("grabbing");
    // The drag is still on.
    pointer("pointerMove", 450, 300, { button: 2 });
    tick();
    expectDrawn(panBy(v, box, 50, 0));
    pointer("pointerUp", 450, 300, { button: 2 });
    expect(fireEvent.contextMenu(canvas())).toBe(false);
  });

  it("goes on with a left drag when the right button is clicked during it, and the left release selects nobody", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    const v = zoomIn();
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", 430, 300);
    // A right click in the middle of it: two moves, no pointerdown and no pointerup. The browser's menu stays closed.
    pointer("pointerMove", 430, 300, { button: 2, buttons: 3 });
    pointer("pointerMove", 430, 300, { button: 2, buttons: 1 });
    expect(fireEvent.contextMenu(canvas())).toBe(false);
    expect(canvas().style.cursor).toBe("grabbing");
    // The drag is still on.
    pointer("pointerMove", 450, 300);
    tick();
    expectDrawn(panBy(v, box, 50, 0));
    // The left button comes up over an agent.
    const at = settledAt(layout, "workstation", 0);
    const feet = gridToScreen(at.gx, at.gy, 0, lastView().camera);
    pointer("pointerUp", feet.sx, feet.sy - 10);
    fireEvent.click(canvas(), { clientX: feet.sx, clientY: feet.sy - 10 });
    expect(onAgentsSelect).not.toHaveBeenCalled();
  });

  it("selects nobody when the left button, pressed during a right drag, comes up after the right one", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    const v = zoomIn();
    pointer("pointerDown", 400, 300, { button: 2 });
    pointer("pointerMove", 430, 300, { button: 2 });
    // The left button goes down during the drag, and the drag goes on.
    pointer("pointerMove", 430, 300, { button: 0, buttons: 3 });
    pointer("pointerMove", 470, 300, { button: -1, buttons: 3 });
    tick();
    const dragged = panBy(v, box, 70, 0);
    expectDrawn(dragged);
    // The right button comes up first: a move with the left button only. The drag is over.
    pointer("pointerMove", 470, 300, { button: 2, buttons: 1 });
    expect(canvas().style.cursor).not.toBe("grabbing");
    pointer("pointerMove", 600, 300, { button: -1, buttons: 1 });
    tick();
    expectDrawn(dragged);
    // The left button comes up over an agent: the pointerup, and then its click.
    const at = settledAt(layout, "workstation", 0);
    const feet = gridToScreen(at.gx, at.gy, 0, lastView().camera);
    pointer("pointerUp", feet.sx, feet.sy - 10);
    fireEvent.click(canvas(), { clientX: feet.sx, clientY: feet.sy - 10 });
    expect(onAgentsSelect).not.toHaveBeenCalled();
    // The next click selects again.
    fireEvent.click(canvas(), { clientX: feet.sx, clientY: feet.sy - 10 });
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["a"]);
  });

  it("selects with a left click that follows a right press which never became a drag", () => {
    const onAgentsSelect = vi.fn();
    mount({ onAgentsSelect });
    zoomIn();
    const at = settledAt(layout, "workstation", 0);
    const feet = gridToScreen(at.gx, at.gy, 0, lastView().camera);
    // Right button down, left button down, right button up, left button up: nothing moved 4 px.
    pointer("pointerDown", feet.sx, feet.sy - 10, { button: 2 });
    pointer("pointerMove", feet.sx, feet.sy - 10, { button: 0, buttons: 3 });
    pointer("pointerMove", feet.sx, feet.sy - 10, { button: 2, buttons: 1 });
    pointer("pointerUp", feet.sx, feet.sy - 10);
    fireEvent.click(canvas(), { clientX: feet.sx, clientY: feet.sy - 10 });
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["a"]);
  });

  it("goes by the buttons the press reports, and by the button where it reports none", () => {
    mount();
    const v = zoomIn();
    // A press that reports the right button with the left button's bit keeps dragging while that bit is set.
    pointer("pointerDown", 400, 300, { button: 2, buttons: 1 });
    pointer("pointerMove", 430, 300, { button: 2, buttons: 1 });
    pointer("pointerUp", 430, 300, { button: 2 });
    tick();
    const first = panBy(v, box, 30, 0);
    expectDrawn(first);
    // A press that reports no buttons at all is taken as its button.
    pointer("pointerDown", 400, 300, { buttons: 0 });
    pointer("pointerMove", 420, 300);
    pointer("pointerUp", 420, 300);
    tick();
    expectDrawn(panBy(first, box, 20, 0));
  });

  it("ends when a move comes with the button no longer held, and holds back no later menu", () => {
    for (const button of [0, 2]) {
      const view = mount();
      const v = zoomIn();
      pointer("pointerDown", 400, 300, { button });
      pointer("pointerMove", 430, 300, { button });
      tick();
      expectDrawn(panBy(v, box, 30, 0));
      // The release went elsewhere (a menu of the browser, another window): no pointerup, then a move with no button.
      pointer("pointerMove", 500, 300, { button, buttons: 0 });
      pointer("pointerMove", 600, 300, { button, buttons: 0 });
      tick();
      expectDrawn(panBy(v, box, 30, 0));
      expect(canvas().style.cursor).not.toBe("grabbing");
      // A menu asked for elsewhere on the page opens.
      const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      document.body.dispatchEvent(menu);
      expect(menu.defaultPrevented).toBe(false);
      // The next press drags again.
      pointer("pointerDown", 400, 300, { button });
      pointer("pointerMove", 410, 300, { button });
      tick();
      expectDrawn(panBy(panBy(v, box, 30, 0), box, 10, 0));
      pointer("pointerUp", 410, 300, { button });
      view.unmount();
      drawn.items.length = 0;
    }
  });

  it("goes on from a wheel turn or a key during the drag, and does not take it back", () => {
    mount();
    const v = zoomIn(3);
    pointer("pointerDown", 400, 300);
    pointer("pointerMove", 430, 280);
    tick();
    const dragged = panBy(v, box, 30, -20);
    expectDrawn(dragged);
    wheel(-100);
    tick();
    const zoomed = zoomAt(dragged, box, 1.2, MIDDLE.sx, MIDDLE.sy);
    expectDrawn(zoomed);
    // The pointer's next move counts from where it was at the wheel turn.
    pointer("pointerMove", 435, 280);
    tick();
    expectDrawn(panBy(zoomed, box, 5, 0));
    key("ArrowLeft");
    pointer("pointerMove", 435, 290);
    tick();
    expectDrawn(panBy(panBy(panBy(zoomed, box, 5, 0), box, 80, 0), box, 0, 10));
    pointer("pointerUp", 435, 290);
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
    // 16 px clear of the panel, less the half pixel the camera may move onto a whole one.
    expect(shown.x + shown.w).toBeLessThanOrEqual(BOX.width - right - 16 + 0.5);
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

  it("is the whole scene's own at once when the whole scene shows again, and a zoom back to a scale it had draws no floor or whole picture again", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    mount();
    await act(async () => {});
    tick();
    const last = () => drawn.items[drawn.items.length - 1];
    const whole = last().spriteDpr as number;
    const wholePictures = () => drawn.pictures.filter((picture) => picture.agents === 0 && !picture.cull).length;
    // In to a scale that needs the sharper props, a rest there until the room is sharp, and out again.
    const inAndOut = async () => {
      for (let i = 0; i < 8; i++) {
        wheel(-100);
        tick(40);
      }
      tick(160);
      await act(async () => {});
      for (let i = 0; i < 30 && last().over; i++) tick();
      expect(last().drawn).toBe(true);
      expect(last().spriteDpr).toBeGreaterThan(whole);
      for (let i = 0; i < 8; i++) wheel(100);
      tick();
      expectDrawn(null);
      // In the same frame, not 150 ms later: the floor bitmap from before the zoom is the one for this scale.
      expect(last().spriteDpr).toBe(whole);
      tick(200);
      await act(async () => {});
      tick();
    };
    await inAndOut();
    // The sharper props settled once, and both scales have been drawn: nothing is new the second time.
    const floors = drawn.floors.length;
    const pictures = wholePictures();
    expect(pictures).toBeGreaterThan(0);
    await inAndOut();
    expect(drawn.floors).toHaveLength(floors);
    expect(wholePictures()).toBe(pictures);
    expect(last().spriteDpr).toBe(whole);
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
