// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlacedAgent } from "@/lib/pixel-scene-layout";

const assetState = vi.hoisted(() => ({
  failedFrames: [] as string[],
  // Sprite DPRs the scene asked prop frames for, in order.
  loads: [] as number[],
  // Set to run the real manifest provider instead of the stub: every frame URL this matches fails to load.
  realFailing: null as null | ((url: string) => boolean),
}));
vi.mock("@/lib/iso/assets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/iso/assets")>();
  // Baked scales 1 and 2, as the real manifest has.
  const frames = Object.fromEntries([1, 2].map((d) => [`0@${d}`, { src: `desk-a/0@${d}x.png`, w: 64 * d, h: 64 * d, anchor: { x: 32 * d, y: 48 * d } }]));
  const manifest = { version: 1, dprs: [1, 2], facings: [0], props: { "desk-a": { footprint: { w: 1, d: 1 }, frames } } };
  return {
    ...actual,
    createAssetProvider: (options: Parameters<typeof actual.createAssetProvider>[0]) => {
      const failing = assetState.realFailing;
      if (failing) {
        const real = actual.createAssetProvider({
          ...options,
          manifest: {
            manifestUrl: "/iso/props/sprites.json",
            onWarn: () => {},
            fetchJson: async () => manifest,
            loadImage: async (url: string) => {
              if (failing(url)) throw new Error("decode failed");
              return { url } as unknown as CanvasImageSource;
            },
          },
        });
        return { ...real, load: (dpr: number) => (assetState.loads.push(dpr), real.load(dpr)) };
      }
      return {
        provider: new actual.PlaceholderProvider(),
        load: async (dpr: number) => {
          assetState.loads.push(dpr);
          return dpr > 1 ? 2 : 1;
        },
        failedFrames: () => assetState.failedFrames,
      };
    },
  };
});

import { SceneCanvas, resetSceneAssetsForTests } from "@/components/iso/scene-canvas";
import { PlaceholderProvider } from "@/lib/iso/assets";

// A canvas this wide (CSS px) draws a one-agent scene at the art's full size, the most a scene is ever scaled to.
const WIDE = 20_000;

const labels = { desks: "Desks", waiting: "Waiting", library: "Library", whiteboards: "Whiteboards", arcade: "Arcade" };
const agents: PlacedAgent[] = [{ key: "a", name: "a", activity: "working", zone: "workstation", home: 0 }];

// A context whose every call is a no-op, or throws once `throwing` is set.
let throwing = false;
const ctx = new Proxy({} as Record<string, unknown>, {
  get(target, name: string) {
    if (!(name in target)) {
      target[name] = () => {
        if (throwing) throw new Error("boom");
        return name === "measureText" ? { width: 40 } : undefined;
      };
    }
    return target[name];
  },
  set(target, name: string, value) {
    target[name] = value;
    return true;
  },
});

let frames: FrameRequestCallback[];
function tick() {
  const pending = frames;
  frames = [];
  act(() => pending.forEach((cb) => cb(16)));
}

