// The parts of a frame that the scene keeps as pictures while it is zoomed or moved: what a picture holds, what is
// still drawn onto one, and when a picture around an agent has to be drawn again.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CharacterProvider, PlaceholderProvider, footprintRadii } from "@/lib/iso/assets";
import { fakeCanvasFactory } from "@/lib/iso/assets/__tests__/fake-canvas";
import { mergeDrawables } from "@/lib/iso/depth";
import { buildLayout } from "@/lib/iso/layout";
import type { AgentPose } from "@/lib/iso/motion";
import { PX_PER_M, gridToScreen } from "@/lib/iso/projection";
import { agentAreas, agentLook, drawFloor, drawItems, drawPicture, rectsTouch, type Assets } from "@/lib/iso/render";
import { agentItem, buildStatics, fitScene, type AgentItem, type SceneView } from "@/lib/iso/scene";
import { settledPose, targetAt } from "@/lib/iso/__tests__/settled";

const SHEET = JSON.parse(readFileSync(join(process.cwd(), "public/iso/characters/characters.json"), "utf8"));
const labels = { desks: "Desks", waiting: "Waiting", library: "Library", whiteboards: "Whiteboards", arcade: "Arcade" };

interface Call {
  name: string;
  args: unknown[];
}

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

const stripCanvas = ((w: number, h: number) => ({
  width: w,
  height: h,
  strip: true,
  getContext: () => ({ drawImage() {}, fillRect() {}, globalCompositeOperation: "", fillStyle: "" }),
})) as unknown as ConstructorParameters<typeof CharacterProvider>[0]["createCanvas"];

async function makeAssets(): Promise<Assets> {
  const placeholder = new PlaceholderProvider({ createCanvas: fakeCanvasFactory().create });
  const characters = new CharacterProvider({ fallback: placeholder, fetchJson: async () => structuredClone(SHEET), loadImage: async () => ({}) as CanvasImageSource, createCanvas: stripCanvas });
  await characters.load();
  return { props: placeholder, actors: characters };
}

const layout = buildLayout(20);
const statics = buildStatics(layout);
const fit = fitScene(layout.bounds, 1200);
// The same scene three times as large, moved so that the agent at the first desk is in the middle of a 900 x 600 view.
const desk = settledPose(targetAt(layout, "workstation", 0));
const zoomed = ((): SceneView => {
  const pxPerM = fit.camera.pxPerM * 3;
  const at = gridToScreen(desk.gx, desk.gy, 0, { pxPerM, originX: 0, originY: 0 });
  return { camera: { pxPerM, originX: Math.round(450 - at.sx), originY: Math.round(300 - at.sy) }, width: 900, height: 600 };
})();
const seated = (key = "a", name = "Ann"): AgentItem => agentItem({ ...desk, key }, name, 1, "working", true);
const standing = (key: string, gx: number, gy: number, more: Partial<AgentPose> = {}): AgentItem => agentItem({ key, gx, gy, gz: 0, facing: "s", walking: false, step: 0, ...more }, key, 1, "idle", true);

const isStrip = (c: Call) => c.name === "drawImage" && (c.args[0] as { strip?: boolean }).strip === true;
const images = (calls: Call[]) => calls.filter((c) => c.name === "drawImage");
const props = (calls: Call[]) => images(calls).filter((c) => !isStrip(c));
const ellipses = (calls: Call[]) => calls.filter((c) => c.name === "ellipse");
const texts = (calls: Call[]) => calls.filter((c) => c.name === "fillText");

