// Iso asset provider: placeholder art by default, with the baked Meshy sprite manifest swapped in when it loads.

import { ManifestProvider, type ManifestProviderOptions } from "@/lib/iso/assets/manifest";
import { PlaceholderProvider, type PlaceholderOptions } from "@/lib/iso/assets/placeholder";
import type { AssetProvider } from "@/lib/iso/assets/types";
import type { IsoProp } from "@/lib/iso/layout";

export * from "@/lib/iso/assets/types";
export { PlaceholderProvider, PLACEHOLDER_ASSET_IDS, baseAssetId, snapDpr } from "@/lib/iso/assets/placeholder";
export { drawContactShadow, footprintRadii } from "@/lib/iso/assets/draw";
export { ManifestProvider, parseManifest, pickDpr } from "@/lib/iso/assets/manifest";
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
  plant: ["plant"],
  rug: ["rug"],
  lamp: ["lamp"],
  clock: ["clock"],
  cooler: ["cooler"],
  coffee: ["coffee"],
};

export function propAssetId(kind: IsoProp["kind"], index: number): string {
  const v = VARIANTS[kind];
  return v[((index % v.length) + v.length) % v.length];
}

// The art a placed prop draws: the variant it names, else the one its slot index picks.
export const propArtId = (p: Pick<IsoProp, "kind" | "index" | "variant">) => propAssetId(p.kind, p.variant ?? p.index);

export const floorAssetId = (floor: "carpet" | "wood") => `floor-${floor}` as const;
export const wallAssetId = (height: "full" | "half") => `wall-${height}` as const;

export interface CreateAssetProviderOptions extends PlaceholderOptions {
  // Omit to use the placeholder art alone.
  manifest?: Pick<ManifestProviderOptions, "manifestUrl" | "fetchJson" | "loadImage" | "onWarn"> | boolean;
}

export interface IsoAssets {
  provider: AssetProvider;
  // Load the manifest and the baked frames for sprite DPR `dpr` (scene scale x device pixel ratio): one scale, and
  // nothing more when a scale already requested covers it. Resolves once they are loaded or have failed, with the
  // baked scale that now covers the request (undefined without a usable manifest); never rejects.
  load: (dpr: number) => Promise<number | undefined>;
  // Frame URLs requested so far that failed to load; read after `load()`. Empty without a manifest.
  failedFrames: () => readonly string[];
}

/** Placeholder art immediately; with `manifest`, Meshy sprites replace it per asset once `load()` has fetched their scale. */
export function createAssetProvider(options: CreateAssetProviderOptions = {}): IsoAssets {
  const placeholder = new PlaceholderProvider({ createCanvas: options.createCanvas });
  if (!options.manifest) return { provider: placeholder, load: () => Promise.resolve(undefined), failedFrames: () => [] };
  const m = options.manifest === true ? {} : options.manifest;
  const provider = new ManifestProvider({ manifestUrl: DEFAULT_MANIFEST_URL, ...m, fallback: placeholder });
  return { provider, load: (dpr) => provider.load(dpr), failedFrames: () => provider.failedFrames };
}
export { clipGraphemes } from "@/lib/iso/assets/text";
