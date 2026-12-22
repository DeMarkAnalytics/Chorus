import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ManifestProvider, PlaceholderProvider, createAssetProvider, parseManifest, pickDpr, scaleFrames, spriteDrawRect } from "@/lib/iso/assets";
import { fakeCanvasFactory } from "./fake-canvas";

// The manifest the bake tooling committed for its own tests, so field names are the baker's, not a guess.
const BAKED = JSON.parse(readFileSync(path.resolve(__dirname, "../../../../../scripts/iso-assets/__fixtures__/sprites/sprites.json"), "utf8"));
// The fixture's synthetic prop re-keyed to a real asset id, so the placeholder can stand in for it before the manifest loads.
const FIXTURE = { ...BAKED, props: { "desk-a": BAKED.props["fixture-orb"] } };
const URL = "/iso/props/sprites.json";

function setup(over: { json?: unknown; failImage?: (url: string) => boolean; failJson?: boolean } = {}) {
  const f = fakeCanvasFactory();
  const fallback = new PlaceholderProvider({ createCanvas: f.create });
  const onWarn = vi.fn();
  const loaded: string[] = [];
  const provider = new ManifestProvider({
    manifestUrl: URL,
    fallback,
    onWarn,
    fetchJson: async () => {
      if (over.failJson) throw new Error("HTTP 404");
      return over.json ?? FIXTURE;
    },
    loadImage: async (url) => {
      loaded.push(url);
      if (over.failImage?.(url)) throw new Error("decode failed");
      return { tag: url } as unknown as CanvasImageSource;
    },
  });
  return { provider, fallback, onWarn, loaded };
}

describe("parseManifest", () => {
  it("accepts the baked sprites.json and reads its camera-independent fields", () => {
    const m = parseManifest(FIXTURE);
    expect(m.dprs).toEqual([1, 2]);
    expect(m.props["desk-a"].footprint).toEqual({ w: 1, d: 1 });
    expect(m.props["desk-a"].frames["90@2"]).toMatchObject({ src: "fixture-orb/90@2x.png", w: 512, h: 512, anchor: { x: 256, y: 380 } });
  });

  it.each([
    ["wrong version", { ...FIXTURE, version: 2 }],
    ["no dprs", { ...FIXTURE, dprs: [] }],
    ["non-numeric dpr", { ...FIXTURE, dprs: ["1"] }],
    ["props missing", { ...FIXTURE, props: undefined }],
    ["array root", []],
    ["frame without anchor", { ...FIXTURE, props: { a: { footprint: { w: 1, d: 1 }, frames: { "0@1": { src: "a.png", w: 1, h: 1 } } } } }],
    ["zero-size frame", { ...FIXTURE, props: { a: { footprint: { w: 1, d: 1 }, frames: { "0@1": { src: "a.png", w: 0, h: 1, anchor: { x: 0, y: 0 } } } } } }],
    ["footprint missing", { ...FIXTURE, props: { a: { frames: {} } } }],
    ["parent hop in src", { ...FIXTURE, props: { a: { footprint: { w: 1, d: 1 }, frames: { "0@1": { src: "../../x.png", w: 1, h: 1, anchor: { x: 0, y: 0 } } } } } }],
    ["absolute src", { ...FIXTURE, props: { a: { footprint: { w: 1, d: 1 }, frames: { "0@1": { src: "/x.png", w: 1, h: 1, anchor: { x: 0, y: 0 } } } } } }],
    ["percent-encoded hop in src", { ...FIXTURE, props: { a: { footprint: { w: 1, d: 1 }, frames: { "0@1": { src: "%2e%2e/x.png", w: 1, h: 1, anchor: { x: 0, y: 0 } } } } } }],
    ["tab-split hop in src", { ...FIXTURE, props: { a: { footprint: { w: 1, d: 1 }, frames: { "0@1": { src: ".\t./x.png", w: 1, h: 1, anchor: { x: 0, y: 0 } } } } } }],
    ["query in src", { ...FIXTURE, props: { a: { footprint: { w: 1, d: 1 }, frames: { "0@1": { src: "x.png?y=1", w: 1, h: 1, anchor: { x: 0, y: 0 } } } } } }],
    ["backslash in src", { ...FIXTURE, props: { a: { footprint: { w: 1, d: 1 }, frames: { "0@1": { src: "a\\..\\x.png", w: 1, h: 1, anchor: { x: 0, y: 0 } } } } } }],
    ["bad facing", { ...FIXTURE, facings: [0, 45] }],
    ["scheme in src", { ...FIXTURE, props: { a: { footprint: { w: 1, d: 1 }, frames: { "0@1": { src: "https://evil/x.png", w: 1, h: 1, anchor: { x: 0, y: 0 } } } } } }],
  ])("rejects %s", (_name, doc) => {
    expect(() => parseManifest(doc)).toThrow(/sprite manifest/);
  });
});

