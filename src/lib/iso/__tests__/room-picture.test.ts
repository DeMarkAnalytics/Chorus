import { describe, expect, it } from "vitest";
import { ROOM_PIECE_PX, onDevicePixels, pieceAt, pieceCount, pieceNear, pieceKey, pieceRect, pieceSide, pieceView, piecesInView, piecesKept, piecesPerFrame, wholeRect } from "@/lib/iso/room-picture";
import { gridToScreen } from "@/lib/iso/projection";
import type { SceneView } from "@/lib/iso/scene";

// The whole scene in a 900 x 500 canvas, and the same scene three times as large with its middle in the middle.
const fit: SceneView = { camera: { pxPerM: 40, originX: 450, originY: 30 }, width: 900, height: 500 };
const zoomed = (originX: number, originY: number, k = 3): SceneView => ({ camera: { pxPerM: 40 * k, originX, originY }, width: 900, height: 500 });

describe("onDevicePixels", () => {
  it("moves the camera onto a whole device pixel, by less than half of one", () => {
    const view = zoomed(-123.4, 77.6);
    expect(onDevicePixels(view, 1).camera).toEqual({ pxPerM: 120, originX: -123, originY: 78 });
    expect(onDevicePixels(view, 2).camera).toEqual({ pxPerM: 120, originX: -123.5, originY: 77.5 });
    const odd = onDevicePixels(zoomed(10.3, -4.7), 1.25).camera;
    expect(odd.originX * 1.25).toBeCloseTo(13, 9);
    expect(odd.originY * 1.25).toBeCloseTo(-6, 9);
    expect(Math.abs(odd.originX - 10.3) * 1.25).toBeLessThanOrEqual(0.5);
  });

  it("keeps the size and the scale", () => {
    const view = zoomed(-0.2, 0.2);
    expect(onDevicePixels(view, 1)).toMatchObject({ width: 900, height: 500, camera: { pxPerM: 120 } });
  });
});

describe("wholeRect", () => {
  it("is the canvas of the whole scene, as it lies in a zoomed view", () => {
    const view = zoomed(-450, -660);
    const rect = wholeRect(view, fit);
    expect(rect).toEqual({ x: -1800, y: -750, w: 2700, h: 1500 });
    // A point of the room is at the same place in the stretched picture as where the zoomed view draws it.
    const inFit = gridToScreen(3, 5, 0, fit.camera);
    const inView = gridToScreen(3, 5, 0, view.camera);
    expect(rect.x + inFit.sx * 3).toBeCloseTo(inView.sx, 9);
    expect(rect.y + inFit.sy * 3).toBeCloseTo(inView.sy, 9);
  });

  it("is the canvas itself for the whole scene", () => {
    expect(wholeRect(fit, fit)).toEqual({ x: 0, y: 0, w: 900, h: 500 });
  });
});

