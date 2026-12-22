// Placeholder art: blocks and shapes drawn in code, sized from the art-direction table so Meshy sprites swap in 1:1.
// Like the baked sprites they carry no contact shadow: the scene draws it (drawContactShadow).

import { DEFAULT_CAMERA, PX_PER_M, type Camera } from "@/lib/iso/projection";
import { CHARCOAL, parseHex, shade, type Rgb } from "@/lib/iso/assets/color";
import { drawPrism, type Prism } from "@/lib/iso/assets/draw";
import { Lru } from "@/lib/iso/assets/lru";
import { clipGraphemes } from "@/lib/iso/assets/text";
import { MOVES, type Facing8 } from "@/lib/iso/path";
import type { AssetOptions, AssetProvider, CanvasFactory, Facing, Sprite } from "@/lib/iso/assets/types";

// Frame classes from assets/iso/props/art-direction.json (style.frames), at DPR 1.
const FRAMES = {
  S: { w: 256, h: 256, anchorY: 190 },
  T: { w: 256, h: 448, anchorY: 384 },
  X: { w: 384, h: 512, anchorY: 416 },
  R: { w: 512, h: 256, anchorY: 128 },
} as const;
type FrameClass = keyof typeof FRAMES;

const C = {
  oak: [0xc9, 0x9a, 0x66],
  walnut: [0x8a, 0x5a, 0x3b],
  cream: [0xef, 0xe6, 0xd4],
  carpet: [0xa3, 0x9e, 0x93],
  charcoal: CHARCOAL,
  teal: [0x3f, 0x8f, 0x8a],
  coral: [0xd0, 0x70, 0x5a],
  mustard: [0xd9, 0xa4, 0x41],
  leaf: [0x5f, 0x9a, 0x5a],
  screen: [0x22, 0x40, 0x3e],
  paleBlue: [0xa9, 0xcf, 0xe0],
} satisfies Record<string, Rgb>;

interface Spec {
  frame: FrameClass;
  // Boxes in metres around the base centre, with w along gx and d along gy at facing 0.
  boxes: (rot: number) => Prism[];
}

const box = (cx: number, cy: number, w: number, d: number, z0: number, z1: number, colour: Rgb, rot = 0): Prism => ({ cx, cy, w, d, z0, z1, colour, rot });

/** Rotate an offset (x, y) in the prop's own frame by `rot` about the base centre. */
function at(rot: number, x: number, y: number) {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  return { x: x * c - y * s, y: x * s + y * c };
}

// Placeholder front is +gy at facing 0, the side a seated agent faces the desk from; see `prop` for how a facing turns it.
function part(rot: number, x: number, y: number, w: number, d: number, z0: number, z1: number, colour: Rgb): Prism {
  const o = at(rot, x, y);
  return box(o.x, o.y, w, d, z0, z1, colour, rot);
}

/** Quarter-step DPR in (0, 4], rounded up so a sprite is never blurrier than asked; bad values are 1. Bounds the cache across zoom steps. */
export function snapDpr(dpr: number): number {
  return Number.isFinite(dpr) && dpr > 0 ? Math.min(4, Math.ceil(dpr * 4) / 4) : 1;
}

const GENERIC = "generic";

// Bookshelf: a frame with eight stacks of block books on its open front, two per shelf from the floor up (null leaves a gap).
const SHELF_STACKS = [
  [0.12, 0.5],
  [0.12, 0.44],
  [0.62, 0.94],
  [0.62, 1],
  [1.12, 1.5],
  [1.12, 1.44],
  [1.6, 1.9],
  [1.6, 1.86],
] as const;
const shelf = (frame: Rgb, books: readonly (Rgb | null)[]): Spec => ({
  frame: "T",
  boxes: (r) => [
    part(r, 0, 0, 1, 0.4, 0, 2, frame),
    ...books.flatMap((colour, i) => (colour ? [part(r, i % 2 ? 0.22 : -0.22, 0.19, 0.4, 0.04, SHELF_STACKS[i][0], SHELF_STACKS[i][1], colour)] : [])),
  ],
});