describe("drawPicture", () => {
  it("draws the floor and then the room, and neither name tags nor labels", async () => {
    const assets = await makeAssets();
    const floor = sceneCtx();
    drawFloor(floor.ctx, layout, fit, 1, assets);
    const room = sceneCtx();
    drawPicture({ ctx: room.ctx, layout, view: fit, dpr: 1, assets, order: statics });
    expect(room.calls.slice(0, floor.calls.length)).toEqual(floor.calls);
    // Every prop after the floor, each standing one with its shadow.
    expect(images(room.calls)).toHaveLength(images(floor.calls).length + statics.length);
    expect(ellipses(room.calls)).toHaveLength(statics.filter((s) => s.kind === "prop" && !s.mounted).length);
    expect(texts(room.calls)).toHaveLength(0);
    expect(room.calls.some(isStrip)).toBe(false);
  });

  it("draws the agents of its order where the frame draws them, the selected one with its ring", async () => {
    const assets = await makeAssets();
    const order = mergeDrawables(statics, [seated()]);
    const frame = sceneCtx();
    drawFloor(frame.ctx, layout, fit, 1, assets);
    drawItems({ ctx: frame.ctx, layout, labels, view: fit, dpr: 1, assets, order, selected: new Set(["a"]), now: 500, atlas: true });
    const picture = sceneCtx();
    drawPicture({ ctx: picture.ctx, layout, view: fit, dpr: 1, assets, order, selected: new Set(["a"]), now: 500, atlas: true });
    // The frame goes on with tags and labels; up to there the two are the same calls.
    expect(frame.calls.slice(0, picture.calls.length)).toEqual(picture.calls);
    expect(frame.calls.length).toBeGreaterThan(picture.calls.length);
    expect(picture.calls.filter(isStrip).length).toBeGreaterThan(0);
    expect(picture.calls.filter((c) => c.name === "stroke")).toHaveLength(1);
    // Nobody is selected unless the caller says so.
    const plain = sceneCtx();
    drawPicture({ ctx: plain.ctx, layout, view: fit, dpr: 1, assets, order });
    expect(plain.calls.filter((c) => c.name === "stroke")).toHaveLength(0);
  });

  it("leaves out what lies outside a part of the scene when it is told to", async () => {
    const assets = await makeAssets();
    const order = mergeDrawables(statics, [seated(), standing("far", desk.gx + 9, desk.gy + 9)]);
    const whole = sceneCtx();
    drawPicture({ ctx: whole.ctx, layout, view: zoomed, dpr: 1, assets, order });
    const part = sceneCtx();
    drawPicture({ ctx: part.ctx, layout, view: zoomed, dpr: 1, assets, order, cull: true });
    expect(images(part.calls).length).toBeLessThan(images(whole.calls).length);
    expect(images(part.calls).length).toBeGreaterThan(0);
    // The agent at the desk in the middle is drawn, the one far outside is not.
    const strips = (calls: Call[]) => calls.filter(isStrip).length;
    expect(strips(part.calls)).toBeGreaterThan(0);
    expect(strips(part.calls)).toBeLessThan(strips(whole.calls));
  });

  it("draws in two steps what it draws in one: the floor and the order up to an item, then the order from that item on", async () => {
    const assets = await makeAssets();
    // Two agents close together, the first one seated behind its desk.
    const order = mergeDrawables(statics, [seated(), standing("b", desk.gx + 0.6, desk.gy + 0.4)]);
    const first = order.findIndex((item) => item.kind === "agent");
    expect(first).toBeGreaterThan(0);
    const input = { layout, view: zoomed, dpr: 1, assets, order, selected: new Set(["a"]), now: 500, cull: true, atlas: true };
    const one = sceneCtx();
    drawPicture({ ctx: one.ctx, ...input });
    const two = sceneCtx();
    drawPicture({ ctx: two.ctx, ...input, to: first });
    const behind = two.calls.length;
    drawPicture({ ctx: two.ctx, ...input, from: first });
    expect(two.calls).toEqual(one.calls);
    // The first step is the room behind the agents, the second has the agents and no floor.
    expect(behind).toBeGreaterThan(0);
    expect(two.calls.slice(0, behind).some(isStrip)).toBe(false);
    expect(two.calls.slice(behind).filter(isStrip).length).toBe(one.calls.filter(isStrip).length);
    expect(one.calls.filter(isStrip).length).toBeGreaterThan(1);
    // The same from an item further on: the furniture between the two steps is drawn once, shadows and all.
    const later = order.length - 3;
    const again = sceneCtx();
    drawPicture({ ctx: again.ctx, ...input, to: later });
    drawPicture({ ctx: again.ctx, ...input, from: later });
    expect(again.calls).toEqual(one.calls);
  });
});