describe("pickDpr", () => {
  it("serves the smallest sufficient DPR, else the largest", () => {
    expect(pickDpr(1, [1, 2])).toBe(1);
    expect(pickDpr(1.5, [1, 2])).toBe(2);
    expect(pickDpr(3, [1, 2])).toBe(2);
    expect(pickDpr(0.5, [1, 2])).toBe(1);
  });
});

describe("scaleFrames", () => {
  it("lists the frames of one scale, each path once", () => {
    const m = parseManifest(FIXTURE);
    expect(scaleFrames(m, 1)).toEqual(["fixture-orb/0@1x.png", "fixture-orb/90@1x.png", "fixture-orb/180@1x.png", "fixture-orb/270@1x.png"]);
    expect(scaleFrames(m, 2)).toHaveLength(4);
    expect(scaleFrames(m, 3)).toEqual([]);
    const shared = parseManifest({ ...FIXTURE, props: { a: BAKED.props["fixture-orb"], b: BAKED.props["fixture-orb"] } });
    expect(scaleFrames(shared, 1)).toHaveLength(4);
  });
});

const ONE_X = ["0", "90", "180", "270"].map((f) => `/iso/props/fixture-orb/${f}@1x.png`);
const TWO_X = ["0", "90", "180", "270"].map((f) => `/iso/props/fixture-orb/${f}@2x.png`);
const tag = (sprite: { image: CanvasImageSource }) => (sprite.image as unknown as { tag: string }).tag;