// Arcade cabinet: a charcoal body with the variant's accent on the side panel, the control deck and the marquee strip.
const cabinet = (accent: Rgb): Spec => ({
  frame: "T",
  boxes: (r) => [
    part(r, 0, 0, 0.7, 0.8, 0, 1.2, C.charcoal),
    part(r, 0.36, 0, 0.03, 0.8, 0, 1.2, accent),
    part(r, 0, 0.05, 0.7, 0.5, 1.2, 1.8, C.charcoal),
    part(r, 0.36, 0.05, 0.03, 0.5, 1.2, 1.8, accent),
    part(r, 0, 0.46, 0.7, 0.14, 0.9, 1, accent),
    part(r, 0, 0.31, 0.56, 0.03, 1.26, 1.6, C.screen),
    part(r, 0, 0.31, 0.7, 0.03, 1.64, 1.8, accent),
  ],
});

const SPECS: Record<string, Spec> = {
  [GENERIC]: { frame: "T", boxes: (r) => [part(r, 0, 0, 0.6, 0.6, 0, 0.8, C.carpet)] },
  desk: {
    frame: "T",
    boxes: (r) => [
      part(r, -0.5, 0, 0.06, 0.6, 0, 0.7, C.charcoal),
      part(r, 0.5, 0, 0.06, 0.6, 0, 0.7, C.charcoal),
      part(r, 0, 0, 1.2, 0.7, 0.7, 0.75, C.oak),
      part(r, 0, -0.2, 0.5, 0.05, 0.75, 1.1, C.screen),
    ],
  },
  chair: {
    frame: "T",
    boxes: (r) => [
      part(r, 0, 0, 0.1, 0.1, 0, 0.4, C.charcoal),
      part(r, 0, 0, 0.55, 0.55, 0.4, 0.5, C.teal),
      part(r, 0, -0.25, 0.55, 0.08, 0.5, 1, C.teal),
    ],
  },
  wait: { frame: "S", boxes: (r) => [part(r, 0, 0, 0.5, 0.5, 0, 0.45, C.coral)] },
  shelf: shelf(C.walnut, [C.teal, C.mustard, C.coral, C.teal, C.mustard, C.coral, C.teal, C.cream]),
  // Half-filled: the right-hand stacks are missing.
  "shelf-b": shelf(C.walnut, [C.teal, null, C.mustard, C.teal, C.teal, null, C.mustard, null]),
  "shelf-c": shelf(C.oak, [C.coral, C.mustard, C.mustard, C.coral, C.coral, C.mustard, C.mustard, C.coral]),
  libseat: {
    frame: "T",
    boxes: (r) => [part(r, 0, 0, 0.8, 0.8, 0, 0.45, C.mustard), part(r, 0, -0.34, 0.8, 0.12, 0.45, 0.9, C.mustard)],
  },
  // Beanbag: low, with a soft hump for a back.
  "libseat-b": {
    frame: "T",
    boxes: (r) => [part(r, 0, 0, 0.8, 0.8, 0, 0.35, C.teal), part(r, 0, -0.22, 0.7, 0.36, 0.35, 0.6, C.teal)],
  },
  board: {
    frame: "X",
    // Wall-mounted (board-b): walnut back plate, cream surface, oak tray. The layout puts its base against the wall.
    boxes: (r) => [
      part(r, 0, 0, 2, 0.04, 0.72, 1.98, C.walnut),
      part(r, 0, 0.04, 1.76, 0.04, 0.86, 1.86, C.cream),
      part(r, 0, 0.1, 1.5, 0.12, 0.74, 0.8, C.oak),
    ],
  },
  arcade: cabinet(C.teal),
  "arcade-b": cabinet(C.coral),
  "arcade-c": cabinet(C.mustard),
  plant: { frame: "T", boxes: (r) => [part(r, 0, 0, 0.35, 0.35, 0, 0.4, C.coral), part(r, 0, 0, 0.5, 0.5, 0.4, 1.2, C.leaf)] },
  rug: { frame: "R", boxes: (r) => [part(r, 0, 0, 1.5, 2, 0, 0.02, C.cream), part(r, 0, 0, 1.3, 1.8, 0.02, 0.025, C.teal)] },
  lamp: { frame: "T", boxes: (r) => [part(r, 0, 0, 0.1, 0.1, 0, 1.4, C.charcoal), part(r, 0, 0, 0.4, 0.4, 1.4, 1.6, C.mustard)] },
  // Wall-mounted: an oak rim round a cream face. The layout puts its base against the wall.
  clock: { frame: "T", boxes: (r) => [part(r, 0, 0, 0.5, 0.04, 1.55, 2.05, C.oak), part(r, 0, 0.04, 0.38, 0.04, 1.61, 1.99, C.cream)] },
  cooler: { frame: "T", boxes: (r) => [part(r, 0, 0, 0.35, 0.35, 0, 0.9, C.cream), part(r, 0, 0, 0.3, 0.3, 0.9, 1.3, C.paleBlue)] },
  coffee: { frame: "T", boxes: (r) => [part(r, 0, 0, 1, 0.5, 0, 0.85, C.walnut), part(r, -0.2, 0, 0.3, 0.3, 0.85, 1.1, C.charcoal)] },
  "floor-carpet": { frame: "S", boxes: (r) => [part(r, 0, 0, 1, 1, 0, 0.02, C.carpet)] },
  "floor-wood": { frame: "S", boxes: (r) => [part(r, 0, 0, 1, 1, 0, 0.02, C.oak)] },
  "wall-full": { frame: "X", boxes: (r) => [part(r, 0, 0, 1, 0.15, 0, 2.4, C.cream), part(r, 0, 0, 1.02, 0.17, 0, 0.1, C.walnut)] },
  "wall-half": { frame: "T", boxes: (r) => [part(r, 0, 0, 1, 0.15, 0, 1, C.cream), part(r, 0, 0, 1.02, 0.17, 0.95, 1, C.oak)] },
};