describe("drawItems onto a stretched picture of the room", () => {
  it("draws the agents inside their rectangles and only the furniture in front of them again", async () => {
    const assets = await makeAssets();
    const order = mergeDrawables(statics, [seated()]);
    const areas = agentAreas(zoomed, order, 1);
    const over = areas.map((area) => area.rect);
    const { ctx, calls } = sceneCtx();
    const tags = drawItems({ ctx, layout, labels, view: zoomed, dpr: 1, assets, order, selected: new Set(), now: 0, cull: true, atlas: true, over });
    // Clipped to the rectangles before anything is drawn, and no longer for the tags.
    const clip = calls.findIndex((c) => c.name === "clip");
    expect(calls.slice(0, clip + 1).map((c) => c.name)).toEqual(["save", "beginPath", "rect", "clip"]);
    expect(calls[2].args).toEqual([over[0].x, over[0].y, over[0].w, over[0].h]);
    const firstImage = calls.findIndex((c) => c.name === "drawImage");
    expect(firstImage).toBeGreaterThan(clip);
    // The agent is drawn with its own shadow; the picture has the shadows of the furniture already.
    expect(calls.filter(isStrip).length).toBeGreaterThan(0);
    expect(ellipses(calls)).toHaveLength(1);
    // The desk the agent is pulled up to is drawn again, after the agent; furniture elsewhere and behind it is not.
    const firstStrip = calls.findIndex(isStrip);
    const again = props(calls.slice(0, calls.findLastIndex((c) => c.name === "restore" && calls.indexOf(c) > firstStrip)));
    const direct = sceneCtx();
    drawItems({ ctx: direct.ctx, layout, labels, view: zoomed, dpr: 1, assets, order, selected: new Set(), now: 0, cull: true, atlas: true });
    expect(props(direct.calls).length).toBeGreaterThan(props(calls).length);
    expect(again.length).toBeGreaterThan(0);
    for (const prop of again) expect(calls.indexOf(prop)).toBeGreaterThan(firstStrip);
    // Name tags are placed and drawn as in a frame drawn directly.
    expect(tags).toEqual(direct.calls.length ? drawItems({ ctx: sceneCtx().ctx, layout, labels, view: zoomed, dpr: 1, assets, order, selected: new Set(), now: 0, cull: true, atlas: true }) : tags);
    expect(texts(calls).length).toBe(texts(direct.calls).length);
  });

  it("draws no furniture when no agent is in the scene", async () => {
    const assets = await makeAssets();
    const { ctx, calls } = sceneCtx();
    drawItems({ ctx, layout, labels, view: zoomed, dpr: 1, assets, order: statics, selected: new Set(), cull: true, over: [] });
    expect(images(calls)).toHaveLength(0);
    expect(ellipses(calls)).toHaveLength(0);
  });
});

describe("drawItems onto a frame that is drawn already", () => {
  it("draws only the name tags and labels, where a frame drawn directly puts them", async () => {
    const assets = await makeAssets();
    const order = mergeDrawables(statics, [seated(), standing("b", desk.gx + 1.5, desk.gy + 2)]);
    const direct = sceneCtx();
    const placed = drawItems({ ctx: direct.ctx, layout, labels, view: zoomed, dpr: 1, assets, order, selected: new Set(), now: 0, cull: true, atlas: true });
    const { ctx, calls } = sceneCtx();
    const tags = drawItems({ ctx, layout, labels, view: zoomed, dpr: 1, assets, order, selected: new Set(), now: 0, cull: true, atlas: true, drawn: true });
    expect(tags).toEqual(placed);
    expect(tags.size).toBe(2);
    expect(calls.some(isStrip)).toBe(false);
    expect(ellipses(calls)).toHaveLength(0);
    expect(calls.some((c) => c.name === "clip")).toBe(false);
    // What is left: one image per name tag in view, and the labels.
    expect(images(calls)).toHaveLength([...tags.values()].filter(({ rect }) => rect.x < zoomed.width && rect.y < zoomed.height && rect.x + rect.w > 0 && rect.y + rect.h > 0).length);
    expect(texts(calls)).toEqual(texts(direct.calls));
  });
});

