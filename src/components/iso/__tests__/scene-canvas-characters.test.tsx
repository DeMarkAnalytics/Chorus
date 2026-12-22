// @vitest-environment jsdom
// SceneCanvas with the character atlases loaded (the other scene tests run with them failing, so agents draw as 2D sprites).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SceneCanvas } from "@/components/iso/scene-canvas";
import { buildLayout, tileCentre } from "@/lib/iso/layout";
import { PX_PER_M, gridToScreen } from "@/lib/iso/projection";
import { fitScene } from "@/lib/iso/scene";
import type { PlacedAgent } from "@/lib/pixel-scene-layout";

const spies = vi.hoisted(() => ({ merges: 0, characterGets: 0, failAfter: Infinity }));

vi.mock("@/lib/iso/depth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/iso/depth")>();
  return { ...actual, mergeDrawables: (...args: Parameters<typeof actual.mergeDrawables>) => (spies.merges++, actual.mergeDrawables(...args)) };
});

// A provider whose atlases are loaded: characters come back as atlas sprites, everything else from the 2D placeholder.
vi.mock("@/lib/iso/assets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/iso/assets")>();
  class LoadedCharacters {
    status = "ready";
    private readonly fallback: import("@/lib/iso/assets").AssetProvider;
    constructor(o: { fallback: import("@/lib/iso/assets").AssetProvider }) {
      this.fallback = o.fallback;
    }
    load() {
      return Promise.resolve();
    }
    get(id: string, facing: import("@/lib/iso/assets").Facing, dpr: number, opts?: import("@/lib/iso/assets").AssetOptions) {
      if (id !== "character" || this.status !== "ready") return this.fallback.get(id, facing, dpr, opts);
      spies.characterGets++;
      // Tinting failing partway through a frame: this and every later request fall back to the 2D sprite.
      if (spies.characterGets > spies.failAfter) {
        this.status = "failed";
        return this.fallback.get(id, facing, dpr, opts);
      }
      return { image: { atlas: true }, w: 224, h: 354, anchor: { x: 112, y: 310 }, dpr: 1, source: "character", src: { x: 0, y: 0 } };
    }
  }
  return { ...actual, CharacterProvider: LoadedCharacters };
});

const labels = { desks: "Desks", waiting: "Waiting", library: "Library", whiteboards: "Whiteboards", arcade: "Arcade" };
const CSS_WIDTH = 900;

