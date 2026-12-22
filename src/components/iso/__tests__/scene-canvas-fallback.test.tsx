// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlacedAgent } from "@/lib/pixel-scene-layout";

const assetState = vi.hoisted(() => ({
  failedFrames: [] as string[],
  // Sprite DPRs the scene asked prop frames for, in order; `onLoad` runs as each request settles.
  loads: [] as number[],
  onLoad: undefined as ((dpr: number) => void) | undefined,
}));
vi.mock("@/lib/iso/assets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/iso/assets")>();
  return {
    ...actual,
    createAssetProvider: () => ({
      provider: new actual.PlaceholderProvider(),
      load: async (dpr: number) => {
        assetState.loads.push(dpr);
        assetState.onLoad?.(dpr);
      },
      failedFrames: () => assetState.failedFrames,
    }),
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
  assetState.onLoad = undefined;
  resetSceneAssetsForTests();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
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
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const onFallback = vi.fn();
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
    throwing = true;
    tick();
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledWith("render", expect.objectContaining({ message: "boom" }));
    expect(frames).toHaveLength(0);
  });

  it("reports 'sprites' once the assets settle with a failed frame", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    assetState.failedFrames = ["/iso/props/desk-a/0@1x.png"];
    const onFallback = vi.fn();
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
    await act(async () => {});
    expect(onFallback).toHaveBeenCalledWith("sprites");
  });

  // The dialog's canvas (900 CSS px here) shows the scene well under the art's size, so 1x frames cover DPR 2 too.
  it.each([1, 2])("asks once, for a scale the 1x frames cover, when the scene is drawn small (DPR %i)", async (dpr) => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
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
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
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
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(0);
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} />);
    await act(async () => {});
    tick();
    expect(assetState.loads).toEqual([]);
  });

  it("asks for a higher scale once when a DPR change takes the scene past 1x, and stays isometric when it loads", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    // Wide enough to draw the scene at the art's full size.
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

  it("reports 'sprites' when a frame of a higher scale fetched later fails", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WIDE);
    assetState.onLoad = (dpr) => {
      if (dpr === 2) assetState.failedFrames = ["/iso/props/desk-a/0@2x.png"];
    };
    const onFallback = vi.fn();
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
    await act(async () => {});
    tick();
    expect(onFallback).not.toHaveBeenCalled();
    vi.stubGlobal("devicePixelRatio", 2);
    tick();
    await act(async () => {});
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledWith("sprites");
  });

  it("does not report a late sprite failure after the scene unmounts", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    assetState.failedFrames = ["/iso/props/desk-a/0@1x.png"];
    const onFallback = vi.fn();
    const view = render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
    view.unmount();
    await act(async () => {});
    expect(onFallback).not.toHaveBeenCalled();
  });

  it("does not fall back when the context exists, drawing succeeds and every sprite loaded", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const onFallback = vi.fn();
    render(<SceneCanvas agents={agents} countText="1 agent" labels={labels} onFallback={onFallback} />);
    await act(async () => {});
    tick();
    expect(onFallback).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
  });
});
