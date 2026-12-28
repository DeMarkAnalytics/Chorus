import { describe, expect, it } from "vitest";
import { Gesture, PINCH_TURN_PX, TAP_SLOP_PX, type GestureMove } from "@/lib/iso/gesture";
import { buildLayout } from "@/lib/iso/layout";
import { PX_PER_M, gridToScreen, screenToGrid } from "@/lib/iso/projection";
import { limits, panBy, viewFor, viewTop, zoomAt, type ViewBox, type Viewport } from "@/lib/iso/viewport";

// The module only tells one kind of touch from another. What a pinch does to the scene is checked with the scene's
// own state functions, applied the way the scene applies them.
const layout = buildLayout(2);
const box: ViewBox = { bounds: layout.bounds, floors: layout.floors, width: 900, height: 500, covered: { right: 0, bottom: 0 } };

/** Applies a move to a state as the scene does, with the state a one-finger drag counts from. */
function apply(state: { v: Viewport; from: Viewport }, step: GestureMove | null, at: ViewBox = box): void {
  if (!step) return;
  if (step.kind === "pan") {
    if (step.start) state.from = state.v;
    state.v = panBy(state.from, at, step.dx, step.dy);
  } else state.v = panBy(zoomAt(state.v, at, step.factor, step.x, step.y), at, step.dx, step.dy);
}

/** The grid point under a position of the box. */
function under(v: Viewport, sx: number, sy: number, at: ViewBox = box) {
  const view = viewFor(v, at);
  return screenToGrid(sx, sy - viewTop(view, at), 0, view.camera);
}

/** Where a grid point is drawn in the box. */
function drawnAt(v: Viewport, g: { gx: number; gy: number }, at: ViewBox = box) {
  const view = viewFor(v, at);
  const s = gridToScreen(g.gx, g.gy, 0, view.camera);
  return { sx: s.sx, sy: s.sy + viewTop(view, at) };
}

const scaleOf = (v: Viewport, at: ViewBox = box) => viewFor(v, at).camera.pxPerM / PX_PER_M;

/** One move of one finger, and the step the scene takes at its next frame. */
function one(g: Gesture, id: number, x: number, y: number): GestureMove | null {
  g.move(id, x, y);
  return g.step();
}