// Character: a body block in the agent colour and a head block, framed taller than the S/T prop frames.
const CHAR_FRAME = { w: 192, h: 320, anchorY: 272 };
const SKIN: Rgb = [0xe8, 0xc4, 0xa0];
const DEFAULT_TINT: Rgb = [0xa3, 0x9e, 0x93];

// Heading of each Facing8 as a unit vector in grid metres, from the pathfinder's own move table.
const HEADING = Object.fromEntries(MOVES.map((m) => [m.facing, [m.dx / Math.hypot(m.dx, m.dy), m.dy / Math.hypot(m.dx, m.dy)]])) as Record<Facing8, [number, number]>;

/** Base kind of a variant id (`desk-b` -> `desk`); ids without a variant suffix are returned as they are. */
export function baseAssetId(id: string): string {
  return Object.hasOwn(SPECS, id) ? id : id.replace(/-[a-z]$/, "");
}

export const PLACEHOLDER_ASSET_IDS: readonly string[] = [...Object.keys(SPECS).filter((k) => k !== GENERIC), "character", "nametag"];

// Cache caps: tags are one per label, sprites one per (kind, facing, DPR, tint), so both must be bounded.
const MAX_TAGS = 256;
const MAX_SPRITES = 512;
const MAX_LABEL = 24;

export interface PlaceholderOptions {
  createCanvas?: CanvasFactory;
}

function defaultCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }
  throw new Error("PlaceholderProvider needs a canvas: pass createCanvas outside a browser");
}

export class PlaceholderProvider implements AssetProvider {
  private readonly createCanvas: CanvasFactory;
  private readonly cache = new Lru<Sprite>(MAX_SPRITES);
  private readonly tags = new Lru<Sprite>(MAX_TAGS);
  private measure?: CanvasRenderingContext2D;

  constructor(options: PlaceholderOptions = {}) {
    this.createCanvas = options.createCanvas ?? defaultCanvas;
  }

  get(id: string, facing: Facing, dpr: number, opts: AssetOptions = {}): Sprite {
    const d = snapDpr(dpr);
    const kind = baseAssetId(id);
    if (kind === "nametag") return this.tag(clipGraphemes(opts.label ?? "", MAX_LABEL), d);
    if (kind === "character") {
      const tint = parseHex(opts.tint, DEFAULT_TINT);
      // A prop facing on a character draws as "s" (toward the camera).
      const heading: Facing8 = typeof facing === "string" ? facing : "s";
      return this.cached(`character|${heading}|${d}|${tint}`, () => this.character(heading, d, tint));
    }
    // An id with no placeholder (a manifest prop the art list does not know yet) draws as a generic block, never throws mid-frame.
    const known = Object.hasOwn(SPECS, kind) ? kind : GENERIC;
    // Facings other than the four view angles (a Facing8 on a prop) draw as 0.
    const turns = typeof facing === "number" ? facing / 90 : 0;
    return this.cached(`${known}|${turns}|${d}`, () => this.prop(known, turns, d));
  }

