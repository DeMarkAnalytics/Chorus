import { describe, expect, it } from "vitest";
import { buildLayout } from "@/lib/iso/layout";
import { PX_PER_M, gridToScreen, screenToGrid } from "@/lib/iso/projection";
import { SCENE_MARGIN_PX, fitScene, sceneExtent } from "@/lib/iso/scene";
import { between, limits, panBy, resized, reveal, sameView, settled, viewFor, viewTop, zoomAt, type ViewBox, type Viewport } from "@/lib/iso/viewport";

const layout = buildLayout(20);
const boxOf = (width: number, height: number, covered: Partial<ViewBox["covered"]> = {}): ViewBox => ({
  bounds: layout.bounds,
  floors: layout.floors,
  width,
  height,
  covered: { right: 0, bottom: 0, ...covered },
});
// Full size in a 1920 x 1080 browser, and a box much wider than the scene needs at its height.
const full = boxOf(1886, 1002);
const wide = boxOf(2400, 500);

const scaleOf = (v: Viewport, box: ViewBox) => viewFor(v, box).camera.pxPerM / PX_PER_M;
const fitScale = (box: ViewBox) => scaleOf(null, box);

/** Where the scene's edges (margin included) are drawn in the box. */
function edges(v: Viewport, box: ViewBox) {
  const view = viewFor(v, box);
  const top = viewTop(view, box);
  const k = view.camera.pxPerM / PX_PER_M;
  const e = sceneExtent(box.bounds, box.floors);
  return {
    left: view.camera.originX + e.left * k - SCENE_MARGIN_PX,
    right: view.camera.originX + e.right * k + SCENE_MARGIN_PX,
    top: top + view.camera.originY + e.top * k - SCENE_MARGIN_PX,
    bottom: top + view.camera.originY + e.bottom * k + SCENE_MARGIN_PX,
  };
}

/** The grid point drawn at a box position. */
function gridAt(v: Viewport, box: ViewBox, sx: number, sy: number) {
  const view = viewFor(v, box);
  return screenToGrid(sx, sy - viewTop(view, box), 0, view.camera);
}

/** Where a grid point is drawn in the box. */
function boxAt(v: Viewport, box: ViewBox, gx: number, gy: number) {
  const view = viewFor(v, box);
  const at = gridToScreen(gx, gy, 0, view.camera);
  return { sx: at.sx, sy: at.sy + viewTop(view, box) };
}

describe("viewFor", () => {
  it("gives exactly fitScene's view for the whole scene, in a box of any shape", () => {
    for (const box of [full, wide, boxOf(862, 494), boxOf(900, 0)]) {
      expect(viewFor(null, box)).toEqual(fitScene(layout.bounds, box.width, layout.floors, box.height > 0 ? box.height : undefined));
    }
  });

  it("places the whole scene's canvas where it is today: centred in a taller box, on a whole pixel", () => {
    const tall = boxOf(900, 801);
    const view = viewFor(null, tall);
    expect(view.height).toBeLessThan(801);
    expect(viewTop(view, tall)).toBe(Math.floor((801 - view.height) / 2));
    // A box whose height is not known yet is as tall as the scene.
    expect(viewTop(viewFor(null, boxOf(900, 0)), boxOf(900, 0))).toBe(0);
  });

  it("covers the whole box once zoomed, with the state's grid point in the middle", () => {
    const v = { scale: 0.8, gx: 8, gy: 9 };
    const view = viewFor(v, full);
    expect([view.width, view.height]).toEqual([full.width, full.height]);
    expect(viewTop(view, full)).toBe(0);
    const mid = boxAt(v, full, 8, 9);
    expect(mid.sx).toBeCloseTo(full.width / 2, 6);
    expect(mid.sy).toBeCloseTo(full.height / 2, 6);
  });

  it("starts a zoom from the same pixel the whole scene is drawn on", () => {
    // A scene at the fitted scale but moved for a panel is drawn on a canvas that covers the box. Moved by nothing, it
    // must land where the whole scene's shorter canvas put it, also where that canvas is centred on a half pixel.
    for (const box of [boxOf(900, 801), boxOf(900, 802), full]) {
      const covered = { ...box, covered: { right: 320, bottom: 0 } };
      const moved = panBy(null, covered, -40, 0);
      expect(moved).not.toBeNull();
      const a = edges(null, covered);
      const b = edges(moved, covered);
      expect(b.left).toBeCloseTo(a.left - 40, 6);
      expect(b.top).toBeCloseTo(a.top, 9);
    }
  });
});

