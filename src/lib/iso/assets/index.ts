// Iso asset provider: placeholder art by default, with the baked Meshy sprite manifest swapped in when it loads.

import { ManifestProvider, type ManifestProviderOptions } from "@/lib/iso/assets/manifest";
import { PlaceholderProvider, type PlaceholderOptions } from "@/lib/iso/assets/placeholder";
import type { AssetProvider } from "@/lib/iso/assets/types";
import type { IsoProp } from "@/lib/iso/layout";

export * from "@/lib/iso/assets/types";
export { PlaceholderProvider, PLACEHOLDER_ASSET_IDS, baseAssetId, snapDpr } from "@/lib/iso/assets/placeholder";
export { drawContactShadow, footprintRadii } from "@/lib/iso/assets/draw";
export { ManifestProvider, parseManifest, pickDpr, scaleFrames } from "@/lib/iso/assets/manifest";
export { CharacterProvider, DEFAULT_CHARACTERS_URL, TINT_CACHE_BYTES } from "@/lib/iso/assets/characters";

export const DEFAULT_MANIFEST_URL = "/iso/props/sprites.json";

// Variant ids from the art-direction list; a prop picks one by its slot index so a row of desks is not uniform.
const VARIANTS: Record<IsoProp["kind"], readonly string[]> = {
  desk: ["desk-a", "desk-b", "desk-c"],
  chair: ["chair-a", "chair-b"],
  wait: ["wait-a", "wait-b"],
  shelf: ["shelf-a", "shelf-b", "shelf-c"],
  libseat: ["libseat-a", "libseat-b"],
  board: ["board-a", "board-b"],
  arcade: ["arcade-a", "arcade-b", "arcade-c"],
};

export function propAssetId(kind: IsoProp["kind"], index: number): string {
  const v = VARIANTS[kind];
  return v[((index % v.length) + v.length) % v.length];
}

export const floorAssetId = (floor: "carpet" | "wood") => `floor-${floor}` as const;
export const wallAssetId = (height: "full" | "half") => `wall-${height}` as const;

export interface CreateAssetProviderOptions extends PlaceholderOptions {
  // Omit to use the placeholder art alone.
  manifest?: Pick<ManifestProviderOptions, "manifestUrl" | "fetchJson" | "loadImage" | "onWarn"> | boolean;
  // Device pixel ratio to load baked frames for (default 1); `load()` follows a later change.
  dpr?: number;
}

export interface IsoAssets {
  provider: AssetProvider;
  // Resolves once the manifest and the frames for the initial device pixel ratio are loaded or have failed; never rejects.
  ready: Promise<void>;
  // Load the frames for another device pixel ratio (a no-op for a scale already requested); settles like `ready`.
  load: (dpr: number) => Promise<void>;
  // Frame URLs requested so far that failed to load; read after `ready` or `load()`. Empty without a manifest.
  failedFrames: () => readonly string[];
}

/** Placeholder art immediately; with `manifest`, Meshy sprites of the scale for `dpr` replace it per asset as they load. */
export function createAssetProvider(options: CreateAssetProviderOptions = {}): IsoAssets {
  const placeholder = new PlaceholderProvider({ createCanvas: options.createCanvas });
  if (!options.manifest) return { provider: placeholder, ready: Promise.resolve(), load: () => Promise.resolve(), failedFrames: () => [] };
  const m = options.manifest === true ? {} : options.manifest;
  const provider = new ManifestProvider({ manifestUrl: DEFAULT_MANIFEST_URL, ...m, fallback: placeholder });
  return { provider, ready: provider.load(options.dpr), load: (dpr) => provider.load(dpr), failedFrames: () => provider.failedFrames };
}
export { clipGraphemes } from "@/lib/iso/assets/text";
