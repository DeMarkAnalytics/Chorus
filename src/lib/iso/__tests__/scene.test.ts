import { describe, expect, it } from "vitest";
import { drawVerdict, mergeDrawables, sortDrawables } from "@/lib/iso/depth";
import { FLAT_KINDS, buildLayout, tileCentre } from "@/lib/iso/layout";
import type { AgentPose } from "@/lib/iso/motion";
import { gridToScreen } from "@/lib/iso/projection";
import { hitTest } from "@/lib/iso/hit";
import { agentHitBounds, agentItem, buildStatics, fitScene } from "@/lib/iso/scene";
import { sceneTargets } from "@/lib/iso/targets";
import { settledPose, targetAt } from "@/lib/iso/__tests__/settled";
import { ACTIVITY_ZONE, type PlacedAgent } from "@/lib/pixel-scene-layout";

const pose = (key: string, gx: number, gy: number): AgentPose => ({ key, gx, gy, gz: 0, facing: "s", walking: false, step: 0 });

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("buildStatics", () => {
  it("lists every prop and wall of the layout once, turning wall edges to lie along their edge", () => {
    const layout = buildLayout(20);
    const statics = buildStatics(layout);
    // Rugs lie flat and are drawn with the floor, so they never join the depth sort.
    const standing = layout.props.filter((p) => !FLAT_KINDS.has(p.kind));
    expect(standing.length).toBeLessThan(layout.props.length);
    expect(statics).toHaveLength(standing.length + layout.walls.length);
    expect(new Set(statics.map((s) => s.id)).size).toBe(statics.length);
    const back = statics.find((s) => s.kind === "wall" && s.id.startsWith("wall:gy:0:0"))!;
    expect([back.facing, back.w, back.d]).toEqual([0, 1, 0.15]);
    const side = statics.find((s) => s.kind === "wall" && s.id.startsWith("wall:gx:0:0"))!;
    expect([side.facing, side.w, side.d]).toEqual([90, 0.15, 1]);
  });

  it("uses each prop's own facing, else facing 0", () => {
    const layout = buildLayout(4);
    const byId = new Map(layout.props.map((p) => [p.id, p]));
    const props = buildStatics(layout).filter((s) => s.kind === "prop");
    for (const s of props) {
      const p = byId.get(s.id)!;
      expect(s.facing).toBe(p.facing ?? 0);
    }
    // Both kinds of entry occur: turned props and props left at the default.
    expect(props.some((s) => byId.get(s.id)!.facing !== undefined)).toBe(true);
    expect(props.some((s) => byId.get(s.id)!.facing === undefined)).toBe(true);
  });

  it("draws the art variant a prop names, else the one its slot index picks", () => {
    const layout = buildLayout(22);
    const asset = new Map(buildStatics(layout).map((s) => [s.id, s.assetId]));
    // The book wall names its variants, so the pattern does not depend on the decor index all its tiles share.
    const wall = layout.props.filter((p) => p.kind === "shelf").slice(0, 4);
    expect(wall.map((p) => asset.get(p.id))).toEqual(["shelf-a", "shelf-b", "shelf-a", "shelf-c"]);
    // Every whiteboard is the wall-mounted one, whatever slot it belongs to.
    const boards = layout.props.filter((p) => p.kind === "board");
    expect(boards.length).toBeGreaterThan(1);
    expect(new Set(boards.map((p) => asset.get(p.id)))).toEqual(new Set(["board-b"]));
    // Cabinets name none and cycle through all three by slot.
    expect([0, 1, 2, 3].map((i) => asset.get(`arcade:${i}:arcade`))).toEqual(["arcade-a", "arcade-b", "arcade-c", "arcade-a"]);
  });

  it("sets every wall's footprint on the far side of its line", () => {
    const layout = buildLayout(4);
    const statics = buildStatics(layout);
    const back = statics.find((s) => s.id.startsWith("wall:gy:0:0"))!;
    const side = statics.find((s) => s.id.startsWith("wall:gx:0:0"))!;
    // Outside the room, so nothing standing on the first tile overlaps the wall.
    expect(back.gy + back.d! / 2).toBeLessThanOrEqual(0);
    expect(side.gx + side.w! / 2).toBeLessThanOrEqual(0);
    // A divider keeps clear of the tiles on the camera's side of it.
    const dividers = statics.filter((s) => s.assetId === "wall-half");
    expect(dividers.length).toBeGreaterThan(0);
    for (const d of dividers) expect([layout.zones.waiting.tx, layout.zones.arcade.tx]).toContain(d.gx + d.w! / 2);
  });

  it("draws what stands on the camera's side of a divider over it, and the divider over what stands behind it", () => {
    for (const n of [12, 22]) {
      const layout = buildLayout(n);
      const statics = buildStatics(layout);
      const rank = new Map(statics.map((s, i) => [s.id, i]));
      const dividerAt = (tx: number, ty: number) => rank.get(statics.find((s) => s.id.startsWith(`wall:gx:${tx}:${ty}:`))!.id)!;
      const lines = [layout.zones.waiting.tx, layout.zones.arcade.tx];
      const blocking = layout.props.filter((p) => p.blocks && p.w === 1 && p.d === 1 && p.ty >= layout.zones.workstation.ty);
      const inFront = blocking.filter((p) => lines.includes(p.tx));
      const behind = blocking.filter((p) => lines.includes(p.tx + 1));
      // The waiting cooler stands right in front of a divider; the desks' lamp and the waiting plant stand right behind one.
      expect(inFront.map((p) => p.id)).toContain("waiting:-1:cooler");
      expect(behind.map((p) => p.id)).toEqual(expect.arrayContaining(["workstation:-1:lamp", "waiting:-1:plant"]));
      for (const p of inFront) expect(rank.get(p.id)!, p.id).toBeGreaterThan(dividerAt(p.tx, p.ty));
      for (const p of behind) expect(rank.get(p.id)!, p.id).toBeLessThan(dividerAt(p.tx + 1, p.ty));
    }
  });

  it("marks what hangs on a wall, and nothing else", () => {
    const layout = buildLayout(22);
    const hung = buildStatics(layout).filter((s) => s.mounted);
    expect(hung.map((s) => s.id).sort()).toEqual(layout.props.filter((p) => p.kind === "board" || p.kind === "clock").map((p) => p.id).sort());
    expect(hung.length).toBeGreaterThan(1);
  });
});