describe("pieces", () => {
  it("are 256 CSS px a side, in device px", () => {
    expect(ROOM_PIECE_PX).toBe(256);
    expect(pieceSide(1)).toBe(256);
    expect(pieceSide(2)).toBe(512);
    expect(pieceSide(1.25)).toBe(320);
    expect(pieceSide(0.001)).toBe(1);
  });

  it("are drawn about a megapixel per frame for a new scale, and three at least", () => {
    expect(piecesPerFrame(1)).toBe(16);
    expect(piecesPerFrame(1.5)).toBe(7);
    expect(piecesPerFrame(2)).toBe(4);
    expect(piecesPerFrame(3)).toBe(3);
    expect(piecesPerFrame(4)).toBe(3);
  });

  it("cover the view: every pixel of the canvas lies in one piece of the range", () => {
    for (const dpr of [1, 2, 1.5]) {
      // The scene reaches past every edge of this view.
      const view = onDevicePixels(zoomed(-123.3, -401.9), dpr);
      expect(wholeRect(view, fit).x).toBeLessThan(0);
      const range = piecesInView(view, fit, dpr);
      const first = pieceRect(view, range.x0, range.y0, dpr);
      const last = pieceRect(view, range.x1, range.y1, dpr);
      expect(first.x).toBeLessThanOrEqual(0);
      expect(first.y).toBeLessThanOrEqual(0);
      expect(first.x + first.w).toBeGreaterThan(0);
      expect(last.x + last.w).toBeGreaterThanOrEqual(900 * dpr);
      expect(last.y + last.h).toBeGreaterThanOrEqual(500 * dpr);
      expect(last.x).toBeLessThan(900 * dpr);
      expect(pieceCount(range)).toBe((range.x1 - range.x0 + 1) * (range.y1 - range.y0 + 1));
    }
  });

  it("leave out what lies outside the scene", () => {
    // The scene's left edge is 300 px inside the view, its top edge 100 px.
    const view = zoomed(300 + 450 * 3, 100 + 30 * 3);
    expect(wholeRect(view, fit)).toMatchObject({ x: 300, y: 100 });
    const range = piecesInView(view, fit, 1);
    const first = pieceRect(view, range.x0, range.y0, 1);
    expect(first.x + first.w).toBeGreaterThan(300);
    expect(first.y + first.h).toBeGreaterThan(100);
    // One piece further left or up would hold nothing of the scene.
    expect(pieceRect(view, range.x0 - 1, range.y0, 1).x + 256).toBeLessThanOrEqual(300);
    expect(pieceRect(view, range.x0, range.y0 - 1, 1).y + 256).toBeLessThanOrEqual(100);
  });

  it("are none when the scene is not in the view at all", () => {
    const range = piecesInView(zoomed(5000, 5000), fit, 1);
    expect(pieceCount(range)).toBe(0);
  });

  it("stay the same pieces when the scene is dragged: only where they land changes", () => {
    const a = onDevicePixels(zoomed(-700, -300), 1);
    const b = onDevicePixels(zoomed(-700 + 37, -300 - 21), 1);
    const at = pieceRect(a, 2, 1, 1);
    const moved = pieceRect(b, 2, 1, 1);
    expect(moved).toEqual({ x: at.x + 37, y: at.y - 21, w: 256, h: 256 });
    expect(pieceView(a, 2, 1, 1)).toEqual(pieceView(b, 2, 1, 1));
  });

  it("are drawn with the view's scale, each from its own corner", () => {
    const view = onDevicePixels(zoomed(-700, -300), 2);
    const own = pieceView(view, 3, -1, 2);
    expect(own).toEqual({ camera: { pxPerM: 120, originX: -768, originY: 256 }, width: 256, height: 256 });
    // What the piece draws at its own pixel (x, y) is what the view draws at the piece's place plus (x, y).
    const at = pieceRect(view, 3, -1, 2);
    const inPiece = gridToScreen(4, 2, 0, own.camera);
    const inView = gridToScreen(4, 2, 0, view.camera);
    expect(at.x + inPiece.sx * 2).toBeCloseTo(inView.sx * 2, 9);
    expect(at.y + inPiece.sy * 2).toBeCloseTo(inView.sy * 2, 9);
    expect(Number.isInteger(at.x) && Number.isInteger(at.y)).toBe(true);
  });

  it("share their edges when stretched, on whole device pixels", () => {
    const view = onDevicePixels(zoomed(-333, -111, 3.7), 1);
    const stretch = 3.7 / 3;
    const range = piecesInView(view, fit, 1, stretch);
    for (let ix = range.x0; ix < range.x1; ix++) {
      const left = pieceRect(view, ix, range.y0, 1, stretch);
      const right = pieceRect(view, ix + 1, range.y0, 1, stretch);
      expect(left.x + left.w).toBe(right.x);
      expect(Number.isInteger(left.x) && Number.isInteger(left.w)).toBe(true);
      expect(Math.abs(left.w - 256 * stretch)).toBeLessThanOrEqual(1);
    }
    const top = pieceRect(view, range.x0, range.y0, 1, stretch);
    const below = pieceRect(view, range.x0, range.y0 + 1, 1, stretch);
    expect(top.y + top.h).toBe(below.y);
    // Fewer, larger pieces cover the view than at their own scale.
    expect(pieceCount(range)).toBeLessThanOrEqual(pieceCount(piecesInView(view, fit, 1)));
  });

  it("are kept for the view and one ring around it, whatever the size of the room", () => {
    // 9 columns and 5 rows in view at 1920 x 1080: 11 x 7 are kept.
    expect(piecesKept({ x0: 0, y0: 0, x1: 8, y1: 4 })).toBe(77);
    // The same view far from the origin of a large room.
    expect(piecesKept({ x0: 40, y0: -30, x1: 48, y1: -26 })).toBe(77);
    expect(piecesKept({ x0: 2, y0: 2, x1: 2, y1: 2 })).toBe(9);
  });

  it("have one name each", () => {
    expect(pieceKey(3, -1)).toBe("3,-1");
    expect(pieceKey(-3, 1)).not.toBe(pieceKey(3, -1));
    expect(pieceAt(pieceKey(3, -1))).toEqual({ ix: 3, iy: -1 });
    expect(pieceAt(pieceKey(-12, 40))).toEqual({ ix: -12, iy: 40 });
  });

  it("count as near a range when they are in it or next to it, as many as are kept", () => {
    const range = { x0: 2, y0: -1, x1: 5, y1: 0 };
    let near = 0;
    for (let iy = -6; iy <= 6; iy++) for (let ix = -6; ix <= 12; ix++) if (pieceNear(range, ix, iy)) near++;
    expect(near).toBe(piecesKept(range));
    expect(pieceNear(range, 1, -2)).toBe(true);
    expect(pieceNear(range, 6, 1)).toBe(true);
    expect(pieceNear(range, 0, 0)).toBe(false);
    expect(pieceNear(range, 3, 2)).toBe(false);
  });
});