describe("ManifestProvider", () => {
  it("serves placeholder art until loaded, then the manifest sprite", async () => {
    const { provider } = setup();
    expect(provider.get("desk-a", 0, 1).source).toBe("placeholder");
    await provider.load();
    expect(provider.status).toBe("ready");
    expect(provider.get("desk-a", 0, 1).source).toBe("manifest");
  });

  it("loads frame images relative to the manifest directory", async () => {
    const { provider, loaded } = setup();
    await provider.load(2);
    expect(loaded).toContain("/iso/props/fixture-orb/270@2x.png");
  });

  it("requests only the 1x frames for a scene drawn at 1x", async () => {
    const { provider, loaded } = setup();
    await provider.load(1);
    expect([...loaded].sort()).toEqual([...ONE_X].sort());
    expect(provider.get("desk-a", 90, 1).source).toBe("manifest");
  });

  it("requests only the 2x frames for a scene drawn at 2x", async () => {
    const { provider, loaded } = setup();
    await provider.load(2);
    expect([...loaded].sort()).toEqual([...TWO_X].sort());
    expect(provider.get("desk-a", 90, 2).source).toBe("manifest");
  });

  it.each([
    // A crowded scene on a DPR 2 screen: scene scale 0.108 x 2, snapped.
    [0.25, ONE_X],
    [0.8, ONE_X],
    [1.25, TWO_X],
    [3, TWO_X],
    [undefined, ONE_X],
    [0, ONE_X],
    [Number.NaN, ONE_X],
  ])("requests one scale for sprite DPR %s: the smallest that covers it, else the largest", async (dpr, expected) => {
    const { provider, loaded } = setup();
    await provider.load(dpr);
    expect([...loaded].sort()).toEqual([...expected].sort());
  });

  it("serves the loaded scale whatever scale a scaled-down scene asks for", async () => {
    // DPR 2, scene at half size: the request is for 1x, but only the 2x frames were fetched.
    const hi = setup();
    await hi.provider.load(2);
    const a = hi.provider.get("desk-a", 90, 1);
    expect([tag(a), a.w, a.dpr]).toEqual(["/iso/props/fixture-orb/90@2x.png", 512, 2]);
    expect(spriteDrawRect(a, 300, 400)).toEqual({ x: 300 - 128, y: 400 - 190, w: 256, h: 256 });
    expect(hi.loaded).toHaveLength(4);
  });

  it("does not request a scale twice, however often it is asked for", async () => {
    const { provider, loaded } = setup();
    await Promise.all([provider.load(2), provider.load(2), provider.load(1.5)]);
    await provider.load(2);
    expect(loaded).toHaveLength(4);
  });

  it("fetches a higher scale when the scene first needs it, drawing the first until the new one settles", async () => {
    const f = fakeCanvasFactory();
    const pending: { url: string; resolve: () => void }[] = [];
    const provider = new ManifestProvider({
      manifestUrl: URL,
      fallback: new PlaceholderProvider({ createCanvas: f.create }),
      fetchJson: async () => FIXTURE,
      loadImage: (url) => new Promise((resolve) => pending.push({ url, resolve: () => resolve({ tag: url } as unknown as CanvasImageSource) })),
    });
    const flush = () => pending.splice(0).forEach((p) => p.resolve());
    const first = provider.load(1);
    await vi.waitFor(() => expect(pending).toHaveLength(4));
    flush();
    await first;
    expect(tag(provider.get("desk-a", 0, 2))).toBe("/iso/props/fixture-orb/0@1x.png");

    const second = provider.load(2);
    await vi.waitFor(() => expect(pending).toHaveLength(4));
    expect(pending.map((p) => p.url).sort()).toEqual([...TWO_X].sort());
    // Three of four 2x frames in: the scene still draws 1x, not a mix.
    pending.splice(0, 3).forEach((p) => p.resolve());
    await Promise.resolve();
    expect(tag(provider.get("desk-a", 0, 2))).toBe("/iso/props/fixture-orb/0@1x.png");
    flush();
    await second;
    expect(tag(provider.get("desk-a", 0, 2))).toBe("/iso/props/fixture-orb/0@2x.png");
    // Both scales are now held, so each request gets the smallest that is sharp enough.
    expect(tag(provider.get("desk-a", 0, 1))).toBe("/iso/props/fixture-orb/0@1x.png");
  });

  it("fetches nothing more for a smaller scene once a higher scale is held", async () => {
    const { provider, loaded } = setup();
    await provider.load(2);
    await provider.load(1);
    await provider.load(0.25);
    expect([...loaded].sort()).toEqual([...TWO_X].sort());
    expect(tag(provider.get("desk-a", 0, 0.25))).toBe("/iso/props/fixture-orb/0@2x.png");
  });

  it("reuses a higher scale that is still loading instead of fetching a lower one", async () => {
    const { provider, loaded } = setup();
    await Promise.all([provider.load(2), provider.load(1)]);
    expect([...loaded].sort()).toEqual([...TWO_X].sort());
  });

  it("records a frame that fails in a higher scale fetched later", async () => {
    const { provider, loaded } = setup({ failImage: (u) => u.endsWith("180@2x.png") });
    await provider.load(1);
    expect(provider.failedFrames).toEqual([]);
    await provider.load(2);
    expect(provider.failedFrames).toEqual(["/iso/props/fixture-orb/180@2x.png"]);
    expect(provider.get("desk-a", 180, 2).source).toBe("placeholder");
    expect(loaded).toHaveLength(8);
  });

  it("requests no frames when the manifest fails, at any DPR", async () => {
    const { provider, loaded } = setup({ failJson: true });
    await provider.load(1);
    await provider.load(2);
    expect(loaded).toEqual([]);
    expect(provider.status).toBe("failed");
  });

  it("anchors sprites on the base centre from the manifest, at both DPRs and every facing", async () => {
    const { provider } = setup();
    await provider.load(1);
    await provider.load(2);
    for (const facing of [0, 90, 180, 270] as const) {
      const a1 = provider.get("desk-a", facing, 1);
      expect([a1.w, a1.h, a1.anchor.x, a1.anchor.y, a1.dpr]).toEqual([256, 256, 128, 190, 1]);
      const a2 = provider.get("desk-a", facing, 2);
      expect([a2.w, a2.h, a2.anchor.x, a2.anchor.y, a2.dpr]).toEqual([512, 512, 256, 380, 2]);
    }
    // Drawing at (300, 400) puts the base centre there in CSS px at either DPR.
    const r = spriteDrawRect(provider.get("desk-a", 90, 2), 300, 400);
    expect(r).toEqual({ x: 300 - 128, y: 400 - 190, w: 256, h: 256 });
    expect(spriteDrawRect(provider.get("desk-a", 90, 1), 300, 400)).toEqual(r);
  });

  it("picks the frame for the requested facing and treats a Facing8 as facing 0", async () => {
    const { provider } = setup();
    await provider.load();
    const img = (f: Parameters<typeof provider.get>[1]) => (provider.get("desk-a", f, 1).image as unknown as { tag: string }).tag;
    expect(img(180)).toBe("/iso/props/fixture-orb/180@1x.png");
    expect(img("se")).toBe("/iso/props/fixture-orb/0@1x.png");
  });

  it("falls back to the placeholder for ids the manifest lacks (characters, drawn floors and walls)", async () => {
    const { provider } = setup();
    await provider.load();
    for (const id of ["desk-b", "floor-wood", "wall-full", "character"]) expect(provider.get(id, 0, 1, { tint: "#E06C75" }).source).toBe("placeholder");
    expect(provider.has("desk-a")).toBe(true);
    expect(provider.has("desk-b")).toBe(false);
  });

  it("falls back to the placeholder when the manifest fetch fails, warning once", async () => {
    const { provider, onWarn } = setup({ failJson: true });
    await expect(provider.load()).resolves.toBeUndefined();
    await provider.load();
    expect(provider.status).toBe("failed");
    expect(provider.get("desk-a", 0, 1).source).toBe("placeholder");
    expect(onWarn).toHaveBeenCalledTimes(1);
  });

  it("does not mistake inherited object keys for manifest props", async () => {
    const { provider } = setup();
    await provider.load();
    expect(provider.has("constructor")).toBe(false);
    expect(provider.has("__proto__")).toBe(false);
    expect(provider.get("constructor", 0, 1).source).toBe("placeholder");
  });

  it("settles load() when a request stalls, falling back to the placeholder", async () => {
    vi.useFakeTimers();
    try {
      const f = fakeCanvasFactory();
      const onWarn = vi.fn();
      const stalled = new ManifestProvider({
        manifestUrl: URL,
        fallback: new PlaceholderProvider({ createCanvas: f.create }),
        onWarn,
        timeoutMs: 1000,
        fetchJson: () => new Promise(() => {}),
      });
      const done = stalled.load();
      await vi.advanceTimersByTimeAsync(1001);
      await done;
      expect(stalled.status).toBe("failed");
      expect(stalled.get("desk-a", 0, 1).source).toBe("placeholder");

      const slowImg = new ManifestProvider({
        manifestUrl: URL,
        fallback: new PlaceholderProvider({ createCanvas: f.create }),
        onWarn,
        timeoutMs: 1000,
        fetchJson: async () => FIXTURE,
        loadImage: () => new Promise(() => {}),
      });
      const done2 = slowImg.load();
      await vi.advanceTimersByTimeAsync(1001);
      await done2;
      expect(slowImg.status).toBe("ready");
      expect(slowImg.get("desk-a", 0, 1).source).toBe("placeholder");
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back when the manifest is malformed", async () => {
    const { provider, onWarn } = setup({ json: { version: 9 } });
    await provider.load();
    expect(provider.status).toBe("failed");
    expect(provider.get("desk-a", 0, 1).source).toBe("placeholder");
    expect(onWarn).toHaveBeenCalledTimes(1);
  });

  it("falls back per frame when one image fails, keeping the rest", async () => {
    const { provider, onWarn } = setup({ failImage: (u) => u.endsWith("90@1x.png") });
    await provider.load();
    expect(provider.status).toBe("ready");
    expect(provider.get("desk-a", 90, 1).source).toBe("placeholder");
    expect(provider.get("desk-a", 180, 1).source).toBe("manifest");
    expect(onWarn).toHaveBeenCalledTimes(1);
  });

  it("records each failed frame so the Pixel View can fall back to flat", async () => {
    const { provider } = setup({ failImage: (u) => u.endsWith("90@1x.png") });
    expect(provider.failedFrames).toEqual([]);
    await provider.load();
    expect(provider.failedFrames).toEqual(["/iso/props/fixture-orb/90@1x.png"]);
  });

  it("does not count a missing manifest as a failed sprite (no baked art shipped yet)", async () => {
    const { provider } = setup({ failJson: true });
    await provider.load();
    expect(provider.failedFrames).toEqual([]);
  });
});

describe("createAssetProvider", () => {
  it("exposes failed frames through failedFrames()", async () => {
    const f = fakeCanvasFactory();
    const none = createAssetProvider({ createCanvas: f.create });
    expect(none.failedFrames()).toEqual([]);
    const bad = createAssetProvider({
      createCanvas: f.create,
      manifest: { manifestUrl: URL, fetchJson: async () => FIXTURE, loadImage: async () => Promise.reject(new Error("404")), onWarn: () => {} },
    });
    await bad.load(1);
    expect(bad.failedFrames().length).toBeGreaterThan(0);
  });

  it("fetches nothing until load(), then one scale at a time", async () => {
    const f = fakeCanvasFactory();
    const loaded: string[] = [];
    const fetchJson = vi.fn(async () => FIXTURE);
    const manifest = { manifestUrl: URL, fetchJson, loadImage: async (url: string) => (loaded.push(url), {}) as CanvasImageSource };
    const assets = createAssetProvider({ createCanvas: f.create, manifest });
    await Promise.resolve();
    expect(fetchJson).not.toHaveBeenCalled();
    await assets.load(0.25);
    expect([...loaded].sort()).toEqual([...ONE_X].sort());
    await assets.load(1);
    expect(loaded).toHaveLength(4);
    await assets.load(2);
    expect(loaded.slice(4).sort()).toEqual([...TWO_X].sort());
    expect(fetchJson).toHaveBeenCalledTimes(1);

    const none = createAssetProvider({ createCanvas: f.create });
    await expect(none.load(2)).resolves.toBeUndefined();
  });

  it("is placeholder-only without a manifest", async () => {
    const f = fakeCanvasFactory();
    const { provider, load } = createAssetProvider({ createCanvas: f.create });
    await load(1);
    expect(provider.get("desk-a", 0, 1).source).toBe("placeholder");
  });

  it("swaps in manifest sprites without changing the call site, and survives a failed load", async () => {
    const f = fakeCanvasFactory();
    const ok = createAssetProvider({
      createCanvas: f.create,
      manifest: { manifestUrl: URL, fetchJson: async () => FIXTURE, loadImage: async () => ({}) as CanvasImageSource },
    });
    expect(ok.provider.get("desk-a", 0, 2).source).toBe("placeholder");
    await ok.load(2);
    expect(ok.provider.get("desk-a", 0, 2).source).toBe("manifest");

    const bad = createAssetProvider({
      createCanvas: f.create,
      manifest: { manifestUrl: URL, fetchJson: async () => Promise.reject(new Error("offline")), onWarn: () => {} },
    });
    await bad.load(2);
    expect(bad.provider.get("desk-a", 0, 2).source).toBe("placeholder");
  });
});