describe("agents merged into the statics", () => {
  const layout = buildLayout(20);
  const statics = buildStatics(layout);
  const index = (order: { id: string }[], id: string) => order.findIndex((o) => o.id === id);

  const settled = (zone: "workstation" | "library" | "waiting" | "arcade" | "whiteboard", home: number) => agentItem(settledPose(targetAt(layout, zone, home)));
  const away = (facing: string) => facing === "ne" || facing === "nw";

  it("draws a desk agent over a chair that faces the viewer and under one that has its back to the viewer, lowered in both", () => {
    for (const slot of layout.zones.workstation.slots.slice(0, 8)) {
      const agent = settled("workstation", slot.index);
      const order = mergeDrawables(statics, [agent]);
      const chair = `workstation:${slot.index}:chair`;
      const desk = `workstation:${slot.index}:desk`;
      // The body is lowered onto the seat with its feet on the floor, and that stays out of the sort.
      expect(agent.pose.sit, slot.key).toBeGreaterThan(0);
      expect(agentItem(agent.pose, "", 1, undefined, true).sit).toBe(agent.pose.sit);
      // The placeholder block has no seated body: it is drawn, and clicked, at its full height.
      expect(agent.sit).toBeUndefined();
      expect(agent.lift).toBeUndefined();
      expect(agent.gz).toBeUndefined();
      if (slot.facing === "sw") {
        // A bench's back side: the chair is behind the agent, and the desk they are pulled up to is nearer the camera
        // and over the legs of both.
        expect(agent.under).toBe(desk);
        expect(index(order, "a")).toBeGreaterThan(index(order, chair));
        expect(index(order, "a")).toBeLessThan(index(order, desk));
        expect(index(order, chair)).toBeLessThan(index(order, desk));
      } else {
        // The front side: the chair's back is to the viewer and covers the agent, which is drawn over the desk.
        expect(slot.facing).toBe("ne");
        expect(agent.under).toBe(chair);
        expect(index(order, "a")).toBeLessThan(index(order, chair));
        expect(index(order, "a")).toBeGreaterThan(index(order, desk));
        expect(index(order, chair)).toBeGreaterThan(index(order, desk));
      }
    }
  });

  it("does the same for an armchair and a beanbag in each of the four ways a library seat faces", () => {
    const ring = layout.zones.library.slots.slice(0, 6);
    expect(new Set(ring.map((s) => s.facing))).toEqual(new Set(["se", "sw", "ne", "nw"]));
    const seen = new Set<string>();
    for (const slot of ring) {
      const agent = settled("library", slot.index);
      const order = mergeDrawables(statics, [agent]);
      const seat = statics.find((x) => x.id === slot.prop)!;
      seen.add(`${seat.assetId} ${away(slot.facing) ? "over" : "behind"}`);
      expect(agent.pose.gz, slot.key).toBeLessThan(0);
      expect(agent.gz).toBeUndefined();
      if (away(slot.facing)) expect(index(order, "a"), slot.key).toBeLessThan(index(order, seat.id));
      else expect(index(order, "a"), slot.key).toBeGreaterThan(index(order, seat.id));
    }
    // Both designs, both ways.
    expect(seen).toEqual(new Set(["libseat-a over", "libseat-a behind", "libseat-b over", "libseat-b behind"]));
  });

  it("keeps every agent's order against its desk, its neighbours and their seats when every desk and library seat is taken", () => {
    const roster: PlacedAgent[] = [];
    for (const activity of ["working", "researching"] as const) {
      for (const slot of layout.zones[ACTIVITY_ZONE[activity]].slots) roster.push({ key: `${activity}:${slot.index}`, name: "", activity, zone: ACTIVITY_ZONE[activity], home: slot.index });
    }
    const agents = sceneTargets(roster, layout).targets.map((t) => agentItem(settledPose(t)));
    expect(agents).toHaveLength(2 * layout.capacity);
    const order = mergeDrawables(statics, agents);
    const place = new Map(order.map((item, i) => [item.id, i]));
    let covered = 0;
    for (const agent of agents) {
      // Its own seat, by the stated rule.
      if (agent.under !== undefined) {
        expect(place.get(agent.id)!, agent.id).toBeLessThan(place.get(agent.under)!);
        covered++;
      }
      // Everything else, by footprint: nothing the footprints force is broken to make room for that rule.
      for (const other of order) {
        if (other === agent) continue;
        const verdict = drawVerdict(agent, other);
        if (verdict !== 0) expect(Math.sign(place.get(agent.id)! - place.get(other.id)!), `${agent.id} / ${other.id}`).toBe(verdict);
      }
    }
    expect(covered).toBeGreaterThan(10);
    // The neighbour along a bench: an agent under its own chair is still drawn before the next chair and its agent.
    const before = (x: string, y: string) => expect(place.get(x)!, `${x} before ${y}`).toBeLessThan(place.get(y)!);
    before("working:4", "workstation:4:chair");
    before("workstation:4:chair", "working:5");
    before("working:5", "workstation:5:chair");
    before("workstation:4:desk", "working:4");
    before("working:0", "workstation:0:desk");
  });

  it("keeps an agent on a stool in front of it, and draws one standing beyond a stool behind it", () => {
    const back = layout.zones.waiting.slots[0];
    const front = layout.zones.waiting.slots[3];
    expect([back.facing, front.facing]).toEqual(["sw", "ne"]);
    for (const slot of [back, front]) {
      // Sitting on the stool, as the scene settles it: a stool has no back, so nothing is drawn over the agent.
      const on = mergeDrawables(statics, [settled("waiting", slot.index)]);
      expect(index(on, "a"), slot.key).toBeGreaterThan(index(on, slot.prop!));
      expect(settled("waiting", slot.index).pose).toMatchObject({ gz: 0, clip: "sit-wait" });
      expect(settled("waiting", slot.index).pose.under).toBeUndefined();
    }
    // Standing on the next tile: beyond the stool it is drawn behind it, like behind any furniture, and on the
    // viewer's side in front of it.
    const c = tileCentre(front.tx, front.ty);
    const beyond = mergeDrawables(statics, [agentItem(pose("a", c.gx, c.gy - 1))]);
    expect(index(beyond, "a")).toBeLessThan(index(beyond, front.prop!));
    const nearer = mergeDrawables(statics, [agentItem(pose("a", c.gx, c.gy + 1))]);
    expect(index(nearer, "a")).toBeGreaterThan(index(nearer, front.prop!));
  });

  it("draws a player in front of its cabinet and a writer in front of its board", () => {
    const player = mergeDrawables(statics, [settled("arcade", 4)]);
    expect(index(player, "a")).toBeGreaterThan(index(player, "arcade:4:arcade"));
    const writer = mergeDrawables(statics, [settled("whiteboard", 1)]);
    expect(index(writer, "a")).toBeGreaterThan(index(writer, layout.boards[0].prop));
  });

  it("takes clicks where the lowered body is drawn", () => {
    const agent = settled("library", 1);
    const drop = gridToScreen(0, 0, agent.pose.gz).sy;
    expect(drop).toBeGreaterThan(10);
    const base = gridToScreen(agent.gx, agent.gy);
    const top = base.sy + agentHitBounds(1).top;
    // Just inside the top of an unlowered sprite is above this one; the same distance inside its own top is a hit.
    expect(hitTest(base.sx, top + 2, [{ ...agent, lift: undefined }])).toHaveLength(1);
    expect(hitTest(base.sx, top + 2, [agent])).toEqual([]);
    expect(hitTest(base.sx, top + 2 + drop, [agent])).toEqual([agent]);
  });

  it("puts an agent walking behind an arcade cabinet before it, and a reader in front of the book wall after it", () => {
    const cabinet = layout.props.find((p) => p.id === "arcade:3:arcade")!;
    const behind = mergeDrawables(statics, [agentItem(pose("a", cabinet.tx + 0.5, cabinet.ty - 0.6))]);
    expect(index(behind, "a")).toBeLessThan(index(behind, cabinet.id));
    const shelf = layout.props.find((p) => p.kind === "shelf")!;
    const reader = mergeDrawables(statics, [agentItem(pose("a", shelf.tx + 0.5, shelf.ty + 1.5))]);
    expect(index(reader, "a")).toBeGreaterThan(index(reader, shelf.id));
  });

  it("draws an agent that walks along the back of a row of desk chairs before each chair it passes", () => {
    // The chairs of the first row are drawn towards the walkway behind them, so a walker's footprint reaches into
    // theirs. A walker is a point: straight behind a chair it stays behind it, for as long as its centre is behind
    // the chair's edge.
    const chairs = layout.zones.workstation.slots.slice(0, 4).map((s) => statics.find((p) => p.id === `${s.key}:chair`)!);
    const edge = Math.min(...chairs.map((c) => c.gy - c.d! / 2));
    expect(edge).toBeGreaterThan(6.5);
    expect(edge).toBeLessThan(6.75);
    let passed = 0;
    for (let gx = 4.5; gx <= 13.5; gx += 0.02) {
      const walker = agentItem({ ...pose("a", gx, 6.5), walking: true });
      const order = mergeDrawables(statics, [walker]);
      for (const chair of chairs) {
        if (Math.abs(gx - chair.gx) >= chair.w! / 2) continue;
        passed++;
        expect(index(order, "a"), `${chair.id} at gx ${gx.toFixed(2)}`).toBeLessThan(index(order, chair.id));
      }
    }
    expect(passed).toBeGreaterThan(190);
    // It is still clicked where it is drawn, and an agent standing still keeps its footprint.
    const walking = agentItem({ ...pose("a", 6.4, 6.5), walking: true });
    expect(walking).toMatchObject({ point: true, w: agentItem(pose("a", 6.4, 6.5)).w });
    expect(agentItem(pose("a", 6.4, 6.5)).point).toBeUndefined();
  });

  it("draws the whiteboards and the clock over the walls they hang on", () => {
    const mounted = layout.props.filter((p) => p.kind === "board" || p.kind === "clock");
    expect(new Set(mounted.map((p) => p.kind))).toEqual(new Set(["board", "clock"]));
    for (const p of mounted) {
      // Every wall segment the prop lies against: the back-left wall for a board, the back-right one for the clock.
      const behind = statics.filter((s) => s.kind === "wall" && (p.kind === "board"
        ? s.id.startsWith("wall:gx:0:") && s.gy > p.ty && s.gy < p.ty + p.d
        : s.id.startsWith(`wall:gy:${p.tx}:0:`)));
      expect(behind).toHaveLength(p.kind === "board" ? p.d : 1);
      for (const wall of behind) expect(index(statics, wall.id), `${wall.id} behind ${p.id}`).toBeLessThan(index(statics, p.id));
    }
  });

  it("honours every order the footprints force, between agents and statics and between agents, at random walkable positions", { timeout: 30_000 }, () => {
    const rand = mulberry32(7);
    const tiles = [...layout.walkable].map((k) => ({ tx: Math.floor(k / 65536), ty: k % 65536 }));
    for (let round = 0; round < 40; round++) {
      const agents = Array.from({ length: 20 }, (_, i) => {
        const t = tiles[Math.floor(rand() * tiles.length)];
        return agentItem(pose(`agent-${round}-${i}`, t.tx + 0.5, t.ty + 0.5));
      });
      const merged = mergeDrawables(statics, agents);
      expect(merged).toHaveLength(statics.length + agents.length);
      const rank = new Map(merged.map((d, i) => [d.id, i]));
      for (const a of agents) {
        for (const other of [...statics, ...agents.filter((x) => x !== a)]) {
          const verdict = drawVerdict(a, other);
          if (verdict !== 0) expect(Math.sign(rank.get(other.id)! - rank.get(a.id)!), `${a.id} vs ${other.id}`).toBe(-verdict);
        }
      }
    }
  });
});

