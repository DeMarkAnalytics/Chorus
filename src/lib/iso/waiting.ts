// Waiting agents (PRD FR-6 to FR-12, NFR-1): each sits for a while, walks to a few open spots with a pause at each,
// then sits again, on a stool or in a library seat that no researcher has. Nothing here reads a clock or
// Math.random: the caller passes the time and a random source, and gets back the targets IsoMotion walks the agents to.

import { zoneAt, type IsoLayout, type IsoProp, type IsoSlot, type IsoSpot } from "@/lib/iso/layout";
import type { IsoMotion, MotionTarget } from "@/lib/iso/motion";
import { MOVES, canMove, findPath, tileKey, tileOfKey, type Facing8, type NavGrid, type Tile } from "@/lib/iso/path";
import { sceneTargets, seatTarget, spotTarget, type BoardCrew } from "@/lib/iso/targets";
import type { PlacedAgent } from "@/lib/pixel-scene-layout";

/** The starting values of FR-6 and NFR-1, and the limits that keep a round short. Times in ms. */
export const WAITING = {
  // How long an agent sits before it may get up, how many spots a round visits, and the pause at each.
  sitMs: [20_000, 60_000],
  spots: [1, 3],
  pauseMs: [3_000, 8_000],
  // An agent only starts a round while fewer than this many waiting agents are out of their seats.
  maxOut: 3,
  // Rounds start for `openMs`. Then no new one starts, the ones under way end after the spot they are at or on the
  // way to, and once everyone sits nobody gets up for `quietMs`. The scene redraws every frame while anyone walks, so
  // this is when it rests: 10 s in every 2 min, as long as a walk back to a seat takes under about 20 s.
  openMs: 60_000,
  quietMs: 10_000,
  // Between two starts, so agents whose time is up together do not get up together.
  startGapMs: [1_000, 4_000],
  // The next spot is at most this many tiles away, and this many steps by the path there.
  hopTiles: 8,
  hopSteps: 14,
  // A seat is picked among this many of the free ones nearest the agent.
  nearSeats: 4,
  // The clock moves at most this far per update: a frame that comes late (a tab in the background) is not a burst.
  maxStepMs: 1_000,
} as const;

export interface Waiter {
  key: string;
  // The agent's own index in every zone: its stool is the waiting zone's slot there.
  home: number;
}

export interface WaitingInput {
  // Any clock in ms that does not run backwards.
  now: number;
  // False while nobody can see the agents move: the scene is collapsed, the tab hidden or the characters too small
  // to animate. The timers then stand still, and go on from where they were.
  running: boolean;
  // The system's "reduce motion" setting: every waiting agent sits on its own stool and nobody wanders.
  reducedMotion: boolean;
  // The room as drawn, and the room the current headcount needs. They differ while the room waits to shrink; seats
  // and spots are only picked where both have them, and an agent whose seat or spot is not in `keep` leaves it at once.
  layout: IsoLayout;
  keep: IsoLayout;
  // Paths in `layout`.
  nav: NavGrid;
  waiting: readonly Waiter[];
  // Indices of the library seats researchers have. A researcher's seat is never a waiting agent's.
  readers: ReadonlySet<number>;
  // IsoMotion.route: whether an agent has arrived, and the tile it is on.
  route: (key: string) => { settled: boolean; tiles: readonly Tile[] } | undefined;
}

export interface WaitingResult {
  // The target of every waiting agent, by key. The same map as last time when nothing changed.
  targets: ReadonlyMap<string, MotionTarget>;
  // A target is new or different since the last update.
  changed: boolean;
}

type Place = { id: string; seat: IsoSlot } | { id: string; spot: IsoSpot };

interface State {
  key: string;
  // The seat or spot the agent holds: where it is, or where it is walking to.
  place: Place;
  phase: "walking" | "seated" | "paused";
  // Seated: when it may get up. Paused: when it moves on.
  until: number;
  // Out of its seat by its own choice, until it sits again; and the spots it still means to visit after this one.
  round: boolean;
  left: number;
}

// What a pair of layouts offers waiting agents.
interface Room {
  layout: IsoLayout;
  keep: IsoLayout;
  props: ReadonlyMap<string, IsoProp>;
  stools: readonly IsoSlot[];
  librarySeats: readonly IsoSlot[];
  // The keys of the stools every walk into or out of the waiting area crosses (FR-12).
  entrances: ReadonlySet<string>;
  // Walkable tiles of the waiting area, the library and the corridors with no seat on them, and their tile keys.
  spots: readonly Tile[];
  open: ReadonlySet<number>;
}

