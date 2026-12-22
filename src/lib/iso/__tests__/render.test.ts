import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CharacterProvider, PlaceholderProvider } from "@/lib/iso/assets";
import { fakeCanvasFactory } from "@/lib/iso/assets/__tests__/fake-canvas";
import { CLIP_HEAD_M } from "@/lib/iso/characters";
import { mergeDrawables } from "@/lib/iso/depth";
import { buildLayout, tileCentre } from "@/lib/iso/layout";
import type { AgentPose } from "@/lib/iso/motion";
import type { Facing8 } from "@/lib/iso/path";
import { gridToScreen } from "@/lib/iso/projection";
import { drawItems, type Assets } from "@/lib/iso/render";
import { AGENT_HEIGHT_M, agentItem, buildStatics, fitScene, type AgentItem } from "@/lib/iso/scene";
import type { AgentActivity } from "@/lib/agent-activity";

const SHEET = JSON.parse(readFileSync(join(process.cwd(), "public/iso/characters/characters.json"), "utf8"));
const labels = { desks: "Desks", library: "Library", whiteboards: "Whiteboards", arcade: "Arcade" };

interface Call {
  name: string;
  args: unknown[];
}

// The scene context: records calls; sprite bitmaps come from the providers' own fake canvases.
function sceneCtx() {
  const calls: Call[] = [];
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
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

// Strip canvases for the character atlas: recording enough to tell them apart from prop bitmaps.
const stripCanvas = ((w: number, h: number) => ({
  width: w,
  height: h,
  strip: true,
  getContext: () => ({ drawImage() {}, fillRect() {}, globalCompositeOperation: "", fillStyle: "" }),
})) as unknown as ConstructorParameters<typeof CharacterProvider>[0]["createCanvas"];

async function makeAssets(atlas: "ok" | "broken") {
  const fake = fakeCanvasFactory();
  const placeholder = new PlaceholderProvider({ createCanvas: fake.create });
  const onWarn = vi.fn();
  const characters = new CharacterProvider({
    fallback: placeholder,
    fetchJson: async () => (atlas === "ok" ? structuredClone(SHEET) : Promise.reject(new Error("404"))),
    loadImage: async () => ({}) as CanvasImageSource,
    createCanvas: stripCanvas,
    onWarn,
  });
  await characters.load();
  const assets: Assets = { props: placeholder, actors: characters };
  return { assets, onWarn };
}

const pose = (key: string, gx: number, gy: number, facing: Facing8 = "s", walking = false): AgentPose => ({ key, gx, gy, facing, walking, step: 0 });

function frame(assets: Assets, agents: AgentItem[], now?: number) {
  const layout = buildLayout(agents.length);
  const view = fitScene(layout.bounds, 1200);
  const { ctx, calls } = sceneCtx();
  const order = mergeDrawables(buildStatics(layout), agents);
  drawItems({ ctx, layout, labels, view, dpr: 1, assets, order, selected: new Set(), now });
  return { calls, order, view };
}

const isStrip = (c: Call) => c.name === "drawImage" && (c.args[0] as { strip?: boolean }).strip === true;

describe("drawItems with character atlases", () => {
  it("draws each character in its depth-sorted place among the props", async () => {
    const { assets } = await makeAssets("ok");
    const layout = buildLayout(2);
    const seat = layout.zones.workstation.slots[0];
    const c = tileCentre(seat.tx, seat.ty);
    const agent = agentItem(pose("a", c.gx, c.gy, seat.facing), "Ann", 1, "working");
    const { calls, order } = frame(assets, [agent, agentItem(pose("b", 0.5, 0.5), "Bo", 1, "idle")]);
    // One drawImage per prop/wall and per character, in `order`, before the tags.
    const sprites = calls.filter((x) => x.name === "drawImage").slice(0, order.length);
    order.forEach((item, i) => expect(isStrip(sprites[i])).toBe(item.kind === "agent"));
    // The occupant draws after its chair, so the chair cannot cover it.
    const at = order.indexOf(agent);
    const chair = order.findIndex((d) => d.id === "workstation:0:chair");
    expect(chair).toBeGreaterThanOrEqual(0);
    expect(chair).toBeLessThan(at);
  });

  it("draws every name tag after all props and characters, above the clip's head height", async () => {
    const { assets } = await makeAssets("ok");
    const agents = [agentItem(pose("a", 2.5, 5.5), "Ann", 1, "working"), agentItem(pose("b", 3.5, 5.5), "Bo", 1, "idle")];
    const { calls, order, view } = frame(assets, agents);
    const draws = calls.filter((x) => x.name === "drawImage");
    const tags = draws.slice(order.length);
    expect(tags).toHaveLength(2);
    expect(draws.slice(0, order.length).every((d) => !tags.includes(d))).toBe(true);
    // Tag bottom (anchor y plus its drawn height) sits just above the head for each agent's clip.
    const tagBottom = (d: Call) => (d.args[2] as number) + (d.args[4] as number);
    const head = (a: AgentItem, m: number) => gridToScreen(a.pose.gx, a.pose.gy, m, view.camera).sy;
    const byX = [...tags].sort((p, q) => (p.args[1] as number) - (q.args[1] as number));
    const [left, right] = [...agents].sort((p, q) => gridToScreen(p.gx, p.gy, 0, view.camera).sx - gridToScreen(q.gx, q.gy, 0, view.camera).sx);
    expect(tagBottom(byX[0])).toBeCloseTo(head(left, CLIP_HEAD_M[left.activity === "working" ? "type" : "play"]) - 3, 3);
    expect(tagBottom(byX[1])).toBeCloseTo(head(right, CLIP_HEAD_M[right.activity === "working" ? "type" : "play"]) - 3, 3);
  });

  it("mirrors SW, W and NW about the anchor and draws the other headings unmirrored", async () => {
    const { assets } = await makeAssets("ok");
    for (const facing of ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const) {
      const { calls } = frame(assets, [agentItem(pose("a", 3.5, 5.5, facing, true), "Ann", 1, "working")]);
      const flips = calls.filter((c) => c.name === "scale" && c.args[0] === -1 && c.args[1] === 1);
      expect(flips.length, facing).toBe(["sw", "w", "nw"].includes(facing) ? 1 : 0);
    }
  });

  it("plays the walk clip while walking and the state's clip when standing, advancing with the clock", async () => {
    const { assets } = await makeAssets("ok");
    const srcX = (activity: AgentActivity, walking: boolean, now?: number) => {
      const { calls } = frame(assets, [agentItem(pose("a", 3.5, 5.5, "s", walking), "Ann", 1, activity)], now);
      return calls.find(isStrip)!.args[1] as number;
    };
    // A still scene (reduced motion) holds frame 0; a running clock moves on.
    expect(srcX("idle", false)).toBe(0);
    const seen = new Set([0, 250, 500, 750, 1000, 1250].map((t) => srcX("idle", false, t)));
    expect(seen.size).toBeGreaterThan(1);
    expect(srcX("idle", true)).toBe(0);
  });
});

describe("drawItems fallback", () => {
  it("draws agents as the 2D sprite, tags at the 2D height, without throwing, after one warning", async () => {
    const { assets, onWarn } = await makeAssets("broken");
    const agents = [agentItem(pose("a", 3.5, 5.5, "w", true), "Ann", 1, "planning")];
    for (let t = 0; t < 3; t++) {
      const { calls, order, view } = frame(assets, agents, t * 100);
      expect(calls.some(isStrip)).toBe(false);
      expect(calls.some((c) => c.name === "scale" && c.args[0] === -1)).toBe(false);
      const tag = calls.filter((x) => x.name === "drawImage")[order.length];
      const bottom = (tag.args[2] as number) + (tag.args[4] as number);
      expect(bottom).toBeCloseTo(gridToScreen(3.5, 5.5, AGENT_HEIGHT_M, view.camera).sy - 3, 3);
    }
    expect(onWarn).toHaveBeenCalledTimes(1);
  });
});
