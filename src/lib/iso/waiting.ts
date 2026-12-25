// Waiting agents (PRD FR-6 to FR-11, NFR-1): each sits for a while, walks to a few open spots with a pause at each,
// then sits again, on a stool or in a library seat that no researcher has. Nothing here reads a clock or
// Math.random: the caller passes the time and a random source, and gets back the targets IsoMotion walks the agents to.

import type { IsoLayout, IsoProp, IsoSlot, IsoSpot, IsoZone } from "@/lib/iso/layout";
import type { MotionTarget } from "@/lib/iso/motion";
import { MOVES, findPath, tileKey, type Facing8, type NavGrid, type Tile } from "@/lib/iso/path";
import { seatTarget, spotTarget } from "@/lib/iso/targets";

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
  // Walkable tiles of the waiting area, the library and the corridors with no seat on them.
  spots: readonly Tile[];
}

const FACINGS: readonly Facing8[] = MOVES.map((m) => m.facing);
const placeTile = (place: Place): Tile => ("seat" in place ? place.seat : place.spot);
const sameTile = (a: Tile, b: Tile) => a.tx === b.tx && a.ty === b.ty;
const inZone = (zone: IsoZone, t: Tile) => t.tx >= zone.tx && t.tx < zone.tx + zone.w && t.ty >= zone.ty && t.ty < zone.ty + zone.d;
// Steps between two tiles with nothing in the way: diagonals count as one.
const tilesApart = (a: Tile, b: Tile) => Math.max(Math.abs(a.tx - b.tx), Math.abs(a.ty - b.ty));

function openSpots(layout: IsoLayout, keep: IsoLayout): Tile[] {
  const seats = new Set<number>();
  for (const zone of Object.values(layout.zones)) for (const slot of zone.slots) if (slot.seated) seats.add(tileKey(slot.tx, slot.ty));
  const zones = Object.values(keep.zones);
  const spots: Tile[] = [];
  for (const key of keep.walkable) {
    if (seats.has(key)) continue;
    const tile = { tx: Math.floor(key / 65536), ty: key % 65536 };
    // The floor outside every zone is the corridors. Desks, whiteboards and the arcade are left alone: an agent
    // standing there would look like it is working, planning or idle.
    const zone = zones.find((z) => inZone(z, tile));
    if (!zone || zone.id === "waiting" || zone.id === "library") spots.push(tile);
  }
  return spots.sort((a, b) => a.tx - b.tx || a.ty - b.ty);
}

/** Decides where each waiting agent of one scene sits and wanders. `random` returns numbers in [0, 1), like Math.random. */
export class Waiting {
  private readonly states = new Map<string, State>();
  // Who holds each seat and spot, by place id. Made when an agent sets off for it, and given up when it leaves.
  private readonly claims = new Map<string, string>();
  private room?: Room;
  private targets: ReadonlyMap<string, MotionTarget> = new Map();
  private clock = 0;
  private last?: number;
  private openUntil: number = WAITING.openMs;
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
    let changed = this.room?.layout !== input.layout || this.room.keep !== input.keep;
    const room = this.roomFor(input.layout, input.keep);

    const present = new Set(input.waiting.map((w) => w.key));
    for (const state of [...this.states.values()]) {
      if (present.has(state.key)) continue;
      this.claims.delete(state.place.id);
      this.states.delete(state.key);
      changed = true;
    }
    // A seat a researcher was given, or a seat or spot in a part of the room that is going away: leave at once.
    for (const state of this.states.values()) {
      if (this.offers(room, input.readers, state.place)) continue;
      this.toSeat(state, room, input);
      changed = true;
    }
    for (const waiter of input.waiting) {
      if (this.states.has(waiter.key)) continue;
      // Starting to wait: to its own stool while that is free, else to a free seat near where it is.
      const own: IsoSlot | undefined = room.stools[waiter.home];
      const from = input.route(waiter.key)?.tiles[0] ?? own ?? room.stools[0];
      const seat = own && !this.claims.has(own.key) ? own : this.freeSeat(room, input.readers, from);
      if (!seat) continue;
      this.states.set(waiter.key, { key: waiter.key, place: { id: seat.key, seat }, phase: "walking", until: 0, round: false, left: 0 });
      this.claims.set(seat.key, waiter.key);
      changed = true;
    }

