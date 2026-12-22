// Placeholder art: blocks and shapes drawn in code, sized from the art-direction table so Meshy sprites swap in 1:1.

import { DEFAULT_CAMERA, PX_PER_M, type Camera } from "@/lib/iso/projection";
import { CHARCOAL, parseHex, shade, type Rgb } from "@/lib/iso/assets/color";
import { drawContactShadow, drawPrism, type Prism } from "@/lib/iso/assets/draw";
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
  // Footprint w x d in metres, before the facing rotation.
  fw: number;
  fd: number;
  // Boxes in metres around the base centre, with w along gx and d along gy at facing 0.
  boxes: (rot: number) => Prism[];
  shadow?: boolean;
}

const box = (cx: number, cy: number, w: number, d: number, z0: number, z1: number, colour: Rgb, rot = 0): Prism => ({ cx, cy, w, d, z0, z1, colour, rot });

/** Rotate an offset (x, y) in the prop's own frame by `rot` about the base centre. */
function at(rot: number, x: number, y: number) {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  return { x: x * c - y * s, y: x * s + y * c };
}

// Placeholder front is +gy at facing 0, the side a seated agent faces the desk from; rot turns it 90 degrees a step.
function part(rot: number, x: number, y: number, w: number, d: number, z0: number, z1: number, colour: Rgb): Prism {
  const o = at(rot, x, y);
  return box(o.x, o.y, w, d, z0, z1, colour, rot);
}

const SPECS: Record<string, Spec> = {
  desk: {
    frame: "T",
    fw: 1.2,
    fd: 0.7,
    shadow: true,
    boxes: (r) => [
      part(r, -0.5, 0, 0.06, 0.6, 0, 0.7, C.charcoal),
      part(r, 0.5, 0, 0.06, 0.6, 0, 0.7, C.charcoal),
      part(r, 0, 0, 1.2, 0.7, 0.7, 0.75, C.oak),
      part(r, 0, -0.2, 0.5, 0.05, 0.75, 1.1, C.screen),
    ],
  },
  chair: {
    frame: "T",
    fw: 0.6,
    fd: 0.6,
    shadow: true,
    boxes: (r) => [
      part(r, 0, 0, 0.1, 0.1, 0, 0.4, C.charcoal),
      part(r, 0, 0, 0.55, 0.55, 0.4, 0.5, C.teal),
      part(r, 0, -0.25, 0.55, 0.08, 0.5, 1, C.teal),
    ],
  },
  wait: { frame: "S", fw: 0.5, fd: 0.5, shadow: true, boxes: (r) => [part(r, 0, 0, 0.5, 0.5, 0, 0.45, C.coral)] },
  shelf: {
    frame: "T",
    fw: 1,
    fd: 0.4,
    shadow: true,
    boxes: (r) => [
      part(r, 0, 0, 1, 0.4, 0, 2, C.walnut),
      part(r, 0, 0.02, 0.9, 0.36, 0.5, 0.56, C.oak),
      part(r, 0, 0.02, 0.9, 0.36, 1, 1.06, C.oak),
      part(r, 0, 0.02, 0.9, 0.36, 1.5, 1.56, C.oak),
    ],
  },
  libseat: {
    frame: "T",
    fw: 0.8,
    fd: 0.8,
    shadow: true,
    boxes: (r) => [part(r, 0, 0, 0.8, 0.8, 0, 0.45, C.mustard), part(r, 0, -0.34, 0.8, 0.12, 0.45, 0.9, C.mustard)],
  },
  board: {
    frame: "X",
    fw: 2,
    fd: 0.5,
    shadow: true,
    boxes: (r) => [
      part(r, -0.9, 0, 0.08, 0.4, 0, 1.2, C.charcoal),
      part(r, 0.9, 0, 0.08, 0.4, 0, 1.2, C.charcoal),
      part(r, 0, 0, 1.9, 0.06, 0.8, 1.9, C.cream),
    ],
  },
  arcade: {
    frame: "T",
    fw: 0.7,
    fd: 0.8,
    shadow: true,
    boxes: (r) => [
      part(r, 0, 0, 0.7, 0.8, 0, 1.2, C.charcoal),
      part(r, 0, 0.05, 0.7, 0.5, 1.2, 1.8, C.charcoal),
      part(r, 0, 0.3, 0.5, 0.05, 1.3, 1.65, C.screen),
    ],
  },
  plant: { frame: "T", fw: 0.5, fd: 0.5, shadow: true, boxes: (r) => [part(r, 0, 0, 0.35, 0.35, 0, 0.4, C.coral), part(r, 0, 0, 0.5, 0.5, 0.4, 1.2, C.leaf)] },
  rug: { frame: "R", fw: 1.5, fd: 2, boxes: (r) => [part(r, 0, 0, 1.5, 2, 0, 0.02, C.teal)] },
  lamp: { frame: "T", fw: 0.4, fd: 0.4, shadow: true, boxes: (r) => [part(r, 0, 0, 0.1, 0.1, 0, 1.4, C.charcoal), part(r, 0, 0, 0.4, 0.4, 1.4, 1.6, C.mustard)] },
  clock: { frame: "T", fw: 0.4, fd: 0.05, boxes: (r) => [part(r, 0, 0, 0.4, 0.05, 1.6, 2, C.cream)] },
  cooler: { frame: "T", fw: 0.35, fd: 0.35, shadow: true, boxes: (r) => [part(r, 0, 0, 0.35, 0.35, 0, 0.9, C.cream), part(r, 0, 0, 0.3, 0.3, 0.9, 1.3, C.paleBlue)] },
  coffee: { frame: "T", fw: 1, fd: 0.5, shadow: true, boxes: (r) => [part(r, 0, 0, 1, 0.5, 0, 0.85, C.walnut), part(r, -0.2, 0, 0.3, 0.3, 0.85, 1.1, C.charcoal)] },
  "floor-carpet": { frame: "S", fw: 1, fd: 1, boxes: (r) => [part(r, 0, 0, 1, 1, 0, 0.02, C.carpet)] },
  "floor-wood": { frame: "S", fw: 1, fd: 1, boxes: (r) => [part(r, 0, 0, 1, 1, 0, 0.02, C.oak)] },
  "wall-full": { frame: "X", fw: 1, fd: 0.15, boxes: (r) => [part(r, 0, 0, 1, 0.15, 0, 2.4, C.cream), part(r, 0, 0, 1.02, 0.17, 0, 0.1, C.walnut)] },
  "wall-half": { frame: "T", fw: 1, fd: 0.15, boxes: (r) => [part(r, 0, 0, 1, 0.15, 0, 1, C.cream), part(r, 0, 0, 1.02, 0.17, 0.95, 1, C.oak)] },
};

