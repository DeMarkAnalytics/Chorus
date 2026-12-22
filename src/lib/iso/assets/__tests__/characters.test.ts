import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { getAgentColor } from "@/lib/agent-color";
import { CharacterProvider } from "@/lib/iso/assets/characters";
import type { AssetProvider, CanvasFactory, Sprite } from "@/lib/iso/assets/types";

const SHEET = JSON.parse(readFileSync(join(process.cwd(), "public/iso/characters/characters.json"), "utf8"));

interface Op {
  op: string;
  args: unknown[];
  gco: string;
  fill: string;
}

interface RecCanvas {
  width: number;
  height: number;
  ops: Op[];
  getContext(): unknown;
}

// Records every canvas call with the composite mode and fill in force, so the tint recipe can be asserted.
function recordingCanvas() {
  const canvases: RecCanvas[] = [];
  const create = ((width: number, height: number) => {
    const c: RecCanvas = { width, height, ops: [], getContext: () => ctx };
    const state = { gco: "source-over", fill: "" };
    const record = (op: string) => (...args: unknown[]) => void c.ops.push({ op, args, gco: state.gco, fill: state.fill });
    const ctx = {
      drawImage: record("drawImage"),
      fillRect: record("fillRect"),
      set globalCompositeOperation(v: string) {
        state.gco = v;
      },
      get globalCompositeOperation() {
        return state.gco;
      },
      set fillStyle(v: string) {
        state.fill = v;
      },
      get fillStyle() {
        return state.fill;
      },
    };
    canvases.push(c);
    return c as unknown as HTMLCanvasElement;
  }) as CanvasFactory;
  return { create, canvases };
}

const BASE = { tag: "base" } as unknown as CanvasImageSource;
const MASK = { tag: "mask" } as unknown as CanvasImageSource;
const FALLBACK_SPRITE: Sprite = { image: { tag: "2d" } as unknown as CanvasImageSource, w: 10, h: 10, anchor: { x: 5, y: 9 }, dpr: 1, source: "placeholder" };

function setup(over: Partial<ConstructorParameters<typeof CharacterProvider>[0]> = {}) {
  const fallback: AssetProvider = { get: vi.fn(() => FALLBACK_SPRITE) };
  const onWarn = vi.fn();
  const canvas = recordingCanvas();
  const loadImage = vi.fn(async (url: string) => (url.endsWith("characters-mask.png") ? MASK : BASE));
  const provider = new CharacterProvider({
    fallback,
    url: "/iso/characters/characters.json",
    fetchJson: async () => structuredClone(SHEET),
    loadImage,
    createCanvas: canvas.create,
    onWarn,
    ...over,
  });
  return { provider, fallback, onWarn, canvas, loadImage };
}

