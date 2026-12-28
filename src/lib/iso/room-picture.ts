// Arithmetic for the picture of the room that the scene keeps while it is zoomed or moved.
//
// Drawing the room directly costs the area of every sprite in view: at the zoom limit about eleven times the canvas,
// most of it floor tiles. So the room without its agents (floor, walls, furniture) is drawn once into square pieces,
// and a frame copies the pieces in view and draws only around the agents (`paintRoom` in `scene-canvas.tsx`).
//
// A piece belongs to a scale, not to a camera position: piece (ix, iy) covers the device pixels
// [ix * side, (ix + 1) * side) counted from the camera's origin. Dragging the scene therefore moves the same pieces and
// adds the ones that come into view. The copy is exact only when the origin lies on a whole device pixel, which
// `onDevicePixels` sees to.

import type { ScreenRect } from "@/lib/iso/hit";
import type { SceneView } from "@/lib/iso/scene";

/** Side of one piece in CSS px. Small enough that the row of pieces a drag brings into view is cheap to draw. */
export const ROOM_PIECE_PX = 256;

/** Pieces from (x0, y0) to (x1, y1), both included. Empty when x1 < x0 or y1 < y0. */
export interface PieceRange {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The view with its camera moved by less than half a device pixel, onto a whole one. */
export function onDevicePixels(view: SceneView, dpr: number): SceneView {
  const { camera } = view;
  return { ...view, camera: { ...camera, originX: Math.round(camera.originX * dpr) / dpr, originY: Math.round(camera.originY * dpr) / dpr } };
}

/** Side of a piece in device px. */
export const pieceSide = (dpr: number): number => Math.max(1, Math.round(ROOM_PIECE_PX * dpr));

/** Where the picture of the whole scene, drawn for the camera of `fit`, lies in `view` (CSS px). */
export function wholeRect(view: SceneView, fit: SceneView): ScreenRect {
  const k = view.camera.pxPerM / fit.camera.pxPerM;
  return { x: view.camera.originX - fit.camera.originX * k, y: view.camera.originY - fit.camera.originY * k, w: fit.width * k, h: fit.height * k };
}

/**
 * The pieces that show in `view`: those its canvas touches, less those that lie outside the scene (`fit` is the view
 * of the whole scene, which holds everything that is ever drawn). `stretch` is the scale of `view` over the scale the
 * pieces were drawn at: 1 for pieces of this very scale.
 */
export function piecesInView(view: SceneView, fit: SceneView, dpr: number, stretch = 1): PieceRange {
  const side = pieceSide(dpr) * stretch;
  const ox = view.camera.originX * dpr;
  const oy = view.camera.originY * dpr;
  const scene = wholeRect(view, fit);
  const left = Math.max(0, scene.x) * dpr;
  const top = Math.max(0, scene.y) * dpr;
  const right = Math.min(view.width, scene.x + scene.w) * dpr;
  const bottom = Math.min(view.height, scene.y + scene.h) * dpr;
  return { x0: Math.floor((left - ox) / side), y0: Math.floor((top - oy) / side), x1: Math.ceil((right - ox) / side) - 1, y1: Math.ceil((bottom - oy) / side) - 1 };
}

/** How many pieces a range holds. */
export const pieceCount = (range: PieceRange): number => Math.max(0, range.x1 - range.x0 + 1) * Math.max(0, range.y1 - range.y0 + 1);

/**
 * How many pieces are kept while `range` is in view: the view and one more piece on every side of it, for a drag
 * that turns back. The number follows the size of the view, not the size of the room.
 */
export const piecesKept = (range: PieceRange): number => (range.x1 - range.x0 + 3) * (range.y1 - range.y0 + 3);

/**
 * How many pieces one frame draws for a scale the zoom has come to rest at: about a megapixel of them, and three at
 * least. All of them at once would hold the scene still for several frames; meanwhile the stretched picture stays up.
 */
export const piecesPerFrame = (dpr: number): number => Math.max(3, Math.round(1_048_576 / pieceSide(dpr) ** 2));

/** The view a piece is drawn with on its own canvas: the camera of `view`, moved so that the piece starts at 0. */
export function pieceView(view: SceneView, ix: number, iy: number, dpr: number): SceneView {
  const side = pieceSide(dpr);
  return { camera: { ...view.camera, originX: (-ix * side) / dpr, originY: (-iy * side) / dpr }, width: side / dpr, height: side / dpr };
}

/**
 * Where a piece lands on the canvas of `view`, in whole device px. Neighbours share their edges, also when the
 * pieces are stretched, so no line shows between them.
 */
export function pieceRect(view: SceneView, ix: number, iy: number, dpr: number, stretch = 1): ScreenRect {
  const side = pieceSide(dpr) * stretch;
  const ox = view.camera.originX * dpr;
  const oy = view.camera.originY * dpr;
  const x = Math.round(ox + ix * side);
  const y = Math.round(oy + iy * side);
  return { x, y, w: Math.round(ox + (ix + 1) * side) - x, h: Math.round(oy + (iy + 1) * side) - y };
}

/** Whether piece (ix, iy) is one of those `piecesKept` counts for `range`: in it, or next to it. */
export const pieceNear = (range: PieceRange, ix: number, iy: number): boolean => ix >= range.x0 - 1 && ix <= range.x1 + 1 && iy >= range.y0 - 1 && iy <= range.y1 + 1;

/** The name a piece is kept under. */
export const pieceKey = (ix: number, iy: number): string => `${ix},${iy}`;

/** The piece that a name from `pieceKey` stands for. */
export function pieceAt(key: string): { ix: number; iy: number } {
  const [ix, iy] = key.split(",").map(Number);
  return { ix, iy };
}