// Character: a body block in the agent colour and a head block, framed taller than the S/T prop frames.
const CHAR_FRAME = { w: 192, h: 320, anchorY: 272 };
const SKIN: Rgb = [0xe8, 0xc4, 0xa0];
const DEFAULT_TINT: Rgb = [0xa3, 0x9e, 0x93];

// Heading of each Facing8 as a unit vector in grid metres, from the pathfinder's own move table.
const HEADING = Object.fromEntries(MOVES.map((m) => [m.facing, [m.dx / Math.hypot(m.dx, m.dy), m.dy / Math.hypot(m.dx, m.dy)]])) as Record<Facing8, [number, number]>;

/** Base kind of a variant id (`desk-b` -> `desk`); ids without a variant suffix are returned as they are. */
export function baseAssetId(id: string): string {
  return id in SPECS ? id : id.replace(/-[a-z]$/, "");
}

export const PLACEHOLDER_ASSET_IDS: readonly string[] = [...Object.keys(SPECS), "character", "nametag"];

const MAX_TAGS = 256;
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
  private readonly cache = new Map<string, Sprite>();
  private readonly tags = new Map<string, Sprite>();
  private measure?: CanvasRenderingContext2D;

  constructor(options: PlaceholderOptions = {}) {
    this.createCanvas = options.createCanvas ?? defaultCanvas;
  }

  get(id: string, facing: Facing, dpr: number, opts: AssetOptions = {}): Sprite {
    const d = Number.isFinite(dpr) && dpr > 0 ? Math.min(4, dpr) : 1;
    const kind = baseAssetId(id);
    if (kind === "nametag") return this.tag((opts.label ?? "").slice(0, MAX_LABEL), d);
    if (kind === "character") {
      const tint = parseHex(opts.tint, DEFAULT_TINT);
      // A prop facing on a character draws as "s" (toward the camera).
      const heading: Facing8 = typeof facing === "string" ? facing : "s";
      return this.cached(`character|${heading}|${d}|${tint}`, () => this.character(heading, d, tint));
    }
    if (!SPECS[kind]) throw new Error(`Unknown iso asset id: ${id}`);
    // Facings other than the four view angles (a Facing8 on a prop) draw as 0.
    const turns = typeof facing === "number" ? facing / 90 : 0;
    return this.cached(`${kind}|${turns}|${d}`, () => this.prop(kind, turns, d));
  }

  private cached(key: string, make: () => Sprite): Sprite {
    let s = this.cache.get(key);
    if (!s) this.cache.set(key, (s = make()));
    return s;
  }

  // One tag per label is the only unbounded key space, so tags live in their own capped map.
  private tag(label: string, dpr: number): Sprite {
    const key = `${dpr}|${label}`;
    let s = this.tags.get(key);
    if (!s) {
      if (this.tags.size >= MAX_TAGS) this.tags.delete(this.tags.keys().next().value as string);
      this.tags.set(key, (s = this.nameTag(label, dpr)));
    }
    return s;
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
      if (spec.shadow) drawContactShadow(ctx, spec.fw, spec.fd, camera, ox, oy);
      for (const p of spec.boxes((turns * Math.PI) / 2).sort((a, b) => a.z0 - b.z0 || a.cx + a.cy - (b.cx + b.cy))) drawPrism(ctx, p, camera, ox, oy);
    });
  }

  private character(heading: Facing8, dpr: number, tint: Rgb): Sprite {
    return this.frame(CHAR_FRAME, dpr, (ctx, camera, ox, oy) => {
      const [hx, hy] = HEADING[heading];
      const rot = Math.atan2(hy, hx);
      drawContactShadow(ctx, 0.5, 0.5, camera, ox, oy);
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
    const w = Math.max(24 * dpr, Math.ceil(textW + 12 * dpr));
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