describe("tap, drag and pinch are told apart", () => {
  it("calls one finger that stays within the slop a tap, and moves nothing", () => {
    const g = new Gesture();
    expect(g.down(1, 100, 100)).toBe(true);
    expect(g.fingers).toBe(1);
    // Not yet: the finger is still down.
    expect(g.tap).toBe(false);
    expect(one(g, 1, 100 + TAP_SLOP_PX - 1, 100)).toBeNull();
    expect(one(g, 1, 100, 100 - (TAP_SLOP_PX - 1))).toBeNull();
    g.up(1);
    expect(g.fingers).toBe(0);
    expect(g.tap).toBe(true);
  });

  it("calls a finger that has moved 10 px a drag, counted from where it went down, and no tap, also when it comes back", () => {
    const g = new Gesture();
    g.down(1, 100, 100);
    expect(one(g, 1, 106, 108)).toEqual({ kind: "pan", dx: 6, dy: 8, start: true });
    expect(one(g, 1, 130, 90)).toEqual({ kind: "pan", dx: 30, dy: -10, start: false });
    // Back on the spot it started from: still a drag.
    expect(one(g, 1, 100, 100)).toEqual({ kind: "pan", dx: 0, dy: 0, start: false });
    g.up(1);
    expect(g.tap).toBe(false);
  });

  it("calls two fingers a pinch, and nothing that follows a tap until all fingers are up", () => {
    const g = new Gesture();
    g.down(1, 100, 100);
    expect(g.down(2, 200, 100)).toBe(true);
    expect(g.fingers).toBe(2);
    // Neither finger has moved: still no tap.
    g.up(2);
    g.up(1);
    expect(g.tap).toBe(false);
    // The next touch starts over.
    g.down(3, 50, 50);
    g.up(3);
    expect(g.tap).toBe(true);
  });

  it("ignores a third finger, which ends the tap all the same", () => {
    const g = new Gesture();
    g.down(1, 100, 100);
    g.down(2, 200, 100);
    expect(g.down(3, 300, 300)).toBe(false);
    expect(g.fingers).toBe(2);
    expect(one(g, 3, 400, 400)).toBeNull();
    // The two fingers go on as if it were not there.
    expect(one(g, 2, 300, 100)).toMatchObject({ kind: "pinch", factor: 2 });
    g.up(3);
    expect(g.fingers).toBe(2);
    // A finger that is told of twice counts once.
    expect(g.down(1, 0, 0)).toBe(false);
    expect(one(g, 1, 100, 100)).toBeNull();
    // It is still where it was: 200 px from the other one.
    expect(one(g, 1, 90, 100)).toEqual({ kind: "pinch", factor: 1.05, x: 200, y: 100, dx: -5, dy: 0 });
  });

  it("ends a cancelled touch without a tap, and leaves the next touch working", () => {
    const g = new Gesture();
    g.down(1, 100, 100);
    g.cancel(1);
    expect(g.fingers).toBe(0);
    expect(g.tap).toBe(false);
    g.down(2, 100, 100);
    expect(one(g, 2, 120, 100)).toEqual({ kind: "pan", dx: 20, dy: 0, start: true });
    g.up(2);
    // A cancel in the middle of a pinch: the finger that is left drags, and no tap follows.
    g.down(3, 100, 100);
    g.down(4, 200, 100);
    g.cancel(4);
    expect(one(g, 3, 110, 100)).toEqual({ kind: "pan", dx: 10, dy: 0, start: true });
    g.cancel(3);
    expect(g.tap).toBe(false);
    g.down(5, 10, 10);
    g.up(5);
    expect(g.tap).toBe(true);
    // A finger that was never down changes nothing.
    g.cancel(9);
    g.up(9);
    expect(g.tap).toBe(true);
  });

  it("takes a finger that goes down twice for one finger, and for no tap", () => {
    const g = new Gesture();
    expect(g.down(1, 100, 100)).toBe(true);
    expect(g.down(1, 100, 100)).toBe(false);
    expect(g.fingers).toBe(1);
    g.up(1);
    expect(g.tap).toBe(false);
  });

  it("knows of no tap after a reset", () => {
    const g = new Gesture();
    g.down(1, 100, 100);
    g.reset();
    expect(g.fingers).toBe(0);
    expect(g.tap).toBe(false);
  });

  it("forgets fingers the browser never took back", () => {
    const g = new Gesture();
    g.down(1, 100, 100);
    g.down(2, 200, 100);
    g.reset();
    expect(g.fingers).toBe(0);
    expect(g.tap).toBe(false);
    // The next finger is a first finger again: it drags, and does not pinch against a finger that is gone.
    g.down(3, 100, 100);
    expect(one(g, 3, 100, 130)).toEqual({ kind: "pan", dx: 0, dy: 30, start: true });
  });
});

