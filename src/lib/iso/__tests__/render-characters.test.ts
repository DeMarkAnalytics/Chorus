import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CharacterProvider, PlaceholderProvider } from "@/lib/iso/assets";
import { fakeCanvasFactory } from "@/lib/iso/assets/__tests__/fake-canvas";
import { CLIP_HEAD_M, SEATED_HIP_M } from "@/lib/iso/characters";
import { mergeDrawables } from "@/lib/iso/depth";
import { buildLayout, tileCentre } from "@/lib/iso/layout";
import type { AgentPose } from "@/lib/iso/motion";
import type { Facing8 } from "@/lib/iso/path";
import { PLACES } from "@/lib/iso/places";
import { gridToScreen } from "@/lib/iso/projection";
import { drawItems, type Assets } from "@/lib/iso/render";
import { AGENT_HEIGHT_M, agentItem, buildStatics, fitScene, type AgentItem } from "@/lib/iso/scene";
import { settledPose, targetAt } from "@/lib/iso/__tests__/settled";
import type { AgentActivity } from "@/lib/agent-activity";

const SHEET = JSON.parse(readFileSync(join(process.cwd(), "public/iso/characters/characters.json"), "utf8"));
const labels = { desks: "Desks", waiting: "Waiting", library: "Library", whiteboards: "Whiteboards", arcade: "Arcade" };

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

const pose = (key: string, gx: number, gy: number, facing: Facing8 = "s", walking = false): AgentPose => ({ key, gx, gy, gz: 0, facing, walking, step: 0 });

