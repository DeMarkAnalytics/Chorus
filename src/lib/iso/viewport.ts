// Zoom and position of the iso scene: a state on top of the camera that fits the whole scene, and the pure functions
// every kind of input calls (wheel, dragging, buttons, keys, and touch later). All positions are CSS px measured from
// the top left of the scene box, which is taller than the canvas while the whole scene shows.

import type { ScreenRect } from "@/lib/iso/hit";
import type { TileRect } from "@/lib/iso/layout";
import { PX_PER_M, gridToScreen, screenToGrid, type Camera, type GridBounds } from "@/lib/iso/projection";
import { MAX_SCALE, SCENE_MARGIN_PX, fitScene, sceneExtent, sceneHeight, type SceneView } from "@/lib/iso/scene";

/** null: the whole scene. Otherwise the scene scale, and the grid point in the middle of the box. */
export type Viewport = { scale: number; gx: number; gy: number } | null;

export interface ViewBox {
  bounds: GridBounds;
  floors: readonly TileRect[];
  // CSS px of the box. A height of 0 means it is not known yet: the box is then as tall as the whole scene wants.
  width: number;
  height: number;
  // CSS px under an open panel, from the right and the bottom edge. The scene may move out from under it.
  covered: { right: number; bottom: number };
}

export interface ViewLimits {
  canZoomIn: boolean;
  canZoomOut: boolean;
  canPanX: boolean;
  canPanY: boolean;
  // The whole scene shows, centred: nothing to go back to.
  whole: boolean;
}

// Two positions closer than this are the same (CSS px), and so are two scales (as a ratio).
const SAME_PX = 1e-6;
const SAME_SCALE = 1e-9;

// What the clamp needs of a box, worked out once per call.
interface Frame {
  width: number;
  height: number;
  covered: { right: number; bottom: number };
  // The scene at scale 1, without its margin.
  left: number;
  top: number;
  contentW: number;
  contentH: number;
  // The view of the whole scene, and where its canvas sits in the box.
  fit: SceneView;
  fitScale: number;
  fitTop: number;
}

// A placed scene: its scale and where the grid origin lands in the box.
interface Placed {
  scale: number;
  ox: number;
  oy: number;
  whole: boolean;
}

function frameOf(box: ViewBox): Frame {
  const fit = fitScene(box.bounds, box.width, box.floors, box.height > 0 ? box.height : undefined);
  const height = box.height > 0 ? box.height : fit.height;
  const { left, right, top, bottom } = sceneExtent(box.bounds, box.floors);
  return {
    width: box.width,
    height,
    covered: { right: Math.max(0, box.covered.right), bottom: Math.max(0, box.covered.bottom) },
    left,
    top,
    contentW: right - left,
    contentH: bottom - top,
    fit,
    fitScale: fit.camera.pxPerM / PX_PER_M,
    fitTop: canvasTop(fit.height, height),
  };
}

// Where a canvas of `height` sits in a box of `boxHeight`: centred, on a whole pixel so the scene stays sharp.
const canvasTop = (height: number, boxHeight: number): number => Math.max(0, Math.floor((boxHeight - height) / 2));

const cameraAt = (scale: number, ox = 0, oy = 0): Camera => ({ pxPerM: PX_PER_M * scale, originX: ox, originY: oy });

const clampScale = (scale: number, f: Frame): number => Math.min(Math.max(scale, f.fitScale), Math.max(MAX_SCALE, f.fitScale));

/**
 * The one clamp: where the scene's left and top edge (margin included) may be at `scale`, per axis.
 * A scene that fits is centred, exactly where the view of the whole scene draws it. A larger one cannot bring an edge inside
 * the box. `covered` widens the range on one side only: the right edge may move left until it meets the panel, and
 * the bottom edge up.
 */
function ranges(scale: number, f: Frame): { x: [number, number]; y: [number, number]; homeX: number; homeY: number } {
  const w = f.contentW * scale + 2 * SCENE_MARGIN_PX;
  const h = f.contentH * scale + 2 * SCENE_MARGIN_PX;
  const fitsX = w <= f.width + SAME_PX;
  const fitsY = h <= f.height + SAME_PX;
  // The height `fitScene` gives and the canvas placement, so a scene at the fitted scale lands on the same pixel.
  const homeX = (f.width - w) / 2;
  const homeY = canvasTop(sceneHeight(f.contentH, scale, f.height), f.height);
  const x: [number, number] = fitsX ? [homeX, homeX] : [f.width - w, 0];
  const y: [number, number] = fitsY ? [homeY, homeY] : [f.height - h, 0];
  x[0] = Math.min(x[0], f.width - f.covered.right - w);
  y[0] = Math.min(y[0], f.height - f.covered.bottom - h);
  return { x, y, homeX, homeY };
}