describe("a pinch", () => {
  it("scales by the change in distance and moves by the change of the middle, both since the last step", () => {
    const g = new Gesture();
    g.down(1, 100, 200);
    g.down(2, 300, 200);
    // One finger moves out, to 1.5 times the distance, and the middle goes half as far.
    expect(one(g, 2, 400, 200)).toEqual({ kind: "pinch", factor: 1.5, x: 200, y: 200, dx: 50, dy: 0 });
    // The other one follows: from the distance and the middle the last step left.
    expect(one(g, 1, 200, 200)).toEqual({ kind: "pinch", factor: 2 / 3, x: 250, y: 200, dx: 50, dy: 0 });
  });

  it("takes the moves of both fingers between two steps as one", () => {
    const g = new Gesture();
    g.down(1, 100, 200);
    g.down(2, 300, 200);
    // Nothing moved yet.
    expect(g.step()).toBeNull();
    // Several moves of each finger, as a browser sends them within one frame.
    g.move(1, 90, 200);
    g.move(2, 320, 200);
    g.move(1, 60, 210);
    g.move(2, 360, 210);
    expect(g.step()).toEqual({ kind: "pinch", factor: 1.5, x: 200, y: 200, dx: 10, dy: 10 });
    // Taken once.
    expect(g.step()).toBeNull();
    // A finger that takes no part moves nothing.
    g.move(7, 0, 0);
    expect(g.step()).toBeNull();
  });

  it("only moves the scene when both fingers move together", () => {
    const g = new Gesture();
    g.down(1, 100, 200);
    g.down(2, 300, 200);
    const state = { v: zoomAt(null, box, 3, 450, 250), from: null as Viewport };
    const before = under(state.v, 200, 200);
    for (let i = 1; i <= 5; i++) {
      g.move(1, 100 + 8 * i, 200 + 6 * i);
      g.move(2, 300 + 8 * i, 200 + 6 * i);
      expect(g.step()).toMatchObject({ kind: "pinch", factor: 1, dx: 8, dy: 6 });
    }
    // The same when each finger's move is a step of its own.
    for (let i = 1; i <= 5; i++) {
      apply(state, one(g, 1, 140 + 8 * i, 230 + 6 * i));
      apply(state, one(g, 2, 340 + 8 * i, 230 + 6 * i));
    }
    expect(scaleOf(state.v)).toBeCloseTo(scaleOf(zoomAt(null, box, 3, 450, 250)), 9);
    const after = drawnAt(state.v, before);
    expect(after.sx).toBeCloseTo(240, 6);
    expect(after.sy).toBeCloseTo(230, 6);
  });

  it("leaves the zoom alone at both limits when the fingers move together along their line, whichever moves first", () => {
    // Along the line between them, each finger's move alone changes the distance: taken one by one, the limit would
    // swallow one half and keep the other.
    for (const first of [1, 2]) {
      for (const start of [zoomAt(null, box, 1000, 450, 250), null]) {
        const g = new Gesture();
        g.down(1, 300, 250);
        g.down(2, 500, 250);
        const state = { v: start as Viewport, from: null as Viewport };
        const scale = scaleOf(state.v);
        for (let i = 1; i <= 6; i++) {
          for (const id of first === 1 ? [1, 2] : [2, 1]) g.move(id, (id === 1 ? 300 : 500) + 15 * i * (i % 2 ? 1 : -1), 250);
          apply(state, g.step());
          expect(scaleOf(state.v)).toBe(scale);
        }
        if (start === null) expect(state.v).toBeNull();
        else expect(limits(state.v, box).canZoomIn).toBe(false);
      }
    }
  });

  it("keeps the point between the fingers between them, zooming in and out, with events from either finger", () => {
    const g = new Gesture();
    g.down(1, 400, 250);
    g.down(2, 500, 250);
    const state = { v: zoomAt(null, box, 2.5, 450, 250), from: null as Viewport };
    const held = under(state.v, 450, 250);
    // Out to twice the distance, around a middle that drifts by a pixel per frame.
    for (let i = 1; i <= 10; i++) {
      for (const id of i % 2 ? [1, 2] : [2, 1]) g.move(id, id === 1 ? 400 - 4 * i : 500 + 6 * i, id === 1 ? 250 + 3 * i : 250 - i);
      apply(state, g.step());
      const mid = { sx: (400 - 4 * i + 500 + 6 * i) / 2, sy: (250 + 3 * i + 250 - i) / 2 };
      const at = drawnAt(state.v, held);
      // The middle is followed once it has moved PINCH_TURN_PX, and from then on at once.
      if (i < PINCH_TURN_PX) {
        expect(Math.abs(at.sx - mid.sx)).toBeLessThan(PINCH_TURN_PX);
        expect(Math.abs(at.sy - mid.sy)).toBeLessThan(PINCH_TURN_PX);
      } else {
        expect(at.sx).toBeCloseTo(mid.sx, 6);
        expect(at.sy).toBeCloseTo(mid.sy, 6);
      }
    }
    const far = scaleOf(state.v);
    expect(far).toBeGreaterThan(scaleOf(zoomAt(null, box, 2.5, 450, 250)) * 1.9);
    // Still short of the closest zoom, so no limit helped.
    expect(limits(state.v, box).canZoomIn).toBe(true);
    // And in again, to where it began.
    for (let i = 9; i >= 0; i--) {
      g.move(1, 400 - 4 * i, 250 + 3 * i);
      g.move(2, 500 + 6 * i, 250 - i);
      apply(state, g.step());
    }
    expect(scaleOf(state.v)).toBeCloseTo(scaleOf(zoomAt(null, box, 2.5, 450, 250)), 6);
    const back = drawnAt(state.v, held);
    expect(back.sx).toBeCloseTo(450, 6);
    expect(back.sy).toBeCloseTo(250, 6);
  });

  it("stops at both limits: an agent about 280 px tall, and the whole scene in its normal position", () => {
    const g = new Gesture();
    g.down(1, 440, 250);
    g.down(2, 460, 250);
    const state = { v: null as Viewport, from: null as Viewport };
    // Far apart: more than the scene allows.
    for (let i = 1; i <= 40; i++) apply(state, one(g, 2, 460 + 20 * i, 250));
    expect(limits(state.v, box)).toMatchObject({ canZoomIn: false, canZoomOut: true });
    const most = scaleOf(state.v);
    apply(state, one(g, 2, 1500, 250));
    expect(scaleOf(state.v)).toBe(most);
    // All the way together again, and further: the whole scene, which is the state null.
    for (let i = 40; i >= 0; i--) apply(state, one(g, 2, 460 + 20 * i, 250));
    apply(state, one(g, 2, 445, 250));
    expect(state.v).toBeNull();
    expect(limits(state.v, box)).toMatchObject({ canZoomOut: false, whole: true });
    // Fingers that move together cannot move the whole scene either.
    apply(state, one(g, 1, 440, 300));
    apply(state, one(g, 2, 445, 300));
    expect(state.v).toBeNull();
  });

  it("starts and turns round only after PINCH_TURN_PX, so fingers that tremble at rest do nothing", () => {
    const g = new Gesture();
    g.down(1, 100, 200);
    g.down(2, 200, 200);
    // At rest: less than PINCH_TURN_PX either way is a tremble.
    expect(one(g, 2, 201, 200)).toBeNull();
    expect(one(g, 2, 199, 200)).toBeNull();
    // Apart: the scale follows the whole change, and then at once, also by a fraction of a pixel.
    expect(one(g, 2, 250, 200)).toEqual({ kind: "pinch", factor: 1.5, x: 150, y: 200, dx: 25, dy: 0 });
    expect(one(g, 2, 250.5, 200)).toEqual({ kind: "pinch", factor: 150.5 / 150, x: 175, y: 200, dx: 0.25, dy: 0 });
    // Back by less than PINCH_TURN_PX: a tremble again.
    expect(one(g, 2, 249, 200)).toBeNull();
    expect(one(g, 2, 250.5, 200)).toBeNull();
    // On the same way: followed at once, from the distance the scale had.
    expect(one(g, 2, 251, 200)).toMatchObject({ factor: 151 / 150.5, dx: 0.25 });
    // Back by PINCH_TURN_PX: the pinch has turned round, and is followed that way now. The point between the
    // fingers has come back by half of that, and stays.
    expect(one(g, 2, 251 - PINCH_TURN_PX, 200)).toMatchObject({ factor: (151 - PINCH_TURN_PX) / 151, dx: 0 });
    expect(one(g, 2, 250 - PINCH_TURN_PX, 200)).toMatchObject({ factor: (150 - PINCH_TURN_PX) / (151 - PINCH_TURN_PX), dx: 0 });
    expect(one(g, 2, 251 - PINCH_TURN_PX, 200)).toBeNull();
  });

  it("moves with the point between the fingers only after PINCH_TURN_PX, each way on its own", () => {
    const g = new Gesture();
    g.down(1, 100, 200);
    g.down(2, 300, 200);
    const both = (dx: number, dy: number) => {
      g.move(1, 100 + dx, 200 + dy);
      g.move(2, 300 + dx, 200 + dy);
      return g.step();
    };
    // To the right by less than PINCH_TURN_PX: nothing. Then the whole move; the pixel down is still a tremble.
    expect(both(PINCH_TURN_PX - 1, 0)).toBeNull();
    expect(both(PINCH_TURN_PX, 1)).toEqual({ kind: "pinch", factor: 1, x: 200, y: 200, dx: PINCH_TURN_PX, dy: 0 });
    // On to the right at once.
    expect(both(PINCH_TURN_PX + 0.5, -1)).toEqual({ kind: "pinch", factor: 1, x: 200 + PINCH_TURN_PX, y: 200, dx: 0.5, dy: 0 });
    // Back to the left by less than PINCH_TURN_PX: nothing. Down for good: followed, with the whole way down.
    expect(both(PINCH_TURN_PX - 1, 0)).toBeNull();
    expect(both(PINCH_TURN_PX - 1, PINCH_TURN_PX)).toEqual({ kind: "pinch", factor: 1, x: 200 + PINCH_TURN_PX + 0.5, y: 200, dx: 0, dy: PINCH_TURN_PX });
    // And back to the left for good.
    expect(both(0, PINCH_TURN_PX)).toEqual({ kind: "pinch", factor: 1, x: 200 + PINCH_TURN_PX + 0.5, y: 200 + PINCH_TURN_PX, dx: -(PINCH_TURN_PX + 0.5), dy: 0 });
  });

  it("starts anew after the scene was moved by something else", () => {
    const g = new Gesture();
    g.down(1, 100, 200);
    g.down(2, 200, 200);
    expect(one(g, 2, 190, 200)).toMatchObject({ factor: 0.9 });
    g.move(2, 191, 200);
    g.rebase();
    // The way the fingers went before does not count any more, and the distance is the one they have now.
    expect(one(g, 2, 190.5, 200)).toBeNull();
    expect(one(g, 2, 180, 200)).toEqual({ kind: "pinch", factor: 80 / 91, x: 145.5, y: 200, dx: -5.5, dy: 0 });
  });

  it("does not divide by a distance of zero: fingers on the same spot only move the scene", () => {
    const g = new Gesture();
    g.down(1, 200, 200);
    g.down(2, 200, 200);
    // Apart from the same spot, and back onto it.
    expect(one(g, 2, 300, 200)).toEqual({ kind: "pinch", factor: 1, x: 200, y: 200, dx: 50, dy: 0 });
    expect(one(g, 2, 200, 200)).toEqual({ kind: "pinch", factor: 1, x: 250, y: 200, dx: -50, dy: 0 });
    expect(one(g, 1, 200.5, 200)).toBeNull();
    expect(one(g, 1, 210, 200)).toEqual({ kind: "pinch", factor: 1, x: 200, y: 200, dx: 5, dy: 0 });
  });
});