const FACINGS: readonly Facing8[] = MOVES.map((m) => m.facing);
const placeTile = (place: Place): Tile => ("seat" in place ? place.seat : place.spot);
const sameTile = (a: Tile, b: Tile) => a.tx === b.tx && a.ty === b.ty;
const spotId = (t: Tile) => `spot:${t.tx}:${t.ty}`;
// Whether `keep` has the seat or the spot.
const inRoom = (keep: IsoLayout, place: Place) =>
  "seat" in place ? place.seat.index < keep.zones[place.seat.zone].slots.length : keep.walkable.has(tileKey(place.spot.tx, place.spot.ty));
// Steps between two tiles with nothing in the way: diagonals count as one.
const tilesApart = (a: Tile, b: Tile) => Math.max(Math.abs(a.tx - b.tx), Math.abs(a.ty - b.ty));

function openSpots(layout: IsoLayout, keep: IsoLayout): Tile[] {
  const seats = new Set<number>();
  for (const zone of Object.values(layout.zones)) for (const slot of zone.slots) if (slot.seated) seats.add(tileKey(slot.tx, slot.ty));
  const zones = Object.values(keep.zones);
  const spots: Tile[] = [];
  for (const key of keep.walkable) {
    if (seats.has(key)) continue;
    const tile = tileOfKey(key);
    // The floor outside every zone is the corridors. Desks, whiteboards and the arcade are left alone: an agent
    // standing there would look like it is working, planning or idle.
    const zone = zoneAt(zones, tile.tx, tile.ty);
    if (!zone || zone.id === "waiting" || zone.id === "library") spots.push(tile);
  }
  return spots.sort((a, b) => a.tx - b.tx || a.ty - b.ty);
}

// The stools a walk into or out of the waiting area has to cross. With every stool's tile closed, they are the ones
// beside the floor that can still be reached from outside the area. None when all of the area's floor can be
// reached that way.
function entranceStools(layout: IsoLayout, nav: NavGrid): Set<string> {
  const { tx, ty, w, d, slots } = layout.zones.waiting;
  const stools = new Map(slots.map((s) => [tileKey(s.tx, s.ty), s.key]));
  const reached = new Set<number>();
  for (const key of layout.walkable) {
    const tile = tileOfKey(key);
    if (tile.tx < tx || tile.tx >= tx + w || tile.ty < ty || tile.ty >= ty + d) reached.add(key);
  }
  const beside = new Set<string>();
  const queue = [...reached].map(tileOfKey);
  for (let tile = queue.pop(); tile; tile = queue.pop()) {
    for (const { dx, dy } of MOVES) {
      if (!canMove(nav, tile.tx, tile.ty, dx, dy)) continue;
      const key = tileKey(tile.tx + dx, tile.ty + dy);
      const stool = stools.get(key);
      if (stool) beside.add(stool);
      else if (!reached.has(key)) {
        reached.add(key);
        queue.push({ tx: tile.tx + dx, ty: tile.ty + dy });
      }
    }
  }
  for (const key of layout.walkable) if (!reached.has(key) && !stools.has(key)) return beside;
  return new Set();
}

/** Decides where each waiting agent of one scene sits and wanders. `random` returns numbers in [0, 1), like Math.random. */
export class Waiting {
  private readonly states = new Map<string, State>();
  // The ids of the seats and spots that are held. Made when an agent sets off for one, and given up when it leaves.
  private readonly claims = new Set<string>();
  private room?: Room;
  private targets: ReadonlyMap<string, MotionTarget> = new Map();
  private clock = 0;
  private last?: number;
  private quietUntil = 0;
  private nextStart = 0;

  constructor(private readonly random: () => number) {}