describe("agentHitBounds", () => {
  it("keeps the sprite's size at native scale and a usable click target when the scene is scaled far down", () => {
    // The 2D placeholder by default; the atlas character is wider and its head reaches about 1.78 m (155.88 px/m of height).
    expect(agentHitBounds(1)).toMatchObject({ left: -26, right: 26 });
    expect(agentHitBounds(1).top).toBeCloseTo(-(1.2 * 155.88 + 8), 0);
    expect(agentHitBounds(1, true)).toMatchObject({ left: -40, right: 40 });
    expect(agentHitBounds(1, true).top).toBeCloseTo(-(1.78 * 155.88 + 8), 0);
    for (const scale of [0.5, 0.106, 0.044]) {
      const b = agentHitBounds(scale);
      expect((b.right - b.left) * scale).toBeGreaterThanOrEqual(24 - 1e-9);
      expect((b.bottom - b.top) * scale).toBeGreaterThanOrEqual(36 - 1e-9);
    }
    expect(agentHitBounds(0).left).toBeLessThan(0);
  });
});

describe("mergeDrawables", () => {
  it("returns the sorted items unchanged with no movers, and keeps their order with movers added", () => {
    const items = sortDrawables([
      { id: "back", gx: 1, gy: 1, w: 1, d: 1 },
      { id: "front", gx: 5, gy: 5, w: 1, d: 1 },
    ]);
    expect(mergeDrawables(items, []).map((d) => d.id)).toEqual(["back", "front"]);
    const merged = mergeDrawables(items, [{ id: "mid", gx: 3, gy: 3, w: 0.4, d: 0.4 }]);
    expect(merged.map((d) => d.id)).toEqual(["back", "mid", "front"]);
  });

  it("orders movers among themselves back to front", () => {
    const merged = mergeDrawables([], [
      { id: "near", gx: 4, gy: 4, w: 0.4, d: 0.4 },
      { id: "far", gx: 2, gy: 2, w: 0.4, d: 0.4 },
    ]);
    expect(merged.map((d) => d.id)).toEqual(["far", "near"]);
  });
});

