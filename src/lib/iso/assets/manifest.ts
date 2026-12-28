// Reads the baked prop manifest (public/iso/props/sprites.json, written by scripts/iso-assets/bake.mjs; tech design ac3c0b17).
// Anything the manifest does not cover, or fails to load, is served by the fallback provider.

import { snapDpr } from "@/lib/iso/assets/placeholder";
import type { AssetOptions, AssetProvider, Facing, PropFacing, Sprite } from "@/lib/iso/assets/types";

export interface ManifestFrame {
  src: string;
  w: number;
  h: number;
  // Base centre in device pixels at this frame's DPR.
  anchor: { x: number; y: number };
}

export interface SpriteManifest {
  version: 1;
  dprs: number[];
  facings: PropFacing[];
  props: Record<string, { footprint: { w: number; d: number }; frames: Record<string, ManifestFrame> }>;
}

export interface ManifestProviderOptions {
  // URL of sprites.json; frame `src` paths are relative to its directory.
  manifestUrl: string;
  fallback: AssetProvider;
  fetchJson?: (url: string) => Promise<unknown>;
  loadImage?: (url: string) => Promise<CanvasImageSource>;
  // Called once when the manifest itself fails; frame failures are reported through `onWarn` per frame.
  onWarn?: (message: string, error?: unknown) => void;
  // Per request (manifest or frame); a stalled request counts as a failure so `load()` always settles. Default 15 s.
  timeoutMs?: number;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// A frame path is `dir/name` segments of plain characters: no scheme, escapes, query, backslash or parent hops.
const SAFE_SRC = /^[\w@-][\w@.-]*(\/[\w@-][\w@.-]*)*$/;
const safeSrc = (s: unknown): s is string => typeof s === "string" && SAFE_SRC.test(s) && !s.split("/").includes("..");

/** Parse and validate a sprites.json document; throws a descriptive error on any shape this renderer cannot draw. */
export function parseManifest(raw: unknown): SpriteManifest {
  if (!isObj(raw) || raw.version !== 1) throw new Error("sprite manifest: unsupported version");
  if (!Array.isArray(raw.dprs) || !raw.dprs.length || !raw.dprs.every((d) => isNum(d) && d > 0)) throw new Error("sprite manifest: bad dprs");
  if (!Array.isArray(raw.facings) || !raw.facings.every((f) => f === 0 || f === 90 || f === 180 || f === 270)) throw new Error("sprite manifest: bad facings");
  if (!isObj(raw.props)) throw new Error("sprite manifest: bad props");
  const props: SpriteManifest["props"] = Object.create(null);
  for (const [id, p] of Object.entries(raw.props)) {
    if (!isObj(p) || !isObj(p.footprint) || !isNum(p.footprint.w) || !isNum(p.footprint.d) || !isObj(p.frames)) throw new Error(`sprite manifest: bad prop ${id}`);
    const frames: Record<string, ManifestFrame> = Object.create(null);
    for (const [key, f] of Object.entries(p.frames)) {
      if (!isObj(f) || !safeSrc(f.src) || !isNum(f.w) || !isNum(f.h) || f.w <= 0 || f.h <= 0 || !isObj(f.anchor) || !isNum(f.anchor.x) || !isNum(f.anchor.y)) {
        throw new Error(`sprite manifest: bad frame ${id} ${key}`);
      }
      frames[key] = { src: f.src, w: f.w, h: f.h, anchor: { x: f.anchor.x, y: f.anchor.y } };
    }
    props[id] = { footprint: { w: p.footprint.w, d: p.footprint.d }, frames };
  }
  return { version: 1, dprs: [...(raw.dprs as number[])].sort((a, b) => a - b), facings: raw.facings as PropFacing[], props };
}

/** The manifest DPR to serve a request at: the smallest one that is not blurrier, else the largest. */
export function pickDpr(dpr: number, available: readonly number[]): number {
  return available.find((d) => d >= dpr) ?? available[available.length - 1];
}

/** Frame paths of one manifest scale (keys `<facing>@<dpr>`), each once. */
export function scaleFrames(manifest: SpriteManifest, dpr: number): string[] {
  const suffix = `@${dpr}`;
  const srcs = new Set<string>();
  for (const prop of Object.values(manifest.props)) {
    for (const [key, frame] of Object.entries(prop.frames)) if (key.endsWith(suffix)) srcs.add(frame.src);
  }
  return [...srcs];
}

export function defaultFetchJson(url: string): Promise<unknown> {
  return fetch(url).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  });
}

export function defaultLoadImage(url: string): Promise<CanvasImageSource> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image failed to load"));
    img.src = url;
  });
}

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export type ManifestStatus = "idle" | "loading" | "ready" | "failed";

/**
 * Placeholder art until `load()` settles, then Meshy sprites per asset. `get()` can return a different sprite for the same
 * arguments before and after, so a scene must not hold sprites across frames (or must re-fetch them once `load()` settles).
 *
 * Only the scale a scene draws at is fetched: the two scales together are larger than either per-DPR sprite cap in
 * the Pixel View budget, and a crowded scene is drawn well under the art's 1x size even on a DPR 2 screen.
 */