describe("from pinch to drag", () => {
  it("goes on with the finger that is left, from where that finger is, without a jump", () => {
    const g = new Gesture();
    g.down(1, 300, 250);
    g.down(2, 500, 250);
    const state = { v: zoomAt(null, box, 2, 450, 250), from: null as Viewport };
    apply(state, one(g, 2, 600, 250));
    const pinched = state.v;
    g.up(1);
    expect(g.fingers).toBe(1);
    // The finger that is left has not moved: neither has the scene.
    expect(state.v).toBe(pinched);
    // Its first move drags at once, by as much as it moved, however little: no 10 px to cross, and no jump.
    const step = one(g, 2, 603, 251);
    expect(step).toEqual({ kind: "pan", dx: 3, dy: 1, start: true });
    apply(state, step);
    const held = under(pinched, 600, 250);
    const at = drawnAt(state.v, held);
    expect(at.sx).toBeCloseTo(603, 6);
    expect(at.sy).toBeCloseTo(251, 6);
    expect(one(g, 2, 650, 280)).toEqual({ kind: "pan", dx: 50, dy: 30, start: false });
    g.up(2);
    expect(g.tap).toBe(false);
  });

  it("pinches again with a second finger, from where both are then", () => {
    const g = new Gesture();
    g.down(1, 100, 100);
    expect(one(g, 1, 150, 100)).toMatchObject({ kind: "pan", dx: 50 });
    g.down(2, 250, 100);
    expect(g.step()).toBeNull();
    expect(one(g, 2, 350, 100)).toEqual({ kind: "pinch", factor: 2, x: 200, y: 100, dx: 50, dy: 0 });
  });

  it("takes several moves of the one finger between two steps as one", () => {
    const g = new Gesture();
    g.down(1, 100, 100);
    g.move(1, 104, 100);
    // Still within the slop.
    expect(g.step()).toBeNull();
    g.move(1, 120, 100);
    g.move(1, 130, 110);
    expect(g.step()).toEqual({ kind: "pan", dx: 30, dy: 10, start: true });
    expect(g.step()).toBeNull();
  });
});

describe("a drag that something else moved", () => {
  it("counts from where the fingers are after a rebase, and drops what they did before it", () => {
    const g = new Gesture();
    g.down(1, 100, 100);
    g.move(1, 140, 100);
    g.rebase();
    // The scene has set where the drag counts from: this is not its first move.
    expect(g.step()).toBeNull();
    expect(one(g, 1, 150, 105)).toEqual({ kind: "pan", dx: 10, dy: 5, start: false });
    // Not for a finger that may still be a tap.
    const tap = new Gesture();
    tap.down(1, 100, 100);
    tap.rebase();
    expect(one(tap, 1, 103, 100)).toBeNull();
    tap.up(1);
    expect(tap.tap).toBe(true);
    // Two fingers: the pinch counts from where they are.
    const pinch = new Gesture();
    pinch.down(1, 100, 100);
    pinch.down(2, 200, 100);
    pinch.move(2, 250, 100);
    pinch.rebase();
    expect(pinch.step()).toBeNull();
    expect(one(pinch, 2, 500, 100)).toMatchObject({ kind: "pinch", factor: 400 / 150, x: 175 });
  });
});