  /** Move the clock to `input.now`, let agents arrive, get up and move on, and return everyone's target. */
  update(input: WaitingInput): WaitingResult {
    if (this.last !== undefined && input.running) this.clock += Math.min(Math.max(0, input.now - this.last), WAITING.maxStepMs);
    this.last = input.now;
    if (input.reducedMotion) {
      // sceneTargets seats a waiting agent it has no target for on its own stool.
      const changed = this.states.size > 0;
      this.states.clear();
      this.claims.clear();
      this.room = undefined;
      if (changed) this.targets = new Map();
      return { targets: this.targets, changed };
    }
    const before = this.room;
    const room = this.roomFor(input.layout, input.keep, input.nav);
    let changed = room !== before;

    const present = new Set(input.waiting.map((w) => w.key));
    for (const state of [...this.states.values()]) {
      if (present.has(state.key)) continue;
      this.claims.delete(state.place.id);
      this.states.delete(state.key);
      changed = true;
    }
    // A seat a researcher was given, a seat or spot in a part of the room that is going away, or a spot where a room
    // that grew has a seat now: leave at once.
    for (const state of this.states.values()) {
      if (!this.offers(room, input.readers, state.place) && this.toSeat(state, room, input)) changed = true;
    }
    // Starting to wait: to its own stool while that is free and not in an entrance, else to a free seat near where
    // it is. The agents that take their own stool come first, so that no other agent is given it.
    const fresh = input.waiting.filter((w) => !this.states.has(w.key));
    const sit = (waiter: Waiter, seat: IsoSlot | undefined) => {
      if (!seat) return;
      this.states.set(waiter.key, { key: waiter.key, place: { id: seat.key, seat }, phase: "walking", until: 0, round: false, left: 0 });
      this.claims.add(seat.key);
      changed = true;
    };
    for (const waiter of fresh) {
      const own: IsoSlot | undefined = room.stools[waiter.home];
      if (own && !this.claims.has(own.key) && !room.entrances.has(own.key)) sit(waiter, own);
    }
    for (const waiter of fresh) {
      if (this.states.has(waiter.key)) continue;
      sit(waiter, this.freeSeat(room, input.readers, input.route(waiter.key)?.tiles[0] ?? room.stools[waiter.home] ?? room.stools[0]));
    }

    // Rounds start from `quietUntil` for `openMs`.
    const openUntil = this.quietUntil + WAITING.openMs;
    const closing = this.clock >= openUntil;
    for (const state of this.states.values()) {
      if (state.phase === "walking") {
        const at = input.route(state.key);
        if (!at?.settled || !sameTile(at.tiles[0], placeTile(state.place))) continue;
        if ("seat" in state.place) {
          state.phase = "seated";
          state.round = false;
          state.until = this.clock + this.between(WAITING.sitMs);
        } else {
          state.phase = "paused";
          state.until = this.clock + this.between(WAITING.pauseMs);
        }
      } else if (state.phase === "paused" && this.clock >= state.until) {
        const spot = state.left > 0 && !closing ? this.freeSpot(state, room, input) : undefined;
        if (spot) {
          state.left--;
          this.move(state, spot);
          changed = true;
        } else if (this.toSeat(state, room, input)) {
          changed = true;
        }
      }
    }

    const all = [...this.states.values()];
    if (closing && !all.some((s) => s.round)) this.quietUntil = this.clock + WAITING.quietMs;
    // One start per update at most, and only while fewer than the limit are out of their seats. Sitting down after a
    // status change, or after giving a seat up, is never held back and counts towards that number. While the timers
    // stand still nobody gets up, also not one whose time was up and who was only held back by that number.
    const open = input.running && this.clock >= this.quietUntil && this.clock < openUntil && this.clock >= this.nextStart;
    if (open && all.filter((s) => s.phase !== "seated").length < WAITING.maxOut) {
      const due = all.filter((s) => s.phase === "seated" && this.clock >= s.until);
      if (due.length > 0) {
        const state = this.pick(due);
        const spot = this.freeSpot(state, room, input);
        if (spot) {
          state.round = true;
          state.left = Math.min(WAITING.spots[1], Math.floor(this.between([WAITING.spots[0], WAITING.spots[1] + 1]))) - 1;
          this.move(state, spot);
          this.nextStart = this.clock + this.between(WAITING.startGapMs);
          changed = true;
        } else {
          // No open spot within reach of this seat: sit on.
          state.until = this.clock + this.between(WAITING.sitMs);
        }
      }
    }

    if (changed) {
      const targets = new Map<string, MotionTarget>();
      for (const { key, place } of this.states.values()) {
        targets.set(key, "seat" in place ? seatTarget(key, place.seat, room.props.get(place.seat.prop ?? ""), true) : spotTarget(key, place.spot));
      }
      this.targets = targets;
    }
    return { targets: this.targets, changed };
  }

  /** True when every seat and spot a waiting agent holds is also in `keep`. */
  within(keep: IsoLayout): boolean {
    for (const { place } of this.states.values()) if (!inRoom(keep, place)) return false;
    return true;
  }

  /** Each waiting agent's place and what it is doing there, for tests and diagnostics. */
  snapshot(): { key: string; place: string; phase: State["phase"]; round: boolean }[] {
    return [...this.states.values()].map((s) => ({ key: s.key, place: s.place.id, phase: s.phase, round: s.round }));
  }

  private roomFor(layout: IsoLayout, keep: IsoLayout, nav: NavGrid): Room {
    if (this.room?.layout !== layout || this.room.keep !== keep) {
      const spots = openSpots(layout, keep);
      this.room = {
        layout,
        keep,
        props: new Map(layout.props.map((p) => [p.id, p])),
        stools: keep.zones.waiting.slots,
        librarySeats: keep.zones.library.slots,
        entrances: entranceStools(layout, nav),
        spots,
        open: new Set(spots.map((t) => tileKey(t.tx, t.ty))),
      };
    }
    return this.room;
  }