const calls: Array<{ name: string; args: unknown[] }> = [];
const ctx = new Proxy({} as Record<string, unknown>, {
  get(target, name: string) {
    if (!(name in target)) {
      target[name] = (...args: unknown[]) => {
        calls.push({ name, args });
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

let frame: FrameRequestCallback;
let time: number;
let width = CSS_WIDTH;

beforeEach(() => {
  calls.length = 0;
  spies.merges = 0;
  spies.characterGets = 0;
  spies.failAfter = Infinity;
  time = 0;
  width = CSS_WIDTH;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => ((frame = cb), 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no prop manifest in tests")));
  vi.stubGlobal("devicePixelRatio", 1);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const agent = (key: string, home: number): PlacedAgent => ({ key, name: key, activity: "working", zone: "workstation", home });

function tick(ms = 16) {
  time += ms;
  act(() => frame(time));
}

const atlasDraws = () => calls.filter((c) => c.name === "drawImage" && (c.args[0] as { atlas?: boolean }).atlas).length;

async function settle() {
  // Let the loaded provider's ready promise mark the scene dirty.
  await act(async () => {});
  tick();
}

describe("SceneCanvas with character atlases", () => {
  it("keeps playing clips while agents stand still, at the clip rate, without re-sorting the scene", async () => {
    render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0), agent("b", 1)]} />);
    await settle();
    const merges = spies.merges;
    const drawn = atlasDraws();
    expect(drawn).toBeGreaterThan(0);
    // Within one clip interval nothing redraws; past it the characters draw again.
    tick(16);
    expect(atlasDraws()).toBe(drawn);
    tick(100);
    expect(atlasDraws()).toBe(drawn + 2);
    tick(100);
    expect(atlasDraws()).toBe(drawn + 4);
    // Clip-only frames reuse the depth order (and tag placement) of the last frame that moved something.
    expect(spies.merges).toBe(merges);
  });

  it("re-sorts as soon as an agent moves", async () => {
    const { rerender } = render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0)]} />);
    await settle();
    const merges = spies.merges;
    rerender(<SceneCanvas countText="" labels={labels} agents={[{ ...agent("a", 0), activity: "idle", zone: "arcade" }]} />);
    tick(16);
    tick(16);
    expect(spies.merges).toBeGreaterThan(merges);
  });

  it("stops redrawing for clips when the scene is too small to see them move", async () => {
    width = 60;
    render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0), agent("b", 1)]} />);
    await settle();
    const drawn = atlasDraws();
    tick(500);
    tick(500);
    expect(atlasDraws()).toBe(drawn);
  });

  it("does not animate under reduced motion", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0)]} />);
    await settle();
    const drawn = atlasDraws();
    tick(500);
    expect(atlasDraws()).toBe(drawn);
  });

  it("selects an agent from a click on the atlas character's upper body, above where the 2D sprite's target ends", async () => {
    const onAgentsSelect = vi.fn();
    // Standing agents (the play clip): a seated clip's name tag would sit low enough to take this click itself.
    const idle = (key: string, home: number): PlacedAgent => ({ key, name: key, activity: "idle", zone: "arcade", home });
    // Homes in different banks of cabinets: the players of one bank stand shoulder to shoulder, and a click there lists both.
    render(<SceneCanvas countText="" labels={labels} agents={[idle("a", 0), idle("b", 3)]} onAgentsSelect={onAgentsSelect} />);
    await settle();
    const layout = buildLayout(2);
    const view = fitScene(layout.bounds, CSS_WIDTH);
    const slot = layout.zones.arcade.slots[0];
    const c = tileCentre(slot.tx, slot.ty);
    const scale = view.camera.pxPerM / PX_PER_M;
    // Top of each click target above the feet, in screen px: the 2D sprite's (or the 36 px minimum) and the atlas one's.
    const placeholderTop = Math.max(36, (1.2 * 155.88 + 8) * scale);
    const atlasTop = (1.78 * 155.88 + 8) * scale;
    const tagBottom = (1.72 * 155.88 + 3) * scale;
    const feet = gridToScreen(c.gx, c.gy, 0, view.camera);
    const above = (placeholderTop + Math.min(atlasTop, tagBottom)) / 2;
    expect(above).toBeGreaterThan(placeholderTop + 1);
    vi.spyOn(screen.getByTestId("pixel-canvas"), "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: CSS_WIDTH, height: view.height } as DOMRect);
    fireEvent.click(screen.getByTestId("pixel-canvas"), { clientX: feet.sx, clientY: feet.sy - above });
    expect(onAgentsSelect).toHaveBeenLastCalledWith(["a"]);
  });
  it("redraws the whole scene as 2D sprites at once when tinting fails partway through a frame", async () => {
    // Two agents: the first draws from the atlas, the provider fails on the second.
    spies.failAfter = 1;
    render(<SceneCanvas countText="" labels={labels} agents={[agent("a", 0), agent("b", 1)]} />);
    await settle();
    expect(atlasDraws()).toBe(1);
    // The very next frame repaints without waiting for anything to move: no atlas sprite in it.
    calls.length = 0;
    tick(16);
    expect(calls.filter((c) => c.name === "drawImage").length).toBeGreaterThan(0);
    expect(atlasDraws()).toBe(0);
    // And then the scene is still: nothing walks, and clips no longer drive redraws.
    calls.length = 0;
    tick(500);
    expect(calls.filter((c) => c.name === "drawImage").length).toBe(0);
  });
});