describe("zoomAt", () => {
  it("keeps the grid point under the pointer in place", () => {
    const start = zoomAt(null, full, 2, 900, 500);
    for (const [sx, sy] of [[900, 500], [700, 420], [1100, 640]]) {
      const before = gridAt(start, full, sx, sy);
      const after = gridAt(zoomAt(start, full, 1.2, sx, sy), full, sx, sy);
      expect(after.gx).toBeCloseTo(before.gx, 6);
      expect(after.gy).toBeCloseTo(before.gy, 6);
    }
  });

  it("stops zooming in at the art's own size, in every box", () => {
    for (const box of [full, wide, boxOf(862, 494)]) {
      const v = zoomAt(null, box, 1000, box.width / 2, box.height / 2);
      expect(scaleOf(v, box)).toBe(1);
      expect(limits(v, box)).toMatchObject({ canZoomIn: false, canZoomOut: true, whole: false });
      expect(zoomAt(v, box, 1.5, 10, 10)).toEqual(v);
    }
  });

  it("stops zooming out at the whole scene, which is the null state", () => {
    const zoomed = zoomAt(null, full, 3, 400, 300);
    expect(zoomAt(zoomed, full, 0.001, 1500, 900)).toBeNull();
    expect(zoomAt(null, full, 0.5, 100, 100)).toBeNull();
    expect(limits(null, full)).toEqual({ canZoomIn: true, canZoomOut: false, canPanX: false, canPanY: false, whole: true });
  });

  it("moves the point under the pointer only where an edge of the scene stops it", () => {
    // Zooming out near a corner: the scene's edge stays at the box's edge, so the point slides.
    const corner = panBy(zoomAt(null, full, 3, 900, 500), full, 1e6, 1e6);
    const out = zoomAt(corner, full, 0.8, 1800, 950);
    const e = edges(out, full);
    expect(e.left).toBeCloseTo(0, 6);
    expect(e.top).toBeCloseTo(0, 6);
  });

  it("cannot zoom a room that is already at the art's own size", () => {
    const small = { ...boxOf(6000, 4000), bounds: buildLayout(1).bounds, floors: buildLayout(1).floors };
    expect(fitScale(small)).toBe(1);
    expect(zoomAt(null, small, 1.5, 100, 100)).toBeNull();
    expect(limits(null, small)).toMatchObject({ canZoomIn: false, canZoomOut: false });
  });
});

