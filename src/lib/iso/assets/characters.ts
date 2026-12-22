// Character atlas provider: draws agents from the pre-rendered Meshy atlases (public/iso/characters), tinted through
// the mask atlas. Until the atlases load, or if they fail, every request goes to the fallback (the 2D placeholder).

import { CLIP_IDS, facingView, frameAt, parseCharacterSheet, type CharacterSheet, type CharacterView, type ClipId } from "@/lib/iso/characters";
import { defaultFetchJson, defaultLoadImage, withTimeout } from "@/lib/iso/assets/manifest";
import { snapDpr } from "@/lib/iso/assets/placeholder";
import type { AssetOptions, AssetProvider, CanvasFactory, Facing, Sprite } from "@/lib/iso/assets/types";
import type { Facing8 } from "@/lib/iso/path";

export const DEFAULT_CHARACTERS_URL = "/iso/characters/characters.json";

// Tinted strips are one per (tint, clip, view, scale). A full tinted copy of the 4032 x 3894 atlas is about 63 MB,
// so strips are built for the views in use only, at the scene's device scale, and capped by bytes.
export const TINT_CACHE_BYTES = 96 * 1024 * 1024;
const DEFAULT_TINT = "#9aa0a6";
const HEX = /^#[0-9a-f]{6}$/i;

/** Resolve once an image element is decoded; other image sources (bitmaps, canvases) are ready as they are. */
function decoded(img: CanvasImageSource, timeoutMs: number): Promise<void> {
  const decode = (img as Partial<HTMLImageElement>).decode;
  return typeof decode === "function" ? withTimeout(decode.call(img as HTMLImageElement), timeoutMs) : Promise.resolve();
}

export type CharacterStatus = "idle" | "loading" | "ready" | "failed";

export interface CharacterProviderOptions {
  fallback: AssetProvider;
  // URL of characters.json; the atlas files it names are relative to its directory.
  url?: string;
  fetchJson?: (url: string) => Promise<unknown>;
  loadImage?: (url: string) => Promise<CanvasImageSource>;
  createCanvas?: CanvasFactory;
  // Called once, when the characters cannot be drawn and the fallback takes over.
  onWarn?: (message: string, error?: unknown) => void;
  timeoutMs?: number;
  cacheBytes?: number;
}

interface Strip {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  // One cell's size and anchor in strip pixels; cell i starts at x = i * cellW.
  cellW: number;
  cellH: number;
  anchor: { x: number; y: number };
  dpr: number;
  bytes: number;
}

function defaultCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

const context = (c: HTMLCanvasElement | OffscreenCanvas): CanvasRenderingContext2D => {
  const ctx = c.getContext("2d") as CanvasRenderingContext2D | null;
  if (!ctx) throw new Error("2D canvas context unavailable");
  return ctx;
};

export class CharacterProvider implements AssetProvider {
  status: CharacterStatus = "idle";
  // Builds of tinted strips so far; a cache hit does not count. Exposed for tests and diagnostics.
  builds = 0;
  private sheet?: CharacterSheet;
  private base?: CanvasImageSource;
  private mask?: CanvasImageSource;
  private loading?: Promise<void>;
  private warned = false;
  private readonly strips = new Map<string, Strip>();
  private bytes = 0;
  private readonly url: string;
  private readonly fallback: AssetProvider;
  private readonly fetchJson: (url: string) => Promise<unknown>;
  private readonly loadImage: (url: string) => Promise<CanvasImageSource>;
  private readonly createCanvas: CanvasFactory;
  private readonly onWarn: (message: string, error?: unknown) => void;
  private readonly timeoutMs: number;
  private readonly cacheBytes: number;

  constructor(o: CharacterProviderOptions) {
    this.fallback = o.fallback;
    this.url = o.url ?? DEFAULT_CHARACTERS_URL;
    this.fetchJson = o.fetchJson ?? defaultFetchJson;
    this.loadImage = o.loadImage ?? defaultLoadImage;
    this.createCanvas = o.createCanvas ?? defaultCanvas;
    // eslint-disable-next-line no-console
    this.onWarn = o.onWarn ?? ((m, e) => console.warn(m, e));
    this.timeoutMs = o.timeoutMs ?? 15_000;
    this.cacheBytes = o.cacheBytes ?? TINT_CACHE_BYTES;
  }

  /** Fetch characters.json and both atlases. Resolves (never rejects); on failure the fallback draws every agent. */
  load(): Promise<void> {
    this.loading ??= this.run();
    return this.loading;
  }