describe("CharacterProvider loading", () => {
  it("loads characters.json and both atlases from its directory", async () => {
    const { provider, loadImage } = setup();
    expect(provider.status).toBe("idle");
    await provider.load();
    expect(provider.status).toBe("ready");
    expect(loadImage.mock.calls.map((c) => c[0]).sort()).toEqual(["/iso/characters/characters-mask.png", "/iso/characters/characters.png"]);
  });

  it("serves the 2D sprite while loading, and for non-character ids", async () => {
    const { provider, fallback } = setup();
    expect(provider.get("character", "s", 1, { clip: "walk" })).toBe(FALLBACK_SPRITE);
    await provider.load();
    expect(provider.get("nametag", 0, 1, { label: "Ann" })).toBe(FALLBACK_SPRITE);
    expect(fallback.get).toHaveBeenCalledWith("nametag", 0, 1, { label: "Ann" });
  });

  it.each([
    ["characters.json fails to load", { fetchJson: () => Promise.reject(new Error("404")) }],
    ["characters.json is malformed", { fetchJson: async () => ({ version: 1 }) }],
    ["the base atlas fails", { loadImage: (u: string) => (u.endsWith("characters.png") ? Promise.reject(new Error("img")) : Promise.resolve(MASK)) }],
    ["the mask atlas fails", { loadImage: (u: string) => (u.endsWith("mask.png") ? Promise.reject(new Error("img")) : Promise.resolve(BASE)) }],
  ])("falls back to the 2D sprite without throwing and warns once when %s", async (_, over) => {
    const { provider, onWarn } = setup(over);
    await expect(provider.load()).resolves.toBeUndefined();
    expect(provider.status).toBe("failed");
    for (const facing of ["s", "w", "ne"] as const) {
      expect(provider.get("character", facing, 1, { clip: "type", tint: "#E06C75", timeMs: 500 })).toBe(FALLBACK_SPRITE);
    }
    await provider.load();
    expect(onWarn).toHaveBeenCalledTimes(1);
    expect(onWarn.mock.calls[0][0]).toMatch(/2D sprites/);
  });

  it("decodes both atlases before reporting ready, so the first strip build does not decode inside a frame", async () => {
    const order: string[] = [];
    const img = (name: string) => ({ decode: () => (order.push(`decode ${name}`), Promise.resolve()) }) as unknown as CanvasImageSource;
    const base = img("base");
    const mask = img("mask");
    const { provider } = setup({ loadImage: async (u: string) => (u.endsWith("mask.png") ? mask : base) });
    const loading = provider.load();
    expect(provider.status).toBe("loading");
    await loading;
    expect(order.sort()).toEqual(["decode base", "decode mask"]);
    expect(provider.status).toBe("ready");
  });

  it("falls back and warns once when an atlas fails to decode", async () => {
    const bad = { decode: () => Promise.reject(new Error("EncodingError")) } as unknown as CanvasImageSource;
    const { provider, onWarn } = setup({ loadImage: async () => bad });
    await provider.load();
    expect(provider.status).toBe("failed");
    expect(provider.get("character", "s", 1, { clip: "walk" })).toBe(FALLBACK_SPRITE);
    expect(onWarn).toHaveBeenCalledTimes(1);
  });

  it("falls back and warns once when tinting itself fails (no 2D context)", async () => {
    const { provider, onWarn } = setup({ createCanvas: (() => ({ getContext: () => null })) as unknown as CanvasFactory });
    await provider.load();
    expect(provider.get("character", "s", 1, { clip: "play" })).toBe(FALLBACK_SPRITE);
    expect(provider.get("character", "s", 1, { clip: "play" })).toBe(FALLBACK_SPRITE);
    expect(provider.status).toBe("failed");
    expect(onWarn).toHaveBeenCalledTimes(1);
  });
});

describe("CharacterProvider frames", () => {
  it("cuts the clip's frame for the time out of a strip, with the atlas anchor", async () => {
    const { provider } = setup();
    await provider.load();
    const walk = SHEET.clips.walk;
    const t = (3 * 1000) / walk.fps + 1;
    const s = provider.get("character", "e", 1, { clip: "walk", tint: "#61AFEF", timeMs: t });
    expect(s.source).toBe("character");
    expect(s).toMatchObject({ w: 224, h: 354, anchor: { x: 112, y: 310 }, dpr: 1, flip: false, src: { x: 3 * 224, y: 0 } });
  });

  it("flips the mirrored headings and uses their source view", async () => {
    const { provider, canvas } = setup();
    await provider.load();
    const se = provider.get("character", "se", 1, { clip: "read", tint: "#61AFEF" });
    const sw = provider.get("character", "sw", 1, { clip: "read", tint: "#61AFEF" });
    expect(se.flip).toBe(false);
    expect(sw.flip).toBe(true);
    // Same view, so the same tinted strip serves both.
    expect(sw.image).toBe(se.image);
    const strip = canvas.canvases.find((c) => c === (sw.image as unknown));
    const cells = strip!.ops.filter((o) => o.op === "drawImage" && o.args[0] === BASE && o.gco === "source-over");
    expect(cells.map((o) => [o.args[1], o.args[2]])).toEqual(SHEET.clips.read.frames.SE);
  });

  it("scales strips to the scene's device scale, never above the atlas's own", async () => {
    const { provider } = setup();
    await provider.load();
    const half = provider.get("character", "s", 0.5, { clip: "play" });
    expect(half).toMatchObject({ w: 112, h: 177, anchor: { x: 56, y: 155 }, dpr: 0.5 });
    const big = provider.get("character", "s", 2, { clip: "play" });
    expect(big).toMatchObject({ w: 224, h: 354, dpr: 1 });
  });

  it("plays an unknown clip as the waiting clip", async () => {
    const { provider } = setup();
    await provider.load();
    const s = provider.get("character", "s", 1, { clip: "dance", timeMs: 10_000 });
    const n = SHEET.clips["idle-wait"].frames.S.length;
    expect(s.src!.x / 224).toBe(Math.floor((10_000 * SHEET.clips["idle-wait"].fps) / 1000) % n);
  });
});

