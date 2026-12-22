// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlacedAgent } from "@/lib/pixel-scene-layout";

const assetState = vi.hoisted(() => ({ failedFrames: [] as string[] }));
vi.mock("@/lib/iso/assets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/iso/assets")>();
  return {
    ...actual,
    createAssetProvider: () => ({
      provider: new actual.PlaceholderProvider(),
      ready: Promise.resolve(),
      failedFrames: () => assetState.failedFrames,
    }),
  };
});

import { SceneCanvas, resetSceneAssetsForTests } from "@/components/iso/scene-canvas";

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