  private async run(): Promise<void> {
    this.status = "loading";
    try {
      const sheet = parseCharacterSheet(await withTimeout(this.fetchJson(this.url), this.timeoutMs));
      const dir = this.url.slice(0, this.url.lastIndexOf("/") + 1);
      const [base, mask] = await Promise.all([sheet.image, sheet.mask].map((f) => withTimeout(this.loadImage(dir + f), this.timeoutMs)));
      // Decode both 4032 x 3894 atlases off the frame: otherwise the first strip build decodes them inside a frame.
      await Promise.all([base, mask].map((img) => decoded(img, this.timeoutMs)));
      this.sheet = sheet;
      this.base = base;
      this.mask = mask;
      this.status = "ready";
    } catch (error) {
      this.fail(`Iso characters unavailable (${this.url}); drawing agents as 2D sprites`, error);
    }
  }

  private fail(message: string, error: unknown): void {
    this.status = "failed";
    this.strips.clear();
    this.bytes = 0;
    if (this.warned) return;
    this.warned = true;
    this.onWarn(message, error);
  }

  get(id: string, facing: Facing, dpr: number, opts: AssetOptions = {}): Sprite {
    if (id === "character" && this.status === "ready") {
      try {
        return this.character(typeof facing === "string" ? facing : "s", dpr, opts);
      } catch (error) {
        this.fail("Iso character tinting failed; drawing agents as 2D sprites", error);
      }
    }
    return this.fallback.get(id, facing, dpr, opts);
  }

  private character(facing: Facing8, dpr: number, opts: AssetOptions): Sprite {
    const sheet = this.sheet!;
    const clipId: ClipId = (CLIP_IDS as readonly string[]).includes(opts.clip ?? "") ? (opts.clip as ClipId) : "idle-wait";
    const clip = sheet.clips[clipId];
    const { view, flip } = facingView(facing);
    // The atlas is drawn at DPR 1; a larger scale would only upsample it, so strips stop there.
    const d = Math.min(1, snapDpr(dpr));
    const tint = opts.tint && HEX.test(opts.tint) ? opts.tint.toLowerCase() : DEFAULT_TINT;
    const strip = this.strip(tint, clipId, view, d);
    const i = frameAt(clip, view, opts.timeMs ?? 0);
    return {
      image: strip.canvas,
      w: strip.cellW,
      h: strip.cellH,
      anchor: { ...strip.anchor },
      dpr: strip.dpr,
      source: "character",
      src: { x: i * strip.cellW, y: 0 },
      flip,
    };
  }

  /** The tinted frames of one clip view, built once and kept until the byte cap evicts it. */
  private strip(tint: string, clipId: ClipId, view: CharacterView, d: number): Strip {
    const key = `${tint}|${clipId}|${view}|${d}`;
    const hit = this.strips.get(key);
    if (hit) {
      this.strips.delete(key);
      this.strips.set(key, hit);
      return hit;
    }
    const strip = this.build(tint, this.sheet!.clips[clipId].frames[view], d);
    while (this.strips.size > 0 && this.bytes + strip.bytes > this.cacheBytes) {
      const [oldKey, old] = this.strips.entries().next().value as [string, Strip];
      this.strips.delete(oldKey);
      this.bytes -= old.bytes;
    }
    this.strips.set(key, strip);
    this.bytes += strip.bytes;
    return strip;
  }

  // Tint recipe from the tech design: the mask filled with the tint (source-in), clipped to the base so no tint shows
  // outside the body, then multiplied over the base frames.
  private build(tint: string, cells: ReadonlyArray<[number, number]>, d: number): Strip {
    const sheet = this.sheet!;
    const { w: fw, h: fh } = sheet.frameSize;
    const cellW = Math.max(1, Math.round(fw * d));
    const cellH = Math.max(1, Math.round(fh * d));
    const width = cellW * cells.length;
    const blit = (ctx: CanvasRenderingContext2D, image: CanvasImageSource) =>
      cells.forEach(([x, y], i) => ctx.drawImage(image, x, y, fw, fh, i * cellW, 0, cellW, cellH));

    const canvas = this.createCanvas(width, cellH);
    const c = context(canvas);
    blit(c, this.base!);

    const paint = this.createCanvas(width, cellH);
    const p = context(paint);
    blit(p, this.mask!);
    p.globalCompositeOperation = "source-in";
    p.fillStyle = tint;
    p.fillRect(0, 0, width, cellH);
    // One draw of the whole base strip: destination-in clears everything outside its source, so clipping cell by
    // cell would leave only the last cell tinted.
    p.globalCompositeOperation = "destination-in";
    p.drawImage(canvas as CanvasImageSource, 0, 0);

    c.globalCompositeOperation = "multiply";
    c.drawImage(paint as CanvasImageSource, 0, 0);
    c.globalCompositeOperation = "source-over";
    this.builds++;
    return {
      canvas,
      cellW,
      cellH,
      anchor: { x: (sheet.anchor.x * cellW) / fw, y: (sheet.anchor.y * cellH) / fh },
      dpr: cellW / fw,
      bytes: width * cellH * 4,
    };
  }
}