    const closing = this.clock >= this.openUntil;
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
        } else {
          this.toSeat(state, room, input);
        }
        changed = true;
      }
    }

    const all = [...this.states.values()];
    if (closing && !all.some((s) => s.round)) {
      this.quietUntil = this.clock + WAITING.quietMs;
      this.openUntil = this.quietUntil + WAITING.openMs;
    }
    // One start per update at most, and only while fewer than the limit are out of their seats. Sitting down after a
    // status change, or after giving a seat up, is never held back and counts towards that number. While the timers
    // stand still nobody gets up, also not one whose time was up and who was only held back by that number.
    const open = input.running && this.clock >= this.quietUntil && this.clock < this.openUntil && this.clock >= this.nextStart;
    if (open && all.filter((s) => s.phase !== "seated").length < WAITING.maxOut) {
      const due = all.filter((s) => s.phase === "seated" && this.clock >= s.until);
      if (due.length > 0) {
        const state = this.pick(due);
        const spot = this.freeSpot(state, room, input);
        if (spot) {
          state.round = true;
          state.left = Math.floor(this.between([WAITING.spots[0], WAITING.spots[1] + 1])) - 1;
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
    for (const { place } of this.states.values()) {
      if ("seat" in place ? place.seat.index >= keep.zones[place.seat.zone].slots.length : !keep.walkable.has(tileKey(place.spot.tx, place.spot.ty))) return false;
    }
    return true;
  }

  /** Each waiting agent's place and what it is doing there, for tests and diagnostics. */
  snapshot(): { key: string; place: string; phase: State["phase"]; round: boolean }[] {
    return [...this.states.values()].map((s) => ({ key: s.key, place: s.place.id, phase: s.phase, round: s.round }));
  }

  private roomFor(layout: IsoLayout, keep: IsoLayout): Room {
    if (this.room?.layout !== layout || this.room.keep !== keep) {
      this.room = {
        layout,
        keep,
        props: new Map(layout.props.map((p) => [p.id, p])),
        stools: keep.zones.waiting.slots,
        librarySeats: keep.zones.library.slots,
        spots: openSpots(layout, keep),
      };
    }
    return this.room;
  }

  // Whether the room still has `place` for a waiting agent.
  private offers(room: Room, readers: ReadonlySet<number>, place: Place): boolean {
    if ("spot" in place) return room.keep.walkable.has(tileKey(place.spot.tx, place.spot.ty));
    const { zone, index } = place.seat;
    return zone === "library" ? index < room.librarySeats.length && !readers.has(index) : index < room.stools.length;
  }

  // A free seat, picked among the few nearest `from`. There are at least as many stools as agents, so one is free.
  private freeSeat(room: Room, readers: ReadonlySet<number>, from: Tile): IsoSlot | undefined {
    const free = [...room.stools, ...room.librarySeats.filter((s) => !readers.has(s.index))].filter((s) => !this.claims.has(s.key));
    if (free.length === 0) return undefined;
    const near = free
      .map((seat) => ({ seat, apart: tilesApart(seat, from) }))
      .sort((a, b) => a.apart - b.apart || (a.seat.key < b.seat.key ? -1 : 1))
      .slice(0, WAITING.nearSeats);
    return this.pick(near).seat;
  }

  // An open spot nobody holds, a short walk from where the agent is.
  private freeSpot(state: State, room: Room, input: WaitingInput): Place | undefined {
    const from = placeTile(state.place);
    const near = room.spots.filter((t) => !sameTile(t, from) && tilesApart(t, from) <= WAITING.hopTiles && !this.claims.has(`spot:${t.tx}:${t.ty}`));
    for (let tries = 0; tries < 6 && near.length > 0; tries++) {
      const [tile] = near.splice(Math.floor(this.random() * near.length), 1);
      const path = findPath(input.nav, from, tile);
      if (path && path.length <= WAITING.hopSteps) return { id: `spot:${tile.tx}:${tile.ty}`, spot: { ...tile, facing: this.pick(FACINGS) } };
    }
    return undefined;
  }

  private toSeat(state: State, room: Room, input: WaitingInput): void {
    const from = input.route(state.key)?.tiles[0] ?? placeTile(state.place);
    const seat = this.freeSeat(room, input.readers, from);
    if (!seat) return;
    state.left = 0;
    this.move(state, { id: seat.key, seat });
  }

  private move(state: State, place: Place): void {
    this.claims.delete(state.place.id);
    this.claims.set(place.id, state.key);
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