describe("CharacterProvider tint", () => {
  it("tints through the mask once per colour and view, not per frame", async () => {
    const { provider } = setup();
    await provider.load();
    for (let t = 0; t < 5_000; t += 16) {
      provider.get("character", "s", 1, { clip: "type", tint: "#E06C75", timeMs: t });
      provider.get("character", "e", 1, { clip: "type", tint: "#E06C75", timeMs: t });
      provider.get("character", "w", 1, { clip: "type", tint: "#E06C75", timeMs: t });
    }
    // S and E; W reuses E flipped.
    expect(provider.builds).toBe(2);
    provider.get("character", "s", 1, { clip: "type", tint: "#98C379" });
    expect(provider.builds).toBe(3);
  });

  it("composites mask, source-in tint, clip to the body, then multiply over the base", async () => {
    const { provider, canvas } = setup();
    await provider.load();
    const s = provider.get("character", "n", 1, { clip: "play", tint: "#C678DD" });
    const out = canvas.canvases.find((c) => c === (s.image as unknown))!;
    const paint = canvas.canvases[canvas.canvases.indexOf(out) + 1];
    const n = SHEET.clips.play.frames.N.length;
    const name = (img: unknown) => (img === MASK ? "mask" : img === BASE ? "base" : img === out ? "strip" : img === paint ? "paint" : "?");
    const steps = paint.ops.map((o) => `${o.op}:${o.op === "drawImage" ? name(o.args[0]) : o.fill}:${o.gco}`);
    // The clip to the body is ONE draw of the whole base strip: destination-in per cell would erase the other cells.
    expect(steps).toEqual([...Array(n).fill("drawImage:mask:source-over"), "fillRect:#c678dd:source-in", "drawImage:strip:destination-in"]);
    const final = out.ops.map((o) => `${name(o.args[0])}:${o.gco}`);
    expect(final).toEqual([...Array(n).fill("base:source-over"), "paint:multiply"]);
  });

  it("gives the same agent the same colour, and so the same tint, on every load", async () => {
    // A reload is a fresh provider; the colour is a pure function of the agent, so the tint fill matches.
    const fills = [];
    for (let reload = 0; reload < 3; reload++) {
      const { provider, canvas } = setup();
      await provider.load();
      provider.get("character", "s", 1, { clip: "play", tint: getAgentColor("Marvin") });
      fills.push(canvas.canvases[1].ops.find((o) => o.op === "fillRect")!.fill);
    }
    expect(new Set(fills).size).toBe(1);
    expect(fills[0]).toBe(getAgentColor("Marvin").toLowerCase());
    expect(getAgentColor("Marvin")).toBe(getAgentColor("Marvin"));
  });

  it("uses a neutral tint for a missing or malformed colour", async () => {
    const { provider, canvas } = setup();
    await provider.load();
    provider.get("character", "s", 1, { clip: "play", tint: "red; drop" });
    expect(canvas.canvases[1].ops.find((o) => o.op === "fillRect")!.fill).toBe("#9aa0a6");
  });

  it("evicts the least recently used strips past the byte cap", async () => {
    const strip = 224 * 354 * 4 * SHEET.clips.play.frames.S.length;
    const { provider } = setup({ cacheBytes: strip * 2 });
    await provider.load();
    const get = (tint: string) => provider.get("character", "s", 1, { clip: "play", tint });
    get("#111111");
    get("#222222");
    get("#111111");
    get("#333333"); // evicts #222222
    expect(provider.builds).toBe(3);
    get("#111111");
    expect(provider.builds).toBe(3);
    get("#222222");
    expect(provider.builds).toBe(4);
  });
});