describe("agentAreas", () => {
  it("gives every agent a rectangle that holds its body, its shadow and its ring, on whole device pixels", () => {
    const order = mergeDrawables(statics, [standing("s", desk.gx + 1.5, desk.gy + 2), standing("far", desk.gx + 30, desk.gy + 30)]);
    for (const dpr of [1, 2, 1.25]) {
      const areas = agentAreas(zoomed, order, dpr);
      expect(areas.map((a) => a.id).sort()).toEqual(["far", "s"]);
      const { rect, inView } = areas.find((a) => a.id === "s")!;
      expect(inView).toBe(true);
      const foot = gridToScreen(desk.gx + 1.5, desk.gy + 2, 0, zoomed.camera);
      const scale = zoomed.camera.pxPerM / PX_PER_M;
      // The atlas frame as the sheet gives it, around the feet at its anchor. The ring: the agent's footprint.
      const { frameSize, anchor } = SHEET as { frameSize: { w: number; h: number }; anchor: { x: number; y: number } };
      expect(rect.x).toBeLessThanOrEqual(foot.sx - anchor.x * scale);
      expect(rect.x + rect.w).toBeGreaterThanOrEqual(foot.sx + (frameSize.w - anchor.x) * scale);
      expect(rect.y).toBeLessThanOrEqual(foot.sy - anchor.y * scale);
      expect(rect.y + rect.h).toBeGreaterThanOrEqual(foot.sy + (frameSize.h - anchor.y) * scale);
      const ring = footprintRadii(0.5, 0.5, zoomed.camera);
      expect(rect.y + rect.h).toBeGreaterThanOrEqual(foot.sy + ring.ry + 1);
      for (const v of [rect.x, rect.y, rect.x + rect.w, rect.y + rect.h]) expect(v * dpr).toBeCloseTo(Math.round(v * dpr), 6);
    }
  });

  it("says which agents are out of view, and still gives their rectangles", () => {
    const order = mergeDrawables(statics, [seated(), standing("far", desk.gx + 30, desk.gy + 30)]);
    const areas = agentAreas(zoomed, order, 1);
    expect(areas.find((a) => a.id === "a")!.inView).toBe(true);
    const far = areas.find((a) => a.id === "far")!;
    expect(far.inView).toBe(false);
    expect(far.rect.w).toBeGreaterThan(0);
  });

  it("reaches as far as the shadow of the furniture drawn over the agent", () => {
    // A seat far wider than an agent, so that its shadow reaches past the agent's own rectangle.
    const wide = { ...statics.find((s) => s.kind === "prop" && !s.mounted && s.w && s.d)!, id: "wide-seat", gx: desk.gx + 1.5, gy: desk.gy + 2, w: 9, d: 9 };
    const alone = standing("s", wide.gx, wide.gy);
    const under = standing("s", wide.gx, wide.gy, { under: "wide-seat" });
    const plain = agentAreas(zoomed, [wide, alone], 1)[0].rect;
    const widened = agentAreas(zoomed, [under, wide], 1)[0].rect;
    const at = gridToScreen(wide.gx, wide.gy, 0, zoomed.camera);
    const { rx, ry } = footprintRadii(9, 9, zoomed.camera);
    expect(plain.w).toBeLessThan(2 * rx);
    expect(widened.x).toBeLessThanOrEqual(at.sx - rx);
    expect(widened.x + widened.w).toBeGreaterThanOrEqual(at.sx + rx);
    expect(widened.y + widened.h).toBeGreaterThanOrEqual(at.sy + ry);
    expect(widened.y).toBeLessThanOrEqual(at.sy - ry);
    // A shadow that stays inside the agent's own rectangle widens nothing.
    const small = { ...wide, w: 0.4, d: 0.4 };
    expect(agentAreas(zoomed, [under, small], 1)[0].rect).toEqual(plain);
    // Furniture that casts no shadow, or that is not in the scene, widens nothing.
    expect(agentAreas(zoomed, [under, { ...wide, mounted: true }], 1)[0].rect).toEqual(plain);
    expect(agentAreas(zoomed, [under], 1)[0].rect).toEqual(plain);
  });
});

