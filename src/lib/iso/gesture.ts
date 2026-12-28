// Fingers on the iso scene: one drags, two pinch, and a finger that hardly moves is a tap. No React and no DOM: the
// scene feeds it the touch pointers it sees, in CSS px of the scene box, and once per frame takes what they did since
// the frame before (`step`) and applies it to its one zoom and position state (see `viewport.ts`). A browser sends
// several moves per frame, and one for each finger: taken together they are one change of the scene, so two fingers
// that move side by side move it without a zoom, also at a zoom limit.

/** A finger that has moved this far (CSS px) from where it went down drags, and no longer taps. */
export const TAP_SLOP_PX = 10;

// Two fingers closer than this (CSS px) have no distance to scale by.
const MIN_SPAN_PX = 1;

/**
 * Two fingers change the scene only once they have really moved. The distance between them, and the point between
 * them along each axis, start to count, and turn round, only after a change of this much (CSS px). Fingers that rest
 * on the glass still tremble by a fraction of a pixel: at the whole scene and at a zoom limit every tremble would
 * otherwise take the scene off the limit and back, frame after frame. The scene then follows the whole change, so
 * nothing of a pinch is lost.
 */
export const PINCH_TURN_PX = 3;

export type GestureMove =
  /**
   * One finger: move the scene by (dx, dy) from where it was when the drag began, as a mouse drag does. `start` is
   * true on the first move of a drag, also of the one that goes on after a pinch: the scene's state at that moment
   * is the one the drag counts from.
   */
  | { kind: "pan"; dx: number; dy: number; start: boolean }
  /**
   * Two fingers, since the last step: zoom by `factor` at (x, y), the point that was between the fingers, then move
   * by (dx, dy), which is how far that point moved. Both as far as the scene follows them: see PINCH_TURN_PX.
   */
  | { kind: "pinch"; factor: number; x: number; y: number; dx: number; dy: number };

interface Point {
  x: number;
  y: number;
}

const span = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

// A measure of two fingers as the scene follows it: at once on its way, and from rest or the other way only after
// PINCH_TURN_PX.
class Followed {
  at = 0;
  // 1 up, -1 down, 0 at rest.
  private way = 0;

  rest(at: number): void {
    this.at = at;
    this.way = 0;
  }

  /** Takes the measure as it is now, as far as it is followed. Gives back what it was before. */
  to(now: number): number {
    const before = this.at;
    const way = Math.sign(now - before);
    if (now !== before && (way === this.way || Math.abs(now - before) >= PINCH_TURN_PX)) {
      this.at = now;
      this.way = way;
    }
    return before;
  }
}

export class Gesture {
  // The fingers that count, at most two, by pointer id.
  private readonly points = new Map<number, Point>();
  // Two fingers count. The distance between them, and the point between them, as the scene has followed them.
  private pinching = false;
  private readonly reach = new Followed();
  private readonly midX = new Followed();
  private readonly midY = new Followed();
  // A finger has moved since the last step.
  private moved = false;
  // Where the one finger's drag counts from. Null while that finger may still be a tap.
  private anchor: Point | null = null;
  // Where the first finger went down.
  private origin: Point = { x: 0, y: 0 };
  // The next move of the one finger is the first of a drag.
  private starting = false;
  private tapping = false;

  /** How many fingers count at the moment: 0, 1 or 2. */
  get fingers(): number {
    return this.points.size;
  }

  /**
   * Whether the touch that has just ended was a tap: one finger that went down and came up within TAP_SLOP_PX of the
   * same spot, with no second finger at any time and nothing cancelled. Only the click of such a touch selects.
   */
  get tap(): boolean {
    return this.points.size === 0 && this.tapping;
  }

  /** A finger went down. False when it does not count: a third finger, or one that is already down. */
  down(id: number, x: number, y: number): boolean {
    if (this.points.has(id) || this.points.size >= 2) {
      // A further finger takes no part, but the touch is no tap any more.
      this.tapping = false;
      return false;
    }
    if (this.points.size === 0) {
      this.origin = { x, y };
      this.anchor = null;
      this.tapping = true;
    } else {
      // A second finger: a pinch, and whatever follows is no tap.
      this.anchor = null;
      this.tapping = false;
    }
    this.starting = false;
    this.points.set(id, { x, y });
    this.settle();
    return true;
  }

  /** A finger moved. What follows from it is in the next `step`. */
  move(id: number, x: number, y: number): void {
    if (!this.points.has(id)) return;
    const now = { x, y };
    this.points.set(id, now);
    if (this.points.size === 1 && !this.anchor) {
      // Still on its spot: it may be a tap.
      if (span(now, this.origin) < TAP_SLOP_PX) return;
      this.anchor = this.origin;
      this.starting = true;
      this.tapping = false;
    }
    this.moved = true;
  }

  /** What the fingers did since the last step, as one move. Null when they did nothing. */
  step(): GestureMove | null {
    if (!this.moved) return null;
    this.moved = false;
    const [a, b] = [...this.points.values()];
    if (a && b && this.pinching) {
      const to = middle(a, b);
      const before = this.reach.to(span(a, b));
      const x = this.midX.to(to.x);
      const y = this.midY.to(to.y);
      const after = this.reach.at;
      // Fingers on the same spot have no distance: they only move the scene.
      const factor = before >= MIN_SPAN_PX && after >= MIN_SPAN_PX ? after / before : 1;
      const dx = this.midX.at - x;
      const dy = this.midY.at - y;
      // Fingers that only tremble did nothing.
      if (factor === 1 && dx === 0 && dy === 0) return null;
      return { kind: "pinch", factor, x, y, dx, dy };
    }
    if (!a || !this.anchor) return null;
    const start = this.starting;
    this.starting = false;
    return { kind: "pan", dx: a.x - this.anchor.x, dy: a.y - this.anchor.y, start };
  }

  /** A finger came up. The one that is left of a pinch drags on from where it is. */
  up(id: number): void {
    if (!this.points.delete(id)) return;
    this.settle();
    const [left] = this.points.values();
    if (!left) return;
    this.anchor = { ...left };
    this.starting = true;
  }

  /** The browser or the device took a finger away (a system swipe, a call, a scroll of its own): no tap follows. */
  cancel(id: number): void {
    if (!this.points.has(id)) return;
    this.tapping = false;
    this.up(id);
  }

  /** Forgets every finger, as when the scene is told of a first finger while it still counts others. */
  reset(): void {
    this.points.clear();
    this.settle();
    this.anchor = null;
    this.starting = false;
    this.tapping = false;
  }

  /**
   * The scene was moved by something else during a gesture (a key, a button, a picked agent): the gesture goes on
   * from there, counted from where the fingers are now.
   */
  rebase(): void {
    const [only] = this.points.values();
    if (this.points.size === 1 && this.anchor && only) {
      this.anchor = { ...only };
      // The scene has set where the drag counts from.
      this.starting = false;
    }
    this.settle();
  }

  // The next step counts from where the fingers are now. The scene takes a step before it tells of a finger that
  // goes down or comes up, so nothing is lost here but what `rebase` is meant to drop.
  private settle(): void {
    const [a, b] = [...this.points.values()];
    this.pinching = Boolean(a && b);
    if (a && b) {
      const at = middle(a, b);
      this.reach.rest(span(a, b));
      this.midX.rest(at.x);
      this.midY.rest(at.y);
    }
    this.moved = false;
  }
}