  private cached(key: string, make: () => Sprite): Sprite {
    return this.cache.get(key) ?? this.cache.set(key, make());
  }

  // Tags have their own cache so a burst of labels cannot evict prop and character sprites.
  private tag(label: string, dpr: number): Sprite {
    const key = `${dpr}|${label}`;
    return this.tags.get(key) ?? this.tags.set(key, this.nameTag(label, dpr));
  }

  private surface(w: number, h: number, dpr: number) {
    const canvas = this.createCanvas(Math.round(w * dpr), Math.round(h * dpr));
    const ctx = canvas.getContext("2d") as CanvasRenderingContext2D | null;
    if (!ctx) throw new Error("2D canvas context unavailable");
    return { canvas, ctx };
  }

  // Draw one frame: the bitmap, the camera at this DPR and the base-centre anchor, then the sprite record.
  private frame(f: { w: number; h: number; anchorY: number }, dpr: number, draw: (ctx: CanvasRenderingContext2D, camera: Camera, ox: number, oy: number) => void): Sprite {
    const { canvas, ctx } = this.surface(f.w, f.h, dpr);
    const ox = (f.w / 2) * dpr;
    const oy = f.anchorY * dpr;
    draw(ctx, { ...DEFAULT_CAMERA, pxPerM: PX_PER_M * dpr }, ox, oy);
    return { image: canvas, w: Math.round(f.w * dpr), h: Math.round(f.h * dpr), anchor: { x: ox, y: oy }, dpr, source: "placeholder" };
  }

  private prop(kind: string, turns: number, dpr: number): Sprite {
    const spec = SPECS[kind];
    return this.frame(FRAMES[spec.frame], dpr, (ctx, camera, ox, oy) => {
      // A quarter turn swings the front from +gy towards +gx, as the baked sprites turn (PropFacing); `at` turns the other way.
      for (const p of spec.boxes((-turns * Math.PI) / 2).sort((a, b) => a.z0 - b.z0 || a.cx + a.cy - (b.cx + b.cy))) drawPrism(ctx, p, camera, ox, oy);
    });
  }

  private character(heading: Facing8, dpr: number, tint: Rgb): Sprite {
    return this.frame(CHAR_FRAME, dpr, (ctx, camera, ox, oy) => {
      const [hx, hy] = HEADING[heading];
      const rot = Math.atan2(hy, hx);
      drawPrism(ctx, box(0, 0, 0.4, 0.3, 0, 0.9, tint, rot), camera, ox, oy);
      drawPrism(ctx, box(0, 0, 0.3, 0.3, 0.9, 1.2, SKIN, rot), camera, ox, oy);
      // The visor shows only when the character faces the camera (heading toward larger gx + gy).
      if (hx + hy > 0.01) drawPrism(ctx, box(hx * 0.16, hy * 0.16, 0.04, 0.2, 1.0, 1.1, C.charcoal, rot), camera, ox, oy);
    });
  }

  // The tag's anchor is its bottom centre, so the scene places it above the character's head.
  private nameTag(label: string, dpr: number): Sprite {
    const probe = (this.measure ??= this.surface(1, 1, 1).ctx);
    const font = `600 ${12 * dpr}px sans-serif`;
    probe.font = font;
    const textW = probe.measureText(label || " ").width;
    const w = Math.round(Math.max(24 * dpr, Math.ceil(textW + 12 * dpr)));
    const h = Math.round(20 * dpr);
    const { canvas, ctx } = this.surface(w / dpr, h / dpr, dpr);
    ctx.fillStyle = shade(CHARCOAL, 1);
    ctx.globalAlpha = 0.85;
    ctx.fillRect(0, 0, w, h);
    ctx.globalAlpha = 1;
    ctx.font = font;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#FFFFFF";
    ctx.fillText(label, w / 2, h / 2);
    return { image: canvas, w, h, anchor: { x: w / 2, y: h }, dpr, source: "placeholder" };
  }
}