const within = (value: number, [low, high]: [number, number]): number => Math.min(Math.max(value, low), high);

// Origin of the camera for a scene whose left and top edge (margin included) are at (x, y).
const originOf = (x: number, y: number, scale: number, f: Frame) => ({
  ox: x + SCENE_MARGIN_PX - f.left * scale,
  oy: y + SCENE_MARGIN_PX - f.top * scale,
});

/** Clamp a scale and an origin, and tell whether what is left is the whole scene. */
function settle(scale: number, ox: number, oy: number, f: Frame): Placed {
  const k = clampScale(scale, f);
  const r = ranges(k, f);
  const x = within(ox - SCENE_MARGIN_PX + f.left * k, r.x);
  const y = within(oy - SCENE_MARGIN_PX + f.top * k, r.y);
  const whole = k <= f.fitScale * (1 + SAME_SCALE) && Math.abs(x - r.homeX) < SAME_PX && Math.abs(y - r.homeY) < SAME_PX;
  if (whole) return wholeScene(f);
  return { scale: k, ...originOf(x, y, k, f), whole: false };
}

const wholeScene = (f: Frame): Placed => ({ scale: f.fitScale, ox: f.fit.camera.originX, oy: f.fitTop + f.fit.camera.originY, whole: true });

function place(v: Viewport, f: Frame): Placed {
  if (v === null) return wholeScene(f);
  const k = clampScale(v.scale, f);
  const mid = gridToScreen(v.gx, v.gy, 0, cameraAt(k));
  return settle(k, f.width / 2 - mid.sx, f.height / 2 - mid.sy, f);
}

// The state of a placed scene, also for the whole scene (which `stateOf` gives as null).
function middleOf(p: Placed, f: Frame): { scale: number; gx: number; gy: number } {
  const g = screenToGrid(f.width / 2, f.height / 2, 0, cameraAt(p.scale, p.ox, p.oy));
  return { scale: p.scale, gx: g.gx, gy: g.gy };
}

const stateOf = (p: Placed, f: Frame): Viewport => (p.whole ? null : middleOf(p, f));

/**
 * The camera that is drawn for a state: clamped to the scale limits and to the scene's edges.
 * For the whole scene it is exactly `fitScene`'s view, whose canvas is only as tall as the scene (see `viewTop`).
 * Otherwise the canvas covers the box, and the camera's origin is measured from the box's top left.
 */
export function viewFor(v: Viewport, box: ViewBox): SceneView {
  const f = frameOf(box);
  const p = place(v, f);
  if (p.whole) return f.fit;
  return { camera: cameraAt(p.scale, p.ox, p.oy), width: f.width, height: f.height };
}

/** Where the canvas of a view sits in its box, in CSS px from the top: a box position less this is a canvas position. */
export function viewTop(view: SceneView, box: ViewBox): number {
  return canvasTop(view.height, box.height > 0 ? box.height : view.height);
}

/** The middle of the part of the box that is not covered: where the zoom buttons and keys zoom. */
export function openMiddle(box: ViewBox): { sx: number; sy: number } {
  const f = frameOf(box);
  return { sx: (f.width - f.covered.right) / 2, sy: (f.height - f.covered.bottom) / 2 };
}

/** Whether two states are drawn the same in this box. */
export function sameView(a: Viewport, b: Viewport, box: ViewBox): boolean {
  const f = frameOf(box);
  const p = place(a, f);
  const q = place(b, f);
  return p.whole === q.whole && Math.abs(p.scale / q.scale - 1) < SAME_SCALE && Math.abs(p.ox - q.ox) < SAME_PX && Math.abs(p.oy - q.oy) < SAME_PX;
}

/** The state as it is drawn in this box: clamped, and null once that is the whole scene. Call it when the box changes. */
export function settled(v: Viewport, box: ViewBox): Viewport {
  const f = frameOf(box);
  return stateOf(place(v, f), f);
}