export class ManifestProvider implements AssetProvider {
  status: ManifestStatus = "idle";
  // URLs of frames of the first scale requested that failed to load or decode: the scene has no other art for them, and
  // falls back to the flat view. A missing manifest is not counted (no baked art shipped), and neither is a frame of a
  // scale requested later: that scale is then not used at all, and the scale already drawn stays.
  readonly failedFrames: string[] = [];
  private manifest?: SpriteManifest;
  private readonly images = new Map<string, CanvasImageSource>();
  // Manifest scales whose frames have settled, ascending. `get()` serves from these alone, so a scale that is still
  // loading never shows half its frames.
  private readonly loaded: number[] = [];
  // Each scale requested, with the scale `get()` serves it from once it settles (undefined when none does).
  private readonly scales = new Map<number, Promise<number | undefined>>();
  // The first scale requested: the one whose failures count.
  private first?: number;
  private readonly dir: string;
  private readonly fetchJson: (url: string) => Promise<unknown>;
  private readonly loadImage: (url: string) => Promise<CanvasImageSource>;
  private readonly warn: (message: string, error?: unknown) => void;
  private readonly fallback: AssetProvider;
  private readonly manifestUrl: string;
  private readonly timeoutMs: number;
  private manifestLoading?: Promise<void>;

  constructor(o: ManifestProviderOptions) {
    this.manifestUrl = o.manifestUrl;
    this.timeoutMs = o.timeoutMs ?? 15_000;
    this.dir = o.manifestUrl.slice(0, o.manifestUrl.lastIndexOf("/") + 1);
    this.fallback = o.fallback;
    this.fetchJson = o.fetchJson ?? defaultFetchJson;
    this.loadImage = o.loadImage ?? defaultLoadImage;
    // eslint-disable-next-line no-console
    this.warn = o.onWarn ?? ((m, e) => console.warn(m, e));
  }

  /**
   * Fetch the manifest (once) and preload the frames of one scale: the smallest that covers sprite DPR `dpr`, the value
   * a scene passes to `get()` (scene scale x device pixel ratio). No other scale is requested. Call it again when that
   * value changes: a scale already requested that covers it is reused, so only a scene that grows past what is held
   * fetches more, and the scale already drawn stays in use until the new one settles.
   * Resolves (never rejects) with the baked scale the request is now served from, or undefined when the manifest is
   * unavailable: a failure leaves the provider on its fallback. That is the scale asked for, except when it was
   * requested after another one and a frame of it failed: then it is not used, and the largest scale that did load
   * serves the request. A scale that was dropped is not requested again.
   */
  load(dpr: number): Promise<number | undefined> {
    this.manifestLoading ??= this.loadManifest();
    return this.manifestLoading.then(() => {
      const m = this.manifest;
      if (!m) return undefined;
      // `snapDpr` as the renderer applies it before `get()`, so a bad value means 1 here too.
      const wanted = pickDpr(snapDpr(dpr), m.dprs);
      const scale = m.dprs.find((s) => s >= wanted && this.scales.has(s)) ?? wanted;
      let loading = this.scales.get(scale);
      if (!loading) {
        this.first ??= scale;
        this.scales.set(scale, (loading = this.loadScale(m, scale)));
      }
      return loading;
    });
  }

  private async loadManifest(): Promise<void> {
    this.status = "loading";
    try {
      this.manifest = parseManifest(await withTimeout(this.fetchJson(this.manifestUrl), this.timeoutMs));
    } catch (error) {
      this.status = "failed";
      this.warn(`Iso sprite manifest unavailable (${this.manifestUrl}); using placeholder art`, error);
    }
  }

  private async loadScale(manifest: SpriteManifest, d: number): Promise<number | undefined> {
    const first = this.first === d;
    // Held apart until the whole scale has settled: a later scale with a failed frame is dropped whole.
    const images = new Map<string, CanvasImageSource>();
    const failed: string[] = [];
    await Promise.all(
      scaleFrames(manifest, d).map(async (src) => {
        const url = this.dir + src;
        try {
          images.set(src, await withTimeout(this.loadImage(url), this.timeoutMs));
        } catch (error) {
          this.warn(first ? `Iso sprite ${url} failed to load; using placeholder art for it` : `Iso sprite ${url} failed to load; keeping the scale already drawn`, error);
          failed.push(url);
        }
      }),
    );
    if (!first && failed.length > 0) {
      // The first scale may still be loading: this request is served once that one has settled.
      await this.scales.get(this.first as number);
      return this.loaded.length ? pickDpr(d, this.loaded) : undefined;
    }
    for (const [src, image] of images) this.images.set(src, image);
    this.failedFrames.push(...failed);
    this.loaded.push(d);
    this.loaded.sort((a, b) => a - b);
    this.status = "ready";
    return d;
  }

  /** True when the loaded manifest lists this prop id (individual frames can still have failed). */
  has(id: string): boolean {
    return this.manifest !== undefined && Object.hasOwn(this.manifest.props, id);
  }

  get(id: string, facing: Facing, dpr: number, opts?: AssetOptions): Sprite {
    return this.fromManifest(id, facing, dpr) ?? this.fallback.get(id, facing, dpr, opts);
  }

  private fromManifest(id: string, facing: Facing, dpr: number): Sprite | undefined {
    const m = this.manifest;
    const prop = m?.props[id];
    // Characters and name tags are not in the prop manifest; a Facing8 on a prop means "no facing", which is 0.
    if (!m || !prop || !this.loaded.length) return undefined;
    const f = typeof facing === "number" ? facing : 0;
    // Of the scales loaded: normally just the one the scene asked for; a larger one is drawn smaller.
    const d = pickDpr(dpr, this.loaded);
    const frame = prop.frames[`${f}@${d}`] ?? prop.frames[`0@${d}`];
    const image = frame && this.images.get(frame.src);
    if (!frame || !image) return undefined;
    return { image, w: frame.w, h: frame.h, anchor: { ...frame.anchor }, dpr: d, source: "manifest" };
  }
}