describe("the clamp", () => {
  it("keeps every edge of a larger scene outside the box, on each axis", () => {
    const zoomed = zoomAt(null, full, 4, 900, 500);
    const cases: Array<[number, number, "left" | "top" | "right" | "bottom", number]> = [
      [1e6, 0, "left", 0],
      [-1e6, 0, "right", full.width],
      [0, 1e6, "top", 0],
      [0, -1e6, "bottom", full.height],
    ];
    for (const [dx, dy, edge, at] of cases) expect(edges(panBy(zoomed, full, dx, dy), full)[edge]).toBeCloseTo(at, 6);
    expect(limits(zoomed, full)).toMatchObject({ canPanX: true, canPanY: true });
  });

  it("centres a scene on the axis where it fits, and moves it on the other", () => {
    // Fitted by its height: zoomed a little, it is still narrower than the wide box.
    const v = zoomAt(null, wide, 1.3, 1200, 250);
    const e = edges(v, wide);
    expect(e.right - e.left).toBeLessThan(wide.width);
    expect(e.left).toBeCloseTo(wide.width - e.right, 6);
    expect(limits(v, wide)).toMatchObject({ canPanX: false, canPanY: true });
    const dragged = edges(panBy(v, wide, 300, 40), wide);
    expect(dragged.left).toBeCloseTo(e.left, 6);
    expect(dragged.top).toBeGreaterThan(e.top);
  });

  it("lets the right edge move left to the panel, and no further", () => {
    const covered = boxOf(1886, 1002, { right: 320 });
    const zoomed = zoomAt(null, covered, 4, 900, 500);
    expect(edges(panBy(zoomed, covered, -1e6, 0), covered).right).toBeCloseTo(covered.width - 320, 6);
    // The other edges are where they are without a panel.
    expect(edges(panBy(zoomed, covered, 1e6, 1e6), covered)).toMatchObject({ left: expect.closeTo(0, 6), top: expect.closeTo(0, 6) });
    expect(edges(panBy(zoomed, covered, 0, -1e6), covered).bottom).toBeCloseTo(covered.height, 6);
  });

  it("lets the bottom edge move up to a panel at the bottom", () => {
    const covered = boxOf(1886, 1002, { bottom: 400 });
    const zoomed = zoomAt(null, covered, 4, 900, 300);
    expect(edges(panBy(zoomed, covered, 0, -1e6), covered).bottom).toBeCloseTo(covered.height - 400, 6);
    expect(edges(panBy(zoomed, covered, -1e6, 0), covered).right).toBeCloseTo(covered.width, 6);
  });

  it("moves the whole scene out from under a panel at the fitted scale, as a state of its own", () => {
    const covered = boxOf(1886, 1002, { right: 320 });
    expect(limits(null, covered)).toMatchObject({ canPanX: true, canZoomOut: false, whole: true });
    const moved = panBy(null, covered, -1e6, 0);
    expect(moved).not.toBeNull();
    expect(scaleOf(moved, covered)).toBeCloseTo(fitScale(covered), 9);
    expect(edges(moved, covered).right).toBeCloseTo(covered.width - 320, 6);
    // Zoom out can do nothing here, but the whole scene is one step away.
    expect(limits(moved, covered)).toMatchObject({ canZoomOut: false, whole: false });
    // Dragged back to the middle it is the whole scene again.
    expect(panBy(moved, covered, 1e6, 0)).toBeNull();
    // Without the panel there is nowhere to move to.
    expect(settled(moved, full)).toBeNull();
    expect(panBy(null, full, -200, 0)).toBeNull();
  });

  it("does the same for a panel at the bottom at the fitted scale", () => {
    const covered = boxOf(900, 801, { bottom: 300 });
    const moved = panBy(null, covered, 0, -1e6);
    expect(moved).not.toBeNull();
    expect(edges(moved, covered).bottom).toBeCloseTo(801 - 300, 6);
    expect(settled(moved, boxOf(900, 801))).toBeNull();
  });

  it("leaves a scene that already ends left of the panel where it is", () => {
    const covered = boxOf(2400, 500, { right: 100 });
    expect(edges(null, covered).right).toBeLessThan(2300);
    expect(panBy(null, covered, -500, 0)).toBeNull();
    expect(limits(null, covered).canPanX).toBe(false);
  });

  it("brings the scene back within its normal limits when the panel closes", () => {
    const covered = boxOf(1886, 1002, { right: 320 });
    const atPanel = panBy(zoomAt(null, covered, 4, 900, 500), covered, -1e6, 0);
    expect(edges(atPanel, full).right).toBeCloseTo(full.width, 6);
    expect(scaleOf(settled(atPanel, full), full)).toBeCloseTo(scaleOf(atPanel, covered), 9);
  });
});

describe("panBy", () => {
  it("moves the scene with the pointer", () => {
    const v = zoomAt(null, full, 4, 900, 500);
    const before = boxAt(v, full, 8, 8);
    const after = boxAt(panBy(v, full, -37, 22), full, 8, 8);
    expect(after.sx - before.sx).toBeCloseTo(-37, 6);
    expect(after.sy - before.sy).toBeCloseTo(22, 6);
  });
});

