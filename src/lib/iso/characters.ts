// Iso agent characters (tech design 7cd376b9, Runtime): which clip an agent plays, which atlas view it faces,
// which frame shows at a time, and the characters.json contract written by scripts/iso-assets/render-characters.mjs.

import type { AgentActivity } from "@/lib/agent-activity";
import { headingFromGrid, type Facing8 } from "@/lib/iso/path";

export const CHARACTER_VIEWS = ["S", "SE", "E", "NE", "N"] as const;
export type CharacterView = (typeof CHARACTER_VIEWS)[number];

export const CLIP_IDS = ["walk", "idle-wait", "type", "read", "write", "play", "sit-wait"] as const;
export type ClipId = (typeof CLIP_IDS)[number];

// The state model is unchanged from proposal 3ee21b0f; each state maps to one clip, and moving between slots walks.
// A place can name another clip for the agent settled in it: a waiting agent on a seat plays "sit-wait".
export const ACTIVITY_CLIP: Record<AgentActivity, ClipId> = {
  working: "type",
  waiting: "idle-wait",
  researching: "read",
  planning: "write",
  idle: "play",
};

export function clipFor(activity: AgentActivity | undefined, walking: boolean): ClipId {
  if (walking) return "walk";
  return activity ? ACTIVITY_CLIP[activity] : "idle-wait";
}

// Height of the top of the head above the floor, in metres, per clip (measured from the atlas frames: standing
// characters reach about 1.75 m, seated ones about 1.4 m). Name tags sit just above it, so they do not bob per frame.
export const CLIP_HEAD_M: Record<ClipId, number> = {
  walk: 1.78,
  "idle-wait": 1.72,
  type: 1.45,
  read: 1.45,
  write: 1.78,
  play: 1.72,
  "sit-wait": 1.38,
};
// Height of the hips above the floor in the seated clips, in metres. The frame below this line is the legs: a place
// that lowers the body onto its seat (`sit`) draws that part shorter and keeps the feet where they are.
export const SEATED_HIP_M = 0.62;
/** The row of the hip line in a character frame anchored at row `anchorY`, drawn at `pxPerM` px per metre of height. */
export const seatedHipRow = (anchorY: number, pxPerM: number): number => Math.round(anchorY - SEATED_HIP_M * pxPerM);
export const CHARACTER_HEAD_M = Math.max(...Object.values(CLIP_HEAD_M));

/**
 * The atlas view that draws a facing, and whether to flip it horizontally about the anchor.
 * SW, W and NW are mirrors of SE, E and NE (characters.json `mirror`).
 */
export function facingView(facing: Facing8): { view: CharacterView; flip: boolean } {
  switch (facing) {
    case "s":
      return { view: "S", flip: false };
    case "se":
      return { view: "SE", flip: false };
    case "e":
      return { view: "E", flip: false };
    case "ne":
      return { view: "NE", flip: false };
    case "n":
      return { view: "N", flip: false };
    case "sw":
      return { view: "SE", flip: true };
    case "w":
      return { view: "E", flip: true };
    case "nw":
      return { view: "NE", flip: true };
  }
}

// The atlas views face along the world tile axes (SE and NE are the +gx and -gy directions, about 26.6° off horizontal
// on screen), so headings are quantized in the grid plane (path.ts headingFromGrid), not on screen.
export { headingFromGrid };

/** Quantize a screen-space walk vector (`atan2(dy, dx)` in CSS px) by unprojecting it onto the floor first. */
export function headingFromScreen(dx: number, dy: number): Facing8 | null {
  // gridToScreen: sx ∝ (gx - gy) cos 45°, sy ∝ (gx + gy) sin 30° sin 45°.
  const diff = dx / Math.SQRT1_2;
  const sum = dy / (0.5 * Math.SQRT1_2);
  return headingFromGrid((sum + diff) / 2, (sum - diff) / 2);
}

export interface CharacterClip {
  fps: number;
  loop: boolean;
  // Top-left of each frame cell in the atlas, per view, in atlas pixels.
  frames: Record<CharacterView, Array<[number, number]>>;
}

export interface CharacterSheet {
  version: 1;
  image: string;
  mask: string;
  frameSize: { w: number; h: number };
  // Floor point under the feet, inside a cell.
  anchor: { x: number; y: number };
  clips: Record<ClipId, CharacterClip>;
}

/** The frame index of `clip` showing `timeMs` after it started; a non-looping clip holds its last frame. */
export function frameAt(clip: CharacterClip, view: CharacterView, timeMs: number): number {
  const n = clip.frames[view].length;
  const t = Number.isFinite(timeMs) ? Math.max(0, timeMs) : 0;
  const i = Math.floor((t * clip.fps) / 1000);
  return clip.loop ? i % n : Math.min(i, n - 1);
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const SAFE_FILE = /^[\w@-][\w@.-]*$/;

/** Validate characters.json; throws on any shape the renderer cannot draw, so a bad sheet falls back as a whole. */
export function parseCharacterSheet(raw: unknown): CharacterSheet {
  if (!isObj(raw) || raw.version !== 1) throw new Error("characters.json: unsupported version");
  const { image, mask, frameSize, anchor, clips } = raw;
  if (typeof image !== "string" || !SAFE_FILE.test(image) || typeof mask !== "string" || !SAFE_FILE.test(mask)) {
    throw new Error("characters.json: bad image or mask");
  }
  if (!isObj(frameSize) || !isNum(frameSize.w) || !isNum(frameSize.h) || frameSize.w <= 0 || frameSize.h <= 0) {
    throw new Error("characters.json: bad frameSize");
  }
  if (!isObj(anchor) || !isNum(anchor.x) || !isNum(anchor.y)) throw new Error("characters.json: bad anchor");
  if (!isObj(clips)) throw new Error("characters.json: bad clips");
  const parsed = {} as Record<ClipId, CharacterClip>;
  for (const id of CLIP_IDS) {
    const c = clips[id];
    if (!isObj(c) || !isNum(c.fps) || c.fps <= 0 || typeof c.loop !== "boolean" || !isObj(c.frames)) {
      throw new Error(`characters.json: bad clip ${id}`);
    }
    const frames = {} as Record<CharacterView, Array<[number, number]>>;
    for (const view of CHARACTER_VIEWS) {
      const list = c.frames[view];
      if (!Array.isArray(list) || list.length === 0 || !list.every((p) => Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1]))) {
        throw new Error(`characters.json: bad frames ${id} ${view}`);
      }
      frames[view] = list.map((p) => [p[0], p[1]] as [number, number]);
    }
    parsed[id] = { fps: c.fps, loop: c.loop, frames };
  }
  return {
    version: 1,
    image,
    mask,
    frameSize: { w: frameSize.w, h: frameSize.h },
    anchor: { x: anchor.x, y: anchor.y },
    clips: parsed,
  };
}