function frame(assets: Assets, agents: AgentItem[], now?: number) {
  const layout = buildLayout(agents.length);
  const view = fitScene(layout.bounds, 1200);
  const { ctx, calls } = sceneCtx();
  const order = mergeDrawables(buildStatics(layout), agents);
  const tags = drawItems({ ctx, layout, labels, view, dpr: 1, assets, order, selected: new Set(), now });
  return { calls, order, view, tags };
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
    // This seat faces the viewer: its occupant draws after it, so the chair cannot cover it.
    const at = order.indexOf(agent);
    const chair = order.findIndex((d) => d.id === "workstation:0:chair");
    expect(chair).toBeGreaterThanOrEqual(0);
    expect(chair).toBeLessThan(at);
  });

  it("draws every name tag after all props and characters, homed just above the clip's head height", async () => {
    const { assets } = await makeAssets("ok");
    const agents = [agentItem(pose("a", 2.5, 5.5), "Ann", 1, "working"), agentItem(pose("b", 3.5, 5.5), "Bo", 1, "idle")];
    const { calls, order, view, tags } = frame(assets, agents);
    const draws = calls.filter((x) => x.name === "drawImage");
    // Props and characters first (one each, in depth order), then the two tags.
    expect(draws).toHaveLength(order.length + 2);
    expect(draws.slice(order.length).map((d) => d.args[0])).toEqual([...tags.values()].map((t) => t.sprite.image));
    // Each tag's home (where it sits when nothing is in the way) is just above its clip's head: seated lower than standing.
    const homeBottom = (id: string) => tags.get(id)!.home.y + tags.get(id)!.home.h;
    const head = (a: AgentItem, m: number) => gridToScreen(a.pose.gx, a.pose.gy, m, view.camera).sy;
    expect(homeBottom("a")).toBeCloseTo(head(agents[0], CLIP_HEAD_M.type) - 3, 3);
    expect(homeBottom("b")).toBeCloseTo(head(agents[1], CLIP_HEAD_M.play) - 3, 3);
  });

  it("reuses a given tag placement instead of placing the tags again", async () => {
    const { assets } = await makeAssets("ok");
    const agents = [agentItem(pose("a", 2.5, 5.5), "Ann", 1, "working"), agentItem(pose("b", 3.5, 5.5), "Bo", 1, "idle")];
    const layout = buildLayout(agents.length);
    const view = fitScene(layout.bounds, 1200);
    const order = mergeDrawables(buildStatics(layout), agents);
    const first = drawItems({ ctx: sceneCtx().ctx, layout, labels, view, dpr: 1, assets, order, selected: new Set(), now: 0 });
    const get = vi.spyOn(assets.actors, "get");
    const again = drawItems({ ctx: sceneCtx().ctx, layout, labels, view, dpr: 1, assets, order, selected: new Set(), now: 500, tags: first });
    expect(again).toBe(first);
    // Characters are fetched for the new clip frame; name tags are not looked up again.
    expect(get.mock.calls.filter((c) => c[0] === "nametag")).toHaveLength(0);
    expect(get.mock.calls.filter((c) => c[0] === "character")).toHaveLength(2);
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

describe("drawItems with places", () => {
  const layout = buildLayout(20);
  const view = fitScene(layout.bounds, 1200);
  const statics = buildStatics(layout);
  function draw(assets: Assets, agents: AgentItem[], selected: string[] = []) {
    const { ctx, calls } = sceneCtx();
    const order = mergeDrawables(statics, agents);
    const tags = drawItems({ ctx, layout, labels, view, dpr: 1, assets, order, selected: new Set(selected) });
    return { calls, order, tags };
  }
  const ellipses = (calls: Call[]) => calls.filter((c) => c.name === "ellipse").map((c) => c.args);
  // Where the character's anchor is drawn: the last translate before its strip (a mirrored view scales after it).
  const anchor = (calls: Call[]) => calls.slice(0, calls.findIndex(isStrip)).findLast((c) => c.name === "translate")!;

  it("draws a lowered agent's sprite and name tag lower, and leaves its shadow and selection ring on the floor", async () => {
    const { assets } = await makeAssets("ok");
    // The deepest seat of the library: a beanbag.
    const seat = [0, 1, 2, 3].map((home) => settledPose(targetAt(layout, "library", home))).sort((a, b) => a.gz - b.gz)[0];
    expect(seat.gz).toBe(PLACES["libseat-b"].up);
    const drop = gridToScreen(0, 0, seat.gz, view.camera).sy - gridToScreen(0, 0, 0, view.camera).sy;
    expect(drop).toBeGreaterThan(2);
    const floor = draw(assets, [agentItem({ ...seat, gz: 0 }, "Ann", 1, "researching", true)], ["a"]);
    const sunk = draw(assets, [agentItem(seat, "Ann", 1, "researching", true)], ["a"]);
    // Shadow and ring: the same ellipses, at the floor point under the agent.
    expect(ellipses(sunk.calls)).toEqual(ellipses(floor.calls));
    const foot = gridToScreen(seat.gx, seat.gy, 0, view.camera);
    expect(ellipses(sunk.calls).filter((e) => e[0] === foot.sx && e[1] === foot.sy)).toHaveLength(2);
    // The body and its tag: lower by the seat's depth.
    expect(anchor(floor.calls)).toMatchObject({ name: "translate", args: [foot.sx, foot.sy] });
    expect(anchor(sunk.calls).args[0]).toBe(foot.sx);
    expect(anchor(sunk.calls).args[1] as number).toBeCloseTo(foot.sy + drop, 6);
    expect(sunk.tags.get("a")!.home.y - floor.tags.get("a")!.home.y).toBeCloseTo(drop, 6);
    expect(sunk.tags.get("a")!.home.x).toBe(floor.tags.get("a")!.home.x);
  });

  it("lowers the 2D placeholder and its tag the same way when the atlases are missing", async () => {
    const { assets } = await makeAssets("broken");
    const seat = settledPose(targetAt(layout, "library", 0));
    const floor = draw(assets, [agentItem({ ...seat, gz: 0 }, "Ann", 1, "researching")]);
    const sunk = draw(assets, [agentItem(seat, "Ann", 1, "researching")]);
    const drop = gridToScreen(0, 0, seat.gz, view.camera).sy - gridToScreen(0, 0, 0, view.camera).sy;
    expect(sunk.tags.get("a")!.home.y - floor.tags.get("a")!.home.y).toBeCloseTo(drop, 6);
    expect(ellipses(sunk.calls)).toEqual(ellipses(floor.calls));
  });

  it("draws a desk agent lowered onto its chair in three parts: the body down, the legs shorter, the feet where they were", async () => {
    const { assets } = await makeAssets("ok");
    for (const home of [0, 4]) {
      const seat = settledPose(targetAt(layout, "workstation", home));
      expect(seat.sit).toBe(PLACES["chair-a"].sit);
      const whole = draw(assets, [agentItem({ ...seat, sit: undefined }, "Ann", 1, "working", true)]);
      const sat = draw(assets, [agentItem(seat, "Ann", 1, "working", true)]);
      const [plain] = whole.calls.filter(isStrip).map((c) => c.args as number[]);
      const [feet, legs, body] = sat.calls.filter(isStrip).map((c) => c.args as number[]);
      expect(sat.calls.filter(isStrip)).toHaveLength(3);
      // The same cell, anchor and mirroring as the whole frame.
      expect(anchor(sat.calls)).toEqual(anchor(whole.calls));
      const [, sx, sy, sw, sh, dx, dy, dw, dh] = plain;
      const k = dh / sh;
      // The anchor row of the bitmap; a strip built below the atlas scale has it on a fraction of a row.
      const anchorRow = -dy / k;
      const drop = gridToScreen(0, 0, 0, view.camera).sy - gridToScreen(0, 0, seat.sit!, view.camera).sy;
      const hip = body[4];
      // The hip line: 0.62 m above the anchor, on a whole bitmap row.
      expect(Number.isInteger(hip)).toBe(true);
      expect((anchorRow - hip) * k).toBeCloseTo(gridToScreen(0, 0, 0, view.camera).sy - gridToScreen(0, 0, SEATED_HIP_M, view.camera).sy, 0);
      // Body: the rows above the hip line, unscaled, lower by the seat's depth.
      expect(body.slice(1)).toEqual([sx, sy, sw, hip, dx, expect.closeTo(dy + drop, 6), dw, expect.closeTo(hip * k, 6)]);
      // Legs: from a row above the hip line down to the anchor, squeezed so they still end on the floor.
      expect(legs.slice(1, 5)).toEqual([sx, sy + hip - 1, sw, expect.closeTo(anchorRow - hip + 1, 6)]);
      expect(legs[6] + legs[8]).toBeCloseTo(0, 6);
      expect(legs[6]).toBeCloseTo(dy + (hip - 1) * k + drop, 6);
      expect(legs[8]).toBeLessThan(legs[4] * k);
      // Feet: the rows below the anchor (and one above), where the whole frame has them.
      expect(feet.slice(1, 5)).toEqual([sx, expect.closeTo(sy + anchorRow - 1, 6), sw, expect.closeTo(sh - anchorRow + 1, 6)]);
      expect(feet[6]).toBeCloseTo(dy + (anchorRow - 1) * k, 6);
      expect(feet[6] + feet[8]).toBeCloseTo(dy + dh, 6);
      // The name tag follows the head down; the shadow stays.
      expect(sat.tags.get("a")!.home.y - whole.tags.get("a")!.home.y).toBeCloseTo(drop, 6);
      expect(ellipses(sat.calls)).toEqual(ellipses(whole.calls));
    }
  });

  it("draws a walking agent and the 2D placeholder whole, whatever seat depth the pose carries", async () => {
    const seat = settledPose(targetAt(layout, "workstation", 0));
    const { assets } = await makeAssets("ok");
    const walking = draw(assets, [agentItem({ ...seat, walking: true }, "Ann", 1, "working", true)]);
    expect(walking.calls.filter(isStrip)).toHaveLength(1);
    const broken = (await makeAssets("broken")).assets;
    const whole = draw(broken, [agentItem({ ...seat, sit: undefined }, "Ann", 1, "working")]);
    const sat = draw(broken, [agentItem(seat, "Ann", 1, "working")]);
    expect(sat.calls.filter((c) => c.name === "drawImage")).toEqual(whole.calls.filter((c) => c.name === "drawImage"));
    expect(sat.tags.get("a")!.home).toEqual(whole.tags.get("a")!.home);
  });

  it("casts the shadow of a seat drawn over its occupant before the occupant, once", async () => {
    const { assets } = await makeAssets("ok");
    const at = (calls: Call[], order: { id: string }[], id: string) => {
      const sprites = calls.map((c, i) => ({ c, i })).filter((x) => x.c.name === "drawImage").slice(0, order.length);
      return sprites[order.findIndex((o) => o.id === id)].i;
    };
    for (const [home, covered] of [[4, true], [0, false]] as const) {
      const agent = agentItem(settledPose(targetAt(layout, "workstation", home)), "Ann", 1, "working", true);
      const { calls, order } = draw(assets, [agent]);
      const chair = statics.find((x) => x.id === `workstation:${home}:chair`)!;
      expect(agent.under === chair.id).toBe(covered);
      const base = gridToScreen(chair.gx, chair.gy, 0, view.camera);
      // The agent sits at the chair's centre, so its own smaller shadow is at the same point.
      const here = calls.map((c, i) => ({ c, i })).filter((x) => x.c.name === "ellipse" && x.c.args[0] === base.sx && x.c.args[1] === base.sy);
      const widest = Math.max(...here.map((x) => x.c.args[2] as number));
      const shadows = here.filter((x) => x.c.args[2] === widest);
      expect(here, `seat ${home}`).toHaveLength(2);
      expect(shadows, `seat ${home}`).toHaveLength(1);
      const body = calls.findIndex(isStrip);
      const seat = at(calls, order, chair.id);
      // The shadow is under both; the seat's sprite is over the occupant only when it has its back to the viewer.
      expect(shadows[0].i).toBeLessThan(body);
      expect(shadows[0].i).toBeLessThan(seat);
      expect(body < seat).toBe(covered);
      // One shadow each for everything standing on the floor, and one for the agent.
      expect(ellipses(calls)).toHaveLength(statics.filter((o) => o.kind === "prop" && !o.mounted).length + 1);
    }
  });

  it("casts the shadow of a desk before the chair and the agent pulled up to it, when the desk is drawn over both", async () => {
    const { assets } = await makeAssets("ok");
    const agent = agentItem(settledPose(targetAt(layout, "workstation", 0)), "Ann", 1, "working", true);
    const desk = statics.find((x) => x.id === "workstation:0:desk")!;
    expect(agent.under).toBe(desk.id);
    for (const agents of [[agent], []]) {
      const { calls, order } = draw(assets, agents);
      const base = gridToScreen(desk.gx, desk.gy, 0, view.camera);
      const shadows = calls.map((c, i) => ({ c, i })).filter((x) => x.c.name === "ellipse" && x.c.args[0] === base.sx && x.c.args[1] === base.sy);
      expect(shadows).toHaveLength(1);
      const sprites = calls.map((c, i) => ({ c, i })).filter((x) => x.c.name === "drawImage").slice(0, order.length);
      const drawn = (id: string) => sprites[order.findIndex((o) => o.id === id)].i;
      // Under the chair too, with or without anyone in it.
      expect(shadows[0].i).toBeLessThan(drawn("workstation:0:chair"));
      expect(drawn("workstation:0:chair")).toBeLessThan(drawn(desk.id));
      if (agents.length) expect(shadows[0].i).toBeLessThan(calls.findIndex(isStrip));
    }
  });

  it("still casts a covering seat's shadow once when the seat is drawn before its occupant, or is not in the scene", async () => {
    const { assets } = await makeAssets("ok");
    const agent = agentItem(settledPose(targetAt(layout, "workstation", 4)), "Ann", 1, "working", true);
    const standing = statics.filter((o) => o.kind === "prop" && !o.mounted).length;
    // An order nobody sorted: the agent last, after its seat.
    const { ctx, calls } = sceneCtx();
    drawItems({ ctx, layout, labels, view, dpr: 1, assets, order: [...statics, agent], selected: new Set() });
    expect(ellipses(calls)).toHaveLength(standing + 1);
    const gone = draw(assets, [{ ...agent, under: "no-such-seat" }]);
    expect(ellipses(gone.calls)).toHaveLength(standing + 1);
  });

  it("plays the clip its place names for a settled agent, and the walk clip as soon as it walks", async () => {
    const { assets } = await makeAssets("ok");
    const get = vi.spyOn(assets.actors, "get");
    const clipOf = (pose: AgentPose) => {
      get.mockClear();
      const { tags } = draw(assets, [agentItem(pose, "Ann", 1, "planning", true)]);
      const call = get.mock.calls.find((c) => c[0] === "character")!;
      return { clip: (call[3] as { clip: string }).clip, tagBottom: tags.get("a")!.home.y + tags.get("a")!.home.h };
    };
    const watcher: AgentPose = { ...pose("a", 3.5, 8.5, "nw"), clip: "idle-wait" };
    const head = (m: number) => gridToScreen(3.5, 8.5, m, view.camera).sy - 3;
    // A watcher at a whiteboard is planning, but stands.
    expect(clipOf(watcher)).toEqual({ clip: "idle-wait", tagBottom: expect.closeTo(head(CLIP_HEAD_M["idle-wait"]), 3) });
    expect(clipOf(pose("a", 3.5, 8.5, "nw"))).toEqual({ clip: "write", tagBottom: expect.closeTo(head(CLIP_HEAD_M.write), 3) });
    expect(clipOf({ ...watcher, walking: true }).clip).toBe("walk");
  });
});

describe("drawItems shadows", () => {
  it("puts a contact shadow under everything standing on the floor and none under what hangs on a wall", async () => {
    const { assets } = await makeAssets("ok");
    const { calls, order } = frame(assets, []);
    const standing = order.filter((o) => o.kind === "prop" && !o.mounted);
    const hung = order.filter((o) => o.kind === "prop" && o.mounted);
    expect(hung.length).toBeGreaterThan(1);
    expect(calls.filter((c) => c.name === "ellipse")).toHaveLength(standing.length);
  });
});

describe("drawItems fallback", () => {
  it("draws agents as the 2D sprite, tags at the 2D height, without throwing, after one warning", async () => {
    const { assets, onWarn } = await makeAssets("broken");
    const agents = [agentItem(pose("a", 3.5, 5.5, "w", true), "Ann", 1, "planning")];
    for (let t = 0; t < 3; t++) {
      const { calls, view, tags } = frame(assets, agents, t * 100);
      expect(calls.some(isStrip)).toBe(false);
      expect(calls.some((c) => c.name === "scale" && c.args[0] === -1)).toBe(false);
      const { home } = tags.get("a")!;
      expect(home.y + home.h).toBeCloseTo(gridToScreen(3.5, 5.5, AGENT_HEIGHT_M, view.camera).sy - 3, 3);
    }
    expect(onWarn).toHaveBeenCalledTimes(1);
  });
});