describe("reveal", () => {
  const covered = boxOf(1886, 1002, { right: 320 });
  const zoomed = zoomAt(null, covered, 4, 600, 500);

  it("does not move for a rectangle that is in view", () => {
    expect(reveal(zoomed, covered, { x: 400, y: 300, w: 80, h: 200 })).toEqual(zoomed);
    expect(reveal(null, full, { x: 400, y: 300, w: 80, h: 200 })).toBeNull();
  });

  it("moves just enough for one outside the view, and keeps the scale", () => {
    const left = reveal(zoomed, covered, { x: -150, y: 300, w: 80, h: 200 });
    expect(boxAt(left, covered, 8, 8).sx - boxAt(zoomed, covered, 8, 8).sx).toBeCloseTo(150, 6);
    expect(boxAt(left, covered, 8, 8).sy).toBeCloseTo(boxAt(zoomed, covered, 8, 8).sy, 6);
    expect(scaleOf(left, covered)).toBeCloseTo(scaleOf(zoomed, covered), 9);
    const below = reveal(zoomed, covered, { x: 400, y: 950, w: 80, h: 200 });
    expect(boxAt(below, covered, 8, 8).sy - boxAt(zoomed, covered, 8, 8).sy).toBeCloseTo(1002 - 1150, 6);
  });

  it("moves one under the panel to the panel's edge", () => {
    const under = reveal(zoomed, covered, { x: 1500, y: 300, w: 80, h: 200 });
    expect(boxAt(under, covered, 8, 8).sx - boxAt(zoomed, covered, 8, 8).sx).toBeCloseTo(1886 - 320 - 1580, 6);
    // Also with the whole scene showing: the scene moves left at the fitted scale.
    const whole = reveal(null, covered, { x: 1700, y: 500, w: 60, h: 90 });
    expect(whole).not.toBeNull();
    expect(scaleOf(whole, covered)).toBeCloseTo(fitScale(covered), 9);
    expect(edges(whole, covered).left - edges(null, covered).left).toBeCloseTo(1886 - 320 - 1760, 6);
  });

  it("goes as far as the edge allows for one beyond it", () => {
    const atLeft = panBy(zoomed, covered, 1e6, 0);
    const beyond = reveal(atLeft, covered, { x: -300, y: 300, w: 80, h: 200 });
    expect(edges(beyond, covered).left).toBeCloseTo(0, 6);
  });

  it("centres a rectangle that is larger than the view", () => {
    const tall = reveal(zoomed, covered, { x: 400, y: -200, w: 80, h: 1400 });
    expect(boxAt(tall, covered, 8, 8).sy - boxAt(zoomed, covered, 8, 8).sy).toBeCloseTo((1002 - 1400) / 2 + 200, 6);
  });
});

describe("a new box", () => {
  it("keeps the scale and the middle point on a resize, as far as the edges allow", () => {
    const v = zoomAt(null, full, 4, 900, 500);
    const mid = gridAt(v, full, full.width / 2, full.height / 2);
    const smaller = boxOf(1200, 700);
    expect(scaleOf(v, smaller)).toBeCloseTo(scaleOf(v, full), 9);
    const at = boxAt(v, smaller, mid.gx, mid.gy);
    expect(at.sx).toBeCloseTo(600, 6);
    expect(at.sy).toBeCloseTo(350, 6);
    // At a corner, the edge decides.
    const corner = panBy(v, full, 1e6, 1e6);
    const bigger = boxOf(2400, 1300);
    expect(edges(corner, bigger).left).toBeCloseTo(0, 6);
    expect(edges(corner, bigger).top).toBeCloseTo(0, 6);
  });

  it("becomes the whole scene when the box grows past the zoom, and stays that", () => {
    const small = boxOf(600, 400);
    const v = zoomAt(null, small, 1.2, 300, 200);
    expect(v).not.toBeNull();
    expect(settled(v, full)).toBeNull();
    expect(viewFor(v, full)).toEqual(viewFor(null, full));
  });

  it("keeps a scene that is as small as it gets that small when the box changes its size, also next to a panel", () => {
    // An upright box with a panel on the right: the whole scene, moved left so its right part is out from under it.
    const upright = boxOf(786, 1102, { right: 320 });
    const moved = panBy(null, upright, -1e6, 0);
    expect(moved).not.toBeNull();
    expect(scaleOf(moved, upright)).toBeCloseTo(fitScale(upright), 9);
    // Turned: the box is wider and the whole scene larger. The scene grows with it, and is still as small as it gets.
    const level = boxOf(1146, 742, { right: 320 });
    expect(fitScale(level)).toBeGreaterThan(fitScale(upright) * 1.2);
    const turned = resized(moved, upright, level);
    expect(scaleOf(turned, level)).toBeCloseTo(fitScale(level), 9);
    expect(limits(turned, level).canZoomOut).toBe(false);
    // And back: as small as it gets again, where keeping the scale would leave it zoomed in.
    const back = resized(turned, level, upright);
    expect(scaleOf(back, upright)).toBeCloseTo(fitScale(upright), 9);
    expect(scaleOf(settled(turned, upright), upright)).toBeGreaterThan(fitScale(upright) * 1.2);
    // With the panel closed that is the whole scene in its normal position.
    expect(settled(back, boxOf(786, 1102))).toBeNull();
  });

  it("keeps the scale of a zoomed scene when the box changes its size, and the whole scene whole", () => {
    const v = zoomAt(null, full, 4, 900, 500);
    const smaller = boxOf(1200, 700);
    expect(resized(v, full, smaller)).toEqual(settled(v, smaller));
    expect(scaleOf(resized(v, full, smaller), smaller)).toBeCloseTo(scaleOf(v, full), 9);
    expect(resized(null, full, smaller)).toBeNull();
    // A box that is not measured yet has no smallest scale to compare with.
    expect(resized(v, boxOf(0, 0), full)).toEqual(settled(v, full));
  });

  it("keeps the zoom for a larger room", () => {
    const v = zoomAt(null, full, 4, 900, 500);
    const larger = buildLayout(60);
    const box = { ...full, bounds: larger.bounds, floors: larger.floors };
    expect(scaleOf(v, box)).toBeCloseTo(scaleOf(v, full), 9);
  });
});

