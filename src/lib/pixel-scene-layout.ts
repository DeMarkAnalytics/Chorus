// Pure layout for the pixel workspace scene: zones, slot coordinates and
// stable per-agent slot assignment. Coordinates are logical scene pixels.

import type { AgentActivity } from "@/lib/agent-activity";

export type ZoneId = "workstation" | "waiting" | "library" | "whiteboard" | "arcade";

export interface SlotPoint {
  // Bottom-centre of the character (its feet).
  x: number;
  y: number;
  seated: boolean;
}

export interface Zone {
  id: ZoneId;
  slots: SlotPoint[];
  labelChars: number;
}

export const SCENE_W = 512;
export const SCENE_H = 352;
export const TOP_BAR_H = 16;
export const AISLE_X = 275;
export const ROOM_DIVIDERS = [131, 227];
export const CHAR_W = 12;
export const CHAR_H = 18;
// Every zone has this many slots, so any split of this many agents fits.
export const SCENE_CAPACITY = 20;

export const ACTIVITY_ZONE: Record<AgentActivity, ZoneId> = {
  working: "workstation",
  waiting: "waiting",
  researching: "library",
  planning: "whiteboard",
  idle: "arcade",
};

// Workstation grid: 4 columns x 5 rows of 64px cells on the left half.
const DESK_COLS = 4;
const DESK_CELL = 64;
const DESK_ORIGIN = { x: 8, y: 24 };

export function deskCell(i: number): { x: number; y: number } {
  return {
    x: DESK_ORIGIN.x + (i % DESK_COLS) * DESK_CELL,
    y: DESK_ORIGIN.y + Math.floor(i / DESK_COLS) * DESK_CELL,
  };
}

export const LIBRARY_ROWS = [76, 112];
export const LIBRARY_X0 = 292;
export const WHITEBOARDS = [{ x: 288 }, { x: 400 }];
const WHITEBOARD_ROWS = [172, 208];
export const ARCADE_ROWS = [{ cabinetY: 228, feetY: 276 }, { cabinetY: 296, feetY: 330 }];
export const ARCADE_X0 = 286;
export const ARCADE_PITCH = 22;
export const ARCADE_PER_ROW = SCENE_CAPACITY / ARCADE_ROWS.length;
// Name labels: 5px monospace measures 3.01px per Latin glyph in Chrome (2026-12-08); 3.1 leaves slack.
const LABEL_CHAR_W = 3.1;
const LABEL_H = 7;
export const LABEL_GAP = 19;

function range(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i);
}

function buildZones(): Record<ZoneId, Zone> {
  const workstation = range(SCENE_CAPACITY).map((i) => {
    const c = deskCell(i);
    return { x: c.x + 20, y: c.y + 50, seated: true };
  });
  // Each waiting spot sits beside the same-index workstation.
  const waiting = workstation.map((s) => ({ x: s.x + 28, y: s.y, seated: false }));
  const library = range(SCENE_CAPACITY).map((i) => ({
    x: LIBRARY_X0 + (i % 10) * 20,
    y: LIBRARY_ROWS[Math.floor(i / 10)],
    seated: true,
  }));
  const whiteboard = range(SCENE_CAPACITY).map((i) => {
    const board = WHITEBOARDS[Math.floor(i / 10)];
    const k = i % 10;
    return { x: board.x + 10 + (k % 5) * 20, y: WHITEBOARD_ROWS[Math.floor(k / 5)], seated: false };
  });
  const arcade = range(SCENE_CAPACITY).map((i) => ({
    x: ARCADE_X0 + (i % ARCADE_PER_ROW) * ARCADE_PITCH + 7,
    y: ARCADE_ROWS[Math.floor(i / ARCADE_PER_ROW)].feetY,
    seated: false,
  }));
  return {
    workstation: { id: "workstation", slots: workstation, labelChars: 10 },
    waiting: { id: "waiting", slots: waiting, labelChars: 10 },
    library: { id: "library", slots: library, labelChars: 5 },
    whiteboard: { id: "whiteboard", slots: whiteboard, labelChars: 5 },
    arcade: { id: "arcade", slots: arcade, labelChars: 5 },
  };
}

export const ZONES: Readonly<Record<ZoneId, Zone>> = buildZones();

// FNV-1a: a cheap, deterministic string hash for preferred slots and colours.
export function hashKey(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Give each online agent a home index in [0, capacity). An agent keeps its
 * previous index while online; new agents take hash-preferred, then next-free.
 * Agents absent from `agentKeys` (offline) drop out and free their index.
 * Agents beyond capacity get no index.
 */
export function assignHomeSlots(
  agentKeys: readonly string[],
  previous: ReadonlyMap<string, number> = new Map(),
  capacity: number = SCENE_CAPACITY,
): Map<string, number> {
  const online = [...new Set(agentKeys)];
  const homes = new Map<string, number>();
  const taken = new Set<number>();
  for (const key of online) {
    const prev = previous.get(key);
    if (prev !== undefined && prev >= 0 && prev < capacity && !taken.has(prev)) {
      homes.set(key, prev);
      taken.add(prev);
    }
  }
  const newcomers = online.filter((k) => !homes.has(k)).sort();
  for (const key of newcomers) {
    if (taken.size >= capacity) break;
    let idx = hashKey(key) % capacity;
    while (taken.has(idx)) idx = (idx + 1) % capacity;
    homes.set(key, idx);
    taken.add(idx);
  }
  return homes;
}

export interface SceneAgent {
  key: string;
  name: string;
  activity: AgentActivity;
}

export interface PlacedAgent extends SceneAgent {
  zone: ZoneId;
  home: number;
  slot: SlotPoint;
}

/**
 * Place agents with a home index into the slot of their activity's zone,
 * sorted back to front (by y, then x) for drawing.
 */
export function placeAgents<T extends SceneAgent>(
  agents: readonly T[],
  homes: ReadonlyMap<string, number>,
): (T & PlacedAgent)[] {
  const placed: (T & PlacedAgent)[] = [];
  for (const agent of agents) {
    const home = homes.get(agent.key);
    if (home === undefined) continue;
    const zone = ACTIVITY_ZONE[agent.activity];
    placed.push({ ...agent, zone, home, slot: ZONES[zone].slots[home] });
  }
  return placed.sort((a, b) => a.slot.y - b.slot.y || a.slot.x - b.slot.x);
}

/** The character's bounding box for a slot. */
export function slotRect(s: SlotPoint): { x: number; y: number; w: number; h: number } {
  return { x: s.x - CHAR_W / 2, y: s.y - CHAR_H, w: CHAR_W, h: CHAR_H };
}

/** The widest name label a zone's slot can carry. */
export function labelRect(s: SlotPoint, labelChars: number): { x: number; y: number; w: number; h: number } {
  const w = labelChars * LABEL_CHAR_W + 2;
  return { x: s.x - w / 2, y: s.y - LABEL_GAP - LABEL_H + 1, w, h: LABEL_H };
}