beforeEach(() => {
  throwing = false;
  frames = [];
  assetState.failedFrames = [];
  assetState.loads = [];
  assetState.realFailing = null;
  resetSceneAssetsForTests();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => (frames.push(cb), frames.length));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("devicePixelRatio", 1);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("SceneCanvas automatic fallback triggers", () => {
  it("reports 'canvas' and starts no draw loop when the 2D context is unavailable", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const onFallback = vi.fn();
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
    expect(onFallback).toHaveBeenCalledWith("canvas");
    expect(frames).toHaveLength(0);
  });

  it("reports 'render' with the error and stops the loop when drawing throws", () => {
    const onFallback = vi.fn();
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
    throwing = true;
    tick();
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledWith("render", expect.objectContaining({ message: "boom" }));
    expect(frames).toHaveLength(0);
  });

  it("reports 'sprites' once the assets settle with a failed frame", async () => {
    assetState.failedFrames = ["/iso/props/desk-a/0@1x.png"];
    const onFallback = vi.fn();
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
    await act(async () => {});
    expect(onFallback).toHaveBeenCalledWith("sprites");
  });

  // The dialog's canvas (900 CSS px here) shows the scene well under the art's size, so 1x frames cover DPR 2 too.
  it.each([1, 2])("asks once, for a scale the 1x frames cover, when the scene is drawn small (DPR %i)", async (dpr) => {
    vi.stubGlobal("devicePixelRatio", dpr);
    const onFallback = vi.fn();
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
    await act(async () => {});
    tick();
    tick();
    expect(assetState.loads).toHaveLength(1);
    expect(assetState.loads[0]).toBeGreaterThan(0);
    expect(assetState.loads[0]).toBeLessThanOrEqual(1);
    expect(onFallback).not.toHaveBeenCalled();
  });

  it("asks for the scale the renderer draws at: scene scale x DPR", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const drawn: number[] = [];
    const get = PlaceholderProvider.prototype.get;
    vi.spyOn(PlaceholderProvider.prototype, "get").mockImplementation(function (this: PlaceholderProvider, id, facing, dpr, opts) {
      if (id.startsWith("desk")) drawn.push(dpr);
      return get.call(this, id, facing, dpr, opts);
    });
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} />);
    await act(async () => {});
    tick();
    expect(drawn.length).toBeGreaterThan(0);
    expect(new Set(drawn)).toEqual(new Set(assetState.loads));
  });

  it("asks for nothing before the canvas has a width", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(0);
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} />);
    await act(async () => {});
    tick();
    expect(assetState.loads).toEqual([]);
  });

  it("asks for a higher scale once when a DPR change takes the scene past 1x, and stays isometric when it loads", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WIDE);
    const onFallback = vi.fn();
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
    await act(async () => {});
    tick();
    vi.stubGlobal("devicePixelRatio", 2);
    tick();
    tick();
    await act(async () => {});
    expect(assetState.loads).toEqual([1, 2]);
    expect(onFallback).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
  });

  it("asks for a higher scale when a resize takes the scene past 1x", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    let resized: (() => void) | undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          resized = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} />);
    await act(async () => {});
    tick();
    expect(assetState.loads).toHaveLength(1);
    expect(assetState.loads[0]).toBeLessThanOrEqual(1);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WIDE);
    resized?.();
    tick();
    expect(assetState.loads).toHaveLength(2);
    expect(assetState.loads[1]).toBe(2);
  });

  it("asks for a higher scale when a smaller roster takes the scene past 1x", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    // At this width a crowded office is drawn under half size (1x frames cover DPR 2) and a sparse one above it.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(4000);
    const crowd: PlacedAgent[] = Array.from({ length: 40 }, (_, i) => ({ key: `a${i}`, name: `a${i}`, activity: "working", zone: "workstation", home: i }));
    const view = render(<SceneCanvas agents={crowd} countText="40 agents" labels={labels} />);
    await act(async () => {});
    tick();
    expect(assetState.loads).toHaveLength(1);
    expect(assetState.loads[0]).toBeLessThanOrEqual(1);
    view.rerender(<SceneCanvas agents={agents} countText="1 agent" labels={labels} />);
    tick();
    expect(assetState.loads).toHaveLength(2);
    expect(assetState.loads[1]).toBeGreaterThan(1);
  });

  it("reports no failure when a new request is covered by the scale already held", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WIDE);
    const onFallback = vi.fn();
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
    await act(async () => {});
    tick();
    // A frame "fails" after the 2x frames settled; only a newly settled scale reads the failures.
    assetState.failedFrames = ["/iso/props/desk-a/0@2x.png"];
    vi.stubGlobal("devicePixelRatio", 1.5);
    tick();
    await act(async () => {});
    expect(assetState.loads).toEqual([2, 1.5]);
    expect(onFallback).not.toHaveBeenCalled();
  });

  // The provider is the real one from here on: which failures count is its rule.
  it("stays isometric with the furniture it has when a frame of a sharper scale fetched later fails", async () => {
    assetState.realFailing = (url) => url.endsWith("@2x.png");
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WIDE);
    const onFallback = vi.fn();
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
    await act(async () => {});
    tick();
    expect(onFallback).not.toHaveBeenCalled();
    // The 1x frames have settled cleanly; the 2x frame fails once the scene asks for that scale.
    vi.stubGlobal("devicePixelRatio", 2);
    tick();
    await act(async () => {});
    tick();
    expect(assetState.loads).toEqual([1, 2]);
    // The sharper scale is dropped, and the scene goes on with the scale it draws: no notice, no flat view.
    expect(onFallback).not.toHaveBeenCalled();
  });

  it("still reports 'sprites' when a frame of the first scale fails, also when that is the sharper one", async () => {
    for (const dpr of [1, 2]) {
      resetSceneAssetsForTests();
      assetState.loads = [];
      assetState.realFailing = (url) => url.endsWith(`@${dpr}x.png`);
      vi.stubGlobal("devicePixelRatio", dpr);
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WIDE);
      const onFallback = vi.fn();
      const view = render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
      await act(async () => {});
      tick();
      expect(assetState.loads).toEqual([dpr]);
      expect(onFallback).toHaveBeenCalledTimes(1);
      expect(onFallback).toHaveBeenCalledWith("sprites");
      view.unmount();
      // The stubbed cancelAnimationFrame cancels nothing: drop the frame the unmounted scene had asked for.
      frames = [];
    }
  });

  it("does not report a late sprite failure after the scene unmounts", async () => {
    assetState.failedFrames = ["/iso/props/desk-a/0@1x.png"];
    const onFallback = vi.fn();
    const view = render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
    view.unmount();
    await act(async () => {});
    expect(onFallback).not.toHaveBeenCalled();
  });

  it("does not fall back when the context exists, drawing succeeds and every sprite loaded", async () => {
    const onFallback = vi.fn();
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
    await act(async () => {});
    tick();
    expect(onFallback).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
  });
});