/**
 * The state in a box that has changed its size (a window that is resized, a device that is turned). The scale and the
 * middle point are kept, as `settled` keeps them, with one exception: a scene that was as small as it gets, moved out
 * from under a panel, stays as small as it gets. Otherwise a box that grows and shrinks again would leave it zoomed
 * in, which the whole scene in its normal position (null) never is.
 */
export function resized(v: Viewport, from: ViewBox, to: ViewBox): Viewport {
  if (v === null || from.width <= 0) return settled(v, to);
  const smallest = v.scale <= frameOf(from).fitScale * (1 + SAME_SCALE);
  return settled(smallest ? { ...v, scale: frameOf(to).fitScale } : v, to);
}

/** Zoom by `factor` (above 1 zooms in), keeping the grid point under the box position (sx, sy) in place as far as the edges allow. */
export function zoomAt(v: Viewport, box: ViewBox, factor: number, sx: number, sy: number): Viewport {
  const f = frameOf(box);
  const p = place(v, f);
  const scale = clampScale(p.scale * factor, f);
  const anchor = screenToGrid(sx, sy, 0, cameraAt(p.scale, p.ox, p.oy));
  const at = gridToScreen(anchor.gx, anchor.gy, 0, cameraAt(scale));
  return stateOf(settle(scale, sx - at.sx, sy - at.sy, f), f);
}

/** Move the scene by (dx, dy) CSS px, as a drag does: positive moves it right and down. */
export function panBy(v: Viewport, box: ViewBox, dx: number, dy: number): Viewport {
  const f = frameOf(box);
  const p = place(v, f);
  return stateOf(settle(p.scale, p.ox + dx, p.oy + dy, f), f);
}

// How far to move a span starting at `start` and `size` long to bring it inside 0..room: not at all when it is inside,
// just enough otherwise, and centred when it is longer than the room.
function shift(start: number, size: number, room: number): number {
  if (size > room) return (room - size) / 2 - start;
  if (start < 0) return -start;
  if (start + size > room) return room - (start + size);
  return 0;
}

/**
 * Move the scene just enough to bring `rect` (box px, as `v` draws it) into the part of the box that is not covered.
 * The scale stays. Where an edge of the scene stops the move first, the scene goes as far as it can.
 */
export function reveal(v: Viewport, box: ViewBox, rect: ScreenRect): Viewport {
  const f = frameOf(box);
  const dx = shift(rect.x, rect.w, f.width - f.covered.right);
  const dy = shift(rect.y, rect.h, f.height - f.covered.bottom);
  return dx === 0 && dy === 0 ? settled(v, box) : panBy(v, box, dx, dy);
}

/** What the state still allows: for the buttons, the keys and the cursor. */
export function limits(v: Viewport, box: ViewBox): ViewLimits {
  const f = frameOf(box);
  const p = place(v, f);
  const r = ranges(p.scale, f);
  return {
    canZoomIn: p.scale < Math.max(MAX_SCALE, f.fitScale) * (1 - SAME_SCALE),
    canZoomOut: p.scale > f.fitScale * (1 + SAME_SCALE),
    canPanX: r.x[1] - r.x[0] > SAME_PX,
    canPanY: r.y[1] - r.y[0] > SAME_PX,
    whole: p.whole,
  };
}

/**
 * The state a slide from `from` to `to` passes through at `t` (0 to 1). The middle point and the inverse of the scale
 * move together, so a point that is in the same place before and after a zoom stays there on the way.
 * The result is not clamped: draw it with `viewFor`.
 */
export function between(from: Viewport, to: Viewport, box: ViewBox, t: number): Viewport {
  if (t >= 1) return to;
  const f = frameOf(box);
  const a = middleOf(place(from, f), f);
  if (t <= 0) return a;
  const b = middleOf(place(to, f), f);
  const mix = (x: number, y: number) => x + (y - x) * t;
  // A slide that only moves keeps its scale to the last bit: the mix of two equal inverses is not always their inverse,
  // and a scale that differs at all counts as a zoom.
  const scale = a.scale === b.scale ? a.scale : 1 / mix(1 / a.scale, 1 / b.scale);
  return { scale, gx: mix(a.gx, b.gx), gy: mix(a.gy, b.gy) };
}