  // Whether the room still has `place` for a waiting agent.
  private offers(room: Room, readers: ReadonlySet<number>, place: Place): boolean {
    if ("spot" in place) return room.open.has(tileKey(place.spot.tx, place.spot.ty));
    return inRoom(room.keep, place) && !(place.seat.zone === "library" && readers.has(place.seat.index));
  }

  // A free seat, picked among the few nearest `from`, and a stool in an entrance only when no other seat is free.
  // Undefined when every seat is held: only with more waiting agents than the room has seats, which the layout
  // does not build.
  private freeSeat(room: Room, readers: ReadonlySet<number>, from: Tile): IsoSlot | undefined {
    const free = [...room.stools, ...room.librarySeats.filter((s) => !readers.has(s.index))].filter((s) => !this.claims.has(s.key));
    if (free.length === 0) return undefined;
    const inside = free.filter((s) => !room.entrances.has(s.key));
    const near = (inside.length > 0 ? inside : free)
      .map((seat) => ({ seat, apart: tilesApart(seat, from) }))
      .sort((a, b) => a.apart - b.apart || (a.seat.key < b.seat.key ? -1 : 1))
      .slice(0, WAITING.nearSeats);
    return this.pick(near).seat;
  }

  // An open spot nobody holds, a short walk from where the agent is.
  private freeSpot(state: State, room: Room, input: WaitingInput): Place | undefined {
    const from = placeTile(state.place);
    const near = room.spots.filter((t) => !sameTile(t, from) && tilesApart(t, from) <= WAITING.hopTiles && !this.claims.has(spotId(t)));
    for (let tries = 0; tries < 6 && near.length > 0; tries++) {
      const [tile] = near.splice(Math.min(near.length - 1, Math.floor(this.random() * near.length)), 1);
      const path = findPath(input.nav, from, tile);
      if (path && path.length <= WAITING.hopSteps) return { id: spotId(tile), spot: { ...tile, facing: this.pick(FACINGS) } };
    }
    return undefined;
  }

  // Sends the agent to a free seat near where it is. False when there is none: it stays where it is.
  private toSeat(state: State, room: Room, input: WaitingInput): boolean {
    const from = input.route(state.key)?.tiles[0] ?? placeTile(state.place);
    const seat = this.freeSeat(room, input.readers, from);
    if (!seat) return false;
    state.left = 0;
    this.move(state, { id: seat.key, seat });
    return true;
  }

  private move(state: State, place: Place): void {
    this.claims.delete(state.place.id);
    this.claims.add(place.id);
    state.place = place;
    state.phase = "walking";
  }

  private between([lo, hi]: readonly [number, number]): number {
    return lo + this.random() * (hi - lo);
  }

  private pick<T>(from: readonly T[]): T {
    return from[Math.min(from.length - 1, Math.floor(this.random() * from.length))];
  }
}

/** The waiting agents of a roster, and the library seats its researchers have: a researcher's seat is its own index. */
export function waitersAndReaders(agents: readonly PlacedAgent[]): { waiters: readonly Waiter[]; readers: ReadonlySet<number> } {
  return { waiters: agents.filter((a) => a.zone === "waiting"), readers: new Set(agents.filter((a) => a.zone === "library").map((a) => a.home)) };
}

export interface SceneStep extends Omit<WaitingInput, "waiting" | "route"> {
  agents: readonly PlacedAgent[];
  waiters: readonly Waiter[];
  // Give every agent its place whether or not a waiting agent moved: after a new roster or layout.
  always: boolean;
  // Who holds which spot at each whiteboard, from the last step.
  crew: BoardCrew;
}

/**
 * One step of a scene: lets the waiting agents arrive, get up and move on, and gives every agent its place.
 * `targets` is set when the places were given out, and `shrink` when the room can be drawn as `keep`: every seat and
 * spot in use, the tile each agent is on and the rest of its walk are in the smaller room.
 */
export function settleScene(waiting: Waiting, motion: IsoMotion, step: SceneStep): { crew: BoardCrew; targets?: readonly MotionTarget[]; shrink: boolean } {
  const { agents, waiters, always, layout, keep, nav } = step;
  const moved = waiting.update({ ...step, waiting: waiters, route: (key) => motion.route(key) });
  let { crew } = step;
  let targets: readonly MotionTarget[] | undefined;
  if (always || moved.changed) {
    ({ targets, crew } = sceneTargets(agents, layout, crew, moved.targets));
    motion.update(targets, nav, step.now, step.reducedMotion);
  }
  return { crew, targets, shrink: layout !== keep && waiting.within(keep) && motion.within(keep.walkable) };
}