describe("fitScene", () => {
  const { bounds } = buildLayout(20);

  it("fits the floor and the walls above it inside the canvas at several widths, with the same camera at any DPR", () => {
    for (const width of [480, 896, 1400]) {
      const view = fitScene(bounds, width);
      const corners = [
        gridToScreen(bounds.minGx, bounds.maxGy, 0, view.camera),
        gridToScreen(bounds.maxGx, bounds.minGy, 0, view.camera),
        gridToScreen(bounds.maxGx, bounds.maxGy, 0, view.camera),
        gridToScreen(bounds.minGx, bounds.minGy, 2.4, view.camera),
      ];
      for (const c of corners) {
        expect(c.sx).toBeGreaterThanOrEqual(0);
        expect(c.sx).toBeLessThanOrEqual(width);
        expect(c.sy).toBeGreaterThanOrEqual(0);
        expect(c.sy).toBeLessThanOrEqual(view.height);
      }
      expect(view.width).toBe(width);
    }
  });

  it("never draws larger than the art's native scale", () => {
    expect(fitScene(bounds, 100_000).camera.pxPerM).toBe(180);
  });

  it("ends an L-shaped room's canvas at its floor, with the same camera as for the box round it", () => {
    for (const n of [12, 22]) {
      const layout = buildLayout(n);
      expect(fitScene(layout.bounds, 900, layout.floors)).toEqual(fitScene(layout.bounds, 900));
    }
    const layout = buildLayout(61);
    const boxed = fitScene(layout.bounds, 900);
    const fitted = fitScene(layout.bounds, 900, layout.floors);
    expect(fitted.camera).toEqual(boxed.camera);
    expect(fitted.height).toBeLessThan(boxed.height);
    // The lowest floor corner sits one margin above the canvas's bottom edge.
    const lowest = Math.max(...layout.floors.map((f) => gridToScreen(f.tx + f.w, f.ty + f.d, 0, fitted.camera).sy));
    expect(fitted.height - lowest).toBeGreaterThan(0);
    expect(fitted.height - lowest).toBeLessThan(boxed.height - fitted.height);
    expect(fitScene(layout.bounds, 900, [])).toEqual(boxed);
  });

  it("is limited by the width when the height given is more than the scene needs", () => {
    const wide = fitScene(bounds, 900);
    for (const maxHeight of [wide.height, wide.height + 1, 5000]) {
      expect(fitScene(bounds, 900, undefined, maxHeight)).toEqual(wide);
    }
  });

  it("is limited by the height when the width would make the scene taller, and keeps it centred and whole", () => {
    const wide = fitScene(bounds, 1900);
    const maxHeight = 600;
    expect(wide.height).toBeGreaterThan(maxHeight);
    const view = fitScene(bounds, 1900, undefined, maxHeight);
    expect(view.width).toBe(1900);
    expect(view.height).toBe(maxHeight);
    expect(view.camera.pxPerM).toBeLessThan(wide.camera.pxPerM);
    // The scale is the height fit: the head room above the back corner and the front corner sit one margin inside.
    expect(gridToScreen(bounds.minGx, bounds.minGy, 2.5, view.camera).sy).toBeCloseTo(12);
    expect(gridToScreen(bounds.maxGx, bounds.maxGy, 0, view.camera).sy).toBeCloseTo(maxHeight - 12);
    // Centred: the left and right corners of the floor are the same distance from the canvas edges.
    const left = gridToScreen(bounds.minGx, bounds.maxGy, 0, view.camera).sx;
    const right = gridToScreen(bounds.maxGx, bounds.minGy, 0, view.camera).sx;
    expect(left).toBeGreaterThan(12);
    expect(left).toBeCloseTo(1900 - right);
  });

  it("never returns a height above the limit, whatever the rounding, and never scales past the art's native size", () => {
    for (let maxHeight = 200; maxHeight <= 1400; maxHeight += 7) {
      for (const width of [640, 1152, 1400, 2560]) {
        const view = fitScene(bounds, width, undefined, maxHeight);
        expect(view.height).toBeLessThanOrEqual(maxHeight);
        expect(view.camera.pxPerM).toBeLessThanOrEqual(180);
      }
    }
    expect(fitScene(bounds, 100_000, undefined, 100_000).camera.pxPerM).toBe(180);
  });

  it("gives the same result as before when no maximum height is given", () => {
    for (const n of [0, 1, 12, 20, 61, 200]) {
      const layout = buildLayout(n);
      for (const width of [0, 320, 862, 1400, 2560]) {
        for (const floors of [undefined, layout.floors]) {
          // The fit as it was before the height limit: the scale comes from the width alone.
          const at = (gx: number, gy: number, gz = 0) => gridToScreen(gx, gy, gz);
          const b = layout.bounds;
          const left = at(b.minGx, b.maxGy).sx;
          const top = at(b.minGx, b.minGy, 2.5).sy;
          const bottom = floors?.length ? Math.max(...floors.map((f) => at(f.tx + f.w, f.ty + f.d).sy)) : at(b.maxGx, b.maxGy).sy;
          const contentW = at(b.maxGx, b.minGy).sx - left;
          const inner = Math.max(1, width - 24);
          const scale = Math.min(1, inner / contentW);
          expect(fitScene(b, width, floors)).toEqual({
            camera: { pxPerM: 180 * scale, originX: 12 + (inner - contentW * scale) / 2 - left * scale, originY: 12 - top * scale },
            width,
            height: Math.ceil((bottom - top) * scale + 24),
          });
        }
      }
    }
  });

  it("keeps to a maximum height that has no room for the margins", () => {
    // The two margins alone are 24 px. The view is still no taller than the limit, and a limit under 1 px counts as 1.
    for (const [maxHeight, limit] of [[0, 1], [0.4, 1], [1, 1], [10, 10], [23, 23], [24, 24], [25, 25], [25.9, 25]]) {
      const view = fitScene(bounds, 900, undefined, maxHeight);
      expect(view.height, `maxHeight ${maxHeight}`).toBeGreaterThanOrEqual(1);
      expect(view.height, `maxHeight ${maxHeight}`).toBeLessThanOrEqual(limit);
      expect(view.camera.pxPerM, `maxHeight ${maxHeight}`).toBeGreaterThan(0);
      expect(Number.isFinite(view.camera.originX) && Number.isFinite(view.camera.originY)).toBe(true);
    }
  });

  it("copes with a zero-width container", () => {
    const view = fitScene(bounds, 0);
    expect(Number.isFinite(view.height)).toBe(true);
    expect(view.camera.pxPerM).toBeGreaterThan(0);
  });
});