describe("between", () => {
  it("starts at one state and ends at the other", () => {
    const a = zoomAt(null, full, 2, 900, 500);
    const b = zoomAt(a, full, 1.5, 900, 500);
    expect(viewFor(between(a, b, full, 0), full).camera).toEqual(viewFor(a, full).camera);
    expect(between(a, b, full, 1)).toBe(b);
    expect(viewFor(between(null, b, full, 0), full)).toEqual(viewFor(null, full));
    expect(between(b, null, full, 1)).toBeNull();
  });

  it("keeps the zoomed point in place on the way", () => {
    const a = zoomAt(null, full, 2, 900, 500);
    const b = zoomAt(a, full, 1.5, 700, 400);
    const fixed = gridAt(a, full, 700, 400);
    for (const t of [0.25, 0.5, 0.75]) {
      const mid = between(a, b, full, t);
      const at = boxAt(mid, full, fixed.gx, fixed.gy);
      expect(at.sx).toBeCloseTo(700, 6);
      expect(at.sy).toBeCloseTo(400, 6);
      expect(scaleOf(mid, full)).toBeGreaterThan(scaleOf(a, full));
      expect(scaleOf(mid, full)).toBeLessThan(scaleOf(b, full));
    }
  });

  it("keeps the scale to the last bit when only the position changes", () => {
    let scales = 0;
    for (let factor = 1.03; factor < 6; factor *= 1.017) {
      const a = zoomAt(null, full, factor, 900, 500);
      const b = panBy(a, full, -200, 100);
      if (a === null || b === null || sameView(a, b, full)) continue;
      scales++;
      const pxPerM = viewFor(a, full).camera.pxPerM;
      expect(viewFor(b, full).camera.pxPerM).toBe(pxPerM);
      for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) expect(viewFor(between(a, b, full, t), full).camera.pxPerM).toBe(pxPerM);
    }
    expect(scales).toBeGreaterThan(50);
  });

  it("moves in a straight line when only the position changes", () => {
    const a = zoomAt(null, full, 4, 900, 500);
    const b = panBy(a, full, -200, 100);
    const half = boxAt(between(a, b, full, 0.5), full, 8, 8);
    expect(half.sx - boxAt(a, full, 8, 8).sx).toBeCloseTo(-100, 6);
    expect(half.sy - boxAt(a, full, 8, 8).sy).toBeCloseTo(50, 6);
  });
});
