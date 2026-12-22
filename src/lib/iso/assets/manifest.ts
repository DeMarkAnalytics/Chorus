// Reads the baked prop manifest (public/iso/props/sprites.json, written by scripts/iso-assets/bake.mjs; tech design ac3c0b17).
// Anything the manifest does not cover, or fails to load, is served by the fallback provider.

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
      if (!isObj(f) || !safeSrc(f.src) || !isNum(f.w) || !isNum(f.h) || f.w <= 0 || f.h <= 0 || !isObj(f.anchor) || !isNum(f.anchor.x) || !isNum(f.anchor.y) || f.anchor.x < 0 || f.anchor.x > f.w || f.anchor.y < 0 || f.anchor.y > f.h) {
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

function defaultFetchJson(url: string): Promise<unknown> {
  return fetch(url).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  });
}

function defaultLoadImage(url: string): Promise<CanvasImageSource> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image failed to load"));
    img.src = url;
  });
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export type ManifestStatus = "idle" | "loading" | "ready" | "failed";

/**
 * Placeholder art until `load()` settles, then Meshy sprites per asset. `get()` can return a different sprite for the same
 * arguments before and after, so a scene must not hold sprites across frames (or must re-fetch them after `ready`).
 */
export class ManifestProvider implements AssetProvider {
  status: ManifestStatus = "idle";
  private manifest?: SpriteManifest;
  private readonly images = new Map<string, CanvasImageSource>();
  private readonly dir: string;
  private readonly fetchJson: (url: string) => Promise<unknown>;
  private readonly loadImage: (url: string) => Promise<CanvasImageSource>;
  private readonly warn: (message: string, error?: unknown) => void;
  private readonly fallback: AssetProvider;
  private readonly manifestUrl: string;
  private readonly timeoutMs: number;
  private loading?: Promise<void>;

  constructor(o: ManifestProviderOptions) {
    this.manifestUrl = o.manifestUrl;
    this.timeoutMs = o.timeoutMs ?? 15_000;
    this.dir = o.manifestUrl.slice(0, o.manifestUrl.lastIndexOf("/") + 1);
    this.fallback = o.fallback;
    this.fetchJson = o.fetchJson ?? defaultFetchJson;
    this.loadImage = o.loadImage ?? defaultLoadImage;
    // eslint-disable-next-line no-console
    const warn = o.onWarn ?? ((m, e) => console.warn(m, e));
    // A throwing callback must not break the "load() never rejects" promise.
    this.warn = (m, e) => {
      try {
        warn(m, e);
      } catch {
        /* ignore */
      }
    };
  }

  /** Fetch the manifest and preload every frame. Resolves (never rejects): a failure leaves the provider on its fallback. */
  load(): Promise<void> {
    this.loading ??= this.run();
    return this.loading;
  }

  private async run(): Promise<void> {
    this.status = "loading";
    try {
      this.manifest = parseManifest(await withTimeout(this.fetchJson(this.manifestUrl), this.timeoutMs));
    } catch (error) {
      this.status = "failed";
      this.warn(`Iso sprite manifest unavailable (${this.manifestUrl}); using placeholder art`, error);
      return;
    }
    const frames = Object.values(this.manifest.props).flatMap((p) => Object.values(p.frames));
    await Promise.all(
      frames.map(async (f) => {
        const url = this.dir + f.src;
        try {
          this.images.set(f.src, await withTimeout(this.loadImage(url), this.timeoutMs));
        } catch (error) {
          this.warn(`Iso sprite ${url} failed to load; using placeholder art for it`, error);
        }
      }),
    );
    this.status = "ready";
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
    if (!m || !prop) return undefined;
    const f = typeof facing === "number" ? facing : 0;
    const d = pickDpr(dpr, m.dprs);
    const frame = prop.frames[`${f}@${d}`] ?? prop.frames[`0@${d}`];
    const image = frame && this.images.get(frame.src);
    if (!frame || !image) return undefined;
    return { image, w: frame.w, h: frame.h, anchor: { ...frame.anchor }, dpr: d, source: "manifest" };
  }
}