describe("rectsTouch", () => {
  it("is true only for rectangles that share area", () => {
    const a = { x: 0, y: 0, w: 10, h: 10 };
    expect(rectsTouch(a, { x: 9, y: 9, w: 5, h: 5 })).toBe(true);
    expect(rectsTouch(a, { x: 10, y: 0, w: 5, h: 5 })).toBe(false);
    expect(rectsTouch(a, { x: 0, y: 10, w: 5, h: 5 })).toBe(false);
    expect(rectsTouch(a, { x: -5, y: 2, w: 5, h: 5 })).toBe(false);
    expect(rectsTouch(a, { x: 2, y: -5, w: 5, h: 5 })).toBe(false);
    expect(rectsTouch(a, { x: 2, y: 2, w: 1, h: 1 })).toBe(true);
  });
});

describe("agentLook", () => {
  it("lasts as long as the frame of the agent's clip, and changes with the next one", async () => {
    const { actors } = await makeAssets();
    const agent = seated();
    // The typing clip plays five frames a second.
    const fps = SHEET.clips.type.fps as number;
    expect(fps).toBe(5);
    const looks = [0, 50, 100, 150, 199, 200, 399, 400].map((now) => agentLook(agent, false, actors, 1, now - 0));
    const changes = looks.slice(1).filter((look, i) => look !== looks[i]).length;
    // 400 ms hold two or three frames, wherever the agent's own offset puts the first change.
    expect(changes).toBeGreaterThanOrEqual(1);
    expect(changes).toBeLessThanOrEqual(3);
    expect(agentLook(agent, false, actors, 1, 1000)).toBe(agentLook(agent, false, actors, 1, 1000));
  });

  it("stands still without a time: with reduced motion the look never changes by itself", async () => {
    const { actors } = await makeAssets();
    const agent = seated();
    expect(agentLook(agent, false, actors, 1, undefined)).toBe(agentLook(agent, false, actors, 1, undefined));
    // Time 0 without the agent's own offset: the first frame of the clip.
    expect(agentLook(agent, false, actors, 1, undefined).split(",")).toContain("type");
  });

  it("changes with everything else that changes the drawing or its place among the furniture", async () => {
    const { actors } = await makeAssets();
    const base = standing("s", 4, 5);
    const look = (agent: AgentItem, selected = false) => agentLook(agent, selected, actors, 1, undefined);
    const same = look(base);
    expect(look(standing("s", 4, 5))).toBe(same);
    expect(look(base, true)).not.toBe(same);
    expect(look(standing("s", 4.25, 5))).not.toBe(same);
    expect(look(standing("s", 4, 5.25))).not.toBe(same);
    expect(look(standing("s", 4, 5, { gz: 0.2 }))).not.toBe(same);
    expect(look(standing("s", 4, 5, { facing: "e" }))).not.toBe(same);
    expect(look(standing("s", 4, 5, { sit: 0.1 }))).not.toBe(same);
    expect(look(standing("s", 4, 5, { under: "chair-1" }))).not.toBe(same);
    expect(look(standing("s", 4, 5, { over: ["chair-1", "desk-1"] }))).not.toBe(same);
    expect(look(standing("s", 4, 5, { clip: "read" }))).not.toBe(same);
    expect(look(standing("t", 4, 5))).not.toBe(same);
    expect(look({ ...base, name: "another colour" })).not.toBe(same);
    // A walker's step is part of its look, a standing agent's is not.
    expect(look(standing("s", 4, 5, { walking: true, step: 1 }))).not.toBe(look(standing("s", 4, 5, { walking: true, step: 0 })));
    expect(look(standing("s", 4, 5, { step: 1 }))).toBe(same);
  });

  it("tells a character from the 2D sprite drawn when the atlases are missing", async () => {
    const withAtlas = await makeAssets();
    const placeholder = new PlaceholderProvider({ createCanvas: fakeCanvasFactory().create });
    const agent = standing("s", 4, 5);
    expect(agentLook(agent, false, placeholder, 1, 0)).not.toBe(agentLook(agent, false, withAtlas.actors, 1, 0));
  });
});
