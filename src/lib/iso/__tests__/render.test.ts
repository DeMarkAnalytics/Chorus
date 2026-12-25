import { describe, expect, it } from "vitest";
import type { AssetProvider, Sprite } from "@/lib/iso/assets";
import type { ScreenRect } from "@/lib/iso/hit";
import { buildLayout, tileCentre } from "@/lib/iso/layout";
import { drawFloor, liftClearOf, nameTagRect, placeNameTags, zoneLabelBoxes, zoneLabelMeasure } from "@/lib/iso/render";
import { agentItem, fitScene } from "@/lib/iso/scene";
import { sortDrawables } from "@/lib/iso/depth";
import type { Facing8 } from "@/lib/iso/path";

const labels = { desks: "DESKS", waiting: "WAITING", library: "LIBRARY", whiteboards: "WHITEBOARDS", arcade: "ARCADE" };
// Generous text metrics: 8 px per character for the 11 px bold label font.
const measure = (text: string) => text.length * 8;
// The widest tag the placeholder draws: 14 characters of 12 px text plus padding, at DPR 1.
const WIDEST_TAG: Sprite = { image: {} as CanvasImageSource, w: 130, h: 20, anchor: { x: 65, y: 20 }, dpr: 1, source: "placeholder" };
const actors: AssetProvider = { get: () => WIDEST_TAG };

const overlaps = (a: ScreenRect, b: ScreenRect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const pose = (key: string, gx: number, gy: number) => ({ key, gx, gy, gz: 0, facing: "s" as Facing8, walking: false, step: 0 as const });

describe("iso/render zone labels", () => {
  it("labels all five zones, the waiting zone included: the wall zones on their walls, the centre zones along their back edge", () => {
    for (const count of [12, 20, 22]) {
      const layout = buildLayout(count);
      const view = fitScene(layout.bounds, 900);
      const boxes = zoneLabelBoxes(layout, view, labels, measure);
      expect(boxes.map((b) => b.text)).toEqual(["DESKS", "WAITING", "LIBRARY", "WHITEBOARDS", "ARCADE"]);
      const [desks, waiting, library, whiteboards, arcade] = boxes;
      // Never on top of one another.
      for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) expect(overlaps(a.rect, b.rect), `${a.text} over ${b.text}`).toBe(false);
      // The centre zones read left to right, as they stand in the room.
      expect(waiting.sx).toBeGreaterThan(desks.sx);
      expect(arcade.sx).toBeGreaterThan(waiting.sx);
      // The whiteboards' label hangs on the left wall and the library's on the right one, each above its neighbours on the floor.
      expect(whiteboards.sx).toBeLessThan(desks.sx);
      expect(library.sx).toBeGreaterThan(whiteboards.sx);
      expect(whiteboards.sy).toBeLessThan(desks.sy);
      expect(library.sy).toBeLessThan(waiting.sy);
      expect(waiting.rect.w).toBe(7 * 8 + 12);
    }
  });

  it("measures in the label font and leaves the context font as it was", () => {
    const ctx = { font: "10px serif", measureText: (t: string) => ({ width: ctx.font.startsWith("700 11px") ? t.length * 7 : 0 }) };
    expect(zoneLabelMeasure(ctx as unknown as CanvasRenderingContext2D)("ARCADE")).toBe(42);
    expect(ctx.font).toBe("10px serif");
  });

  // The checkpoint screenshots were taken in a 900 px wide dialog; 600 and 1200 cover a narrow and a wide one.
  for (const count of [1, 12, 20, 22]) {
    for (const width of [600, 900, 1200]) {
      it(`keeps every name tag clear of the zone labels at ${count} agents, ${width} px wide`, () => {
        const layout = buildLayout(count);
        const view = fitScene(layout.bounds, width);
        const boxes = zoneLabelBoxes(layout, view, labels, measure);
        // An agent in every slot, and on every tile of the two corridors agents walk along between zones: the row in
        // front of the library and the column beside the whiteboards.
        const spots = Object.values(layout.zones).flatMap((z) => z.slots.map((s) => tileCentre(s.tx, s.ty)));
        const { library, whiteboard } = layout.zones;
        for (let tx = 0; tx < layout.bounds.maxGx; tx++) spots.push(tileCentre(tx, library.d));
        for (let ty = library.d; ty < layout.bounds.maxGy; ty++) spots.push(tileCentre(whiteboard.w, ty));
        const agents = spots.map(({ gx, gy }, i) => agentItem(pose(`a${i}`, gx, gy), `agent-${i}`));
        const tags = placeNameTags(agents, view, actors, 1, boxes);
        expect(tags.size).toBe(agents.length);
        for (const [id, { rect }] of tags) {
          for (const box of boxes) expect(overlaps(rect, box.rect), `${box.text} vs ${id}`).toBe(false);
        }
      });
    }
  }
});

// A typical tag ("agent-12" in 12 px semibold is about 52 px of text plus padding), at DPR 1.
const TYPICAL_TAG: Sprite = { ...WIDEST_TAG, w: 64, anchor: { x: 32, y: 20 } };

/** `perZone` agents in the first slots of every zone, in draw order (back to front), as the canvas passes them. */
function fill(count: number, perZone: number) {
  const layout = buildLayout(count);
  const spots = Object.values(layout.zones).flatMap((z) => z.slots.slice(0, perZone).map((s) => ({ ...tileCentre(s.tx, s.ty), key: s.key })));
  return { layout, agents: sortDrawables(spots.map((s) => agentItem(pose(s.key, s.gx, s.gy), s.key))) };
}

describe("iso/render tag decluttering", () => {
  for (const [kind, sprite] of [["typical", TYPICAL_TAG], ["widest", WIDEST_TAG]] as const) {
  for (const count of [20, 22]) {
    for (const width of [900, 1200]) {
      it(`keeps ${kind} name tags off one another and off the labels at ${count} agents, ${width} px wide`, () => {
        const { layout, agents } = fill(count, Math.ceil(count / 5));
        const view = fitScene(layout.bounds, width);
        const boxes = zoneLabelBoxes(layout, view, labels, measure);
        const tags = [...placeNameTags(agents, view, { get: () => sprite }, 1, boxes).values()];
        for (let i = 0; i < tags.length; i++) {
          for (let j = i + 1; j < tags.length; j++) expect(overlaps(tags[i].rect, tags[j].rect), `tags ${i} and ${j}`).toBe(false);
          for (const box of boxes) expect(overlaps(tags[i].rect, box.rect)).toBe(false);
          // Never more than four steps (tag height plus the 2 px gap) above its head, never below it, and slid at most half its width.
          expect(tags[i].home.y - tags[i].rect.y).toBeGreaterThanOrEqual(0);
          expect(tags[i].home.y - tags[i].rect.y).toBeLessThanOrEqual(4 * (tags[i].home.h + 2) + 1e-6);
          expect(Math.abs(tags[i].rect.x - tags[i].home.x)).toBeLessThanOrEqual(tags[i].home.w / 2 + 1e-6);
        }
      });
    }
  }
  }

  it("keeps the nearest agent's tag above its head and steps the one behind it up", () => {
    const view = fitScene(buildLayout(2).bounds, 900);
    const back = agentItem(pose("back", 4.5, 4.5), "back");
    const front = agentItem(pose("front", 4.5, 4.5), "front");
    const tags = placeNameTags([back, front], view, { get: () => TYPICAL_TAG }, 1, []);
    // Draw order is kept: back first, so the nearer tag draws on top.
    expect([...tags.keys()]).toEqual(["back", "front"]);
    expect(tags.get("front")!.rect).toEqual(tags.get("front")!.home);
    expect(tags.get("back")!.rect.y).toBeCloseTo(tags.get("front")!.rect.y - 2 - 15);
  });

  it("leaves a tag where it is when clearing the others would carry it too far from its agent", () => {
    const view = fitScene(buildLayout(6).bounds, 900);
    // Twelve agents on one spot: past the four steps up and the half-width slides, the furthest tags keep their place.
    const stack = Array.from({ length: 12 }, (_, i) => agentItem(pose(`a${i}`, 4.5, 4.5), `a${i}`));
    const tags = [...placeNameTags(stack, view, { get: () => TYPICAL_TAG }, 1, []).values()];
    for (const { rect, home } of tags) {
      expect(home.y - rect.y).toBeLessThanOrEqual(4 * (15 + 2) + 1e-6);
      expect(Math.abs(rect.x - home.x)).toBeLessThanOrEqual(home.w / 2 + 1e-6);
    }
    // The furthest back (first in draw order) found no clear spot in reach, so it stays above its head.
    expect(tags[0].rect).toEqual(tags[0].home);
  });

  it("only clears zone labels, not other tags, in a scene of more than 60 agents", () => {
    const view = fitScene(buildLayout(61).bounds, 900);
    const stack = Array.from({ length: 61 }, (_, i) => agentItem(pose(`a${i}`, 40.5, 40.5), `a${i}`));
    const tags = placeNameTags(stack, view, { get: () => TYPICAL_TAG }, 1, []);
    for (const { rect, home } of tags.values()) expect(rect).toEqual(home);
  });
});

describe("iso/render name tags", () => {
  it("centres a tag above the head at three quarters of its design size", () => {
    const view = fitScene(buildLayout(1).bounds, 900);
    const tag = nameTagRect({ ...WIDEST_TAG, dpr: 2, w: 260, h: 40, anchor: { x: 130, y: 40 } }, 2.5, 2.5, view);
    expect(tag.w).toBeCloseTo(97.5);
    expect(tag.h).toBeCloseTo(15);
    const centred = nameTagRect(WIDEST_TAG, 2.5, 2.5, view);
    expect(centred.x + centred.w / 2).toBeCloseTo(tag.x + tag.w / 2);
  });

  it("leaves a tag that touches no label where it is", () => {
    const tag = { x: 0, y: 100, w: 50, h: 15 };
    expect(liftClearOf(tag, [{ x: 60, y: 100, w: 40, h: 17 }])).toEqual(tag);
    expect(liftClearOf(tag, [])).toEqual(tag);
  });

  it("lifts a tag straight up above the label it covers", () => {
    const lifted = liftClearOf({ x: 0, y: 100, w: 50, h: 15 }, [{ x: 20, y: 105, w: 40, h: 17 }]);
    expect(lifted).toEqual({ x: 0, y: 105 - 2 - 15, w: 50, h: 15 });
  });

  it("keeps lifting when the first lift lands on another label", () => {
    const labelsAbove = [
      { x: 20, y: 105, w: 40, h: 17 },
      { x: 30, y: 80, w: 40, h: 17 },
    ];
    const lifted = liftClearOf({ x: 0, y: 100, w: 50, h: 15 }, labelsAbove);
    expect(lifted.y).toBe(80 - 2 - 15);
    for (const l of labelsAbove) expect(overlaps(lifted, l)).toBe(false);
  });
});

describe("iso/render floor", () => {
  it("draws every rug with the floor, after the tiles, at its own facing", () => {
    const layout = buildLayout(12);
    const view = fitScene(layout.bounds, 900);
    const calls: { id: string; facing: unknown }[] = [];
    const get = (id: string, facing: unknown) => {
      calls.push({ id, facing });
      return { ...WIDEST_TAG, source: "placeholder" as const };
    };
    const drawn: number[] = [];
    const ctx = { drawImage: () => drawn.push(drawn.length) } as unknown as CanvasRenderingContext2D;
    drawFloor(ctx, layout, view, 1, { props: { get } as unknown as AssetProvider, actors });
    const rugs = layout.props.filter((p) => p.kind === "rug");
    const tiles = layout.bounds.maxGx * layout.bounds.maxGy;
    expect(drawn).toHaveLength(tiles + rugs.length);
    // Sprites are fetched once per floor kind, then once per distinct rug facing, after the tiles.
    const rugCalls = calls.filter((c) => c.id.startsWith("rug"));
    const facings = [...new Set(rugs.map((r) => r.facing ?? 0))];
    expect(facings.length).toBeGreaterThan(1);
    expect(rugCalls).toEqual(facings.map((facing) => ({ id: "rug", facing })));
    expect(calls.findIndex((c) => c.id.startsWith("rug"))).toBeGreaterThan(calls.findLastIndex((c) => c.id.startsWith("floor")));
  });

  it("tiles only an L-shaped room's own floor, not the bare corner of its bounds", () => {
    const layout = buildLayout(61);
    const floor = layout.floors.reduce((sum, f) => sum + f.w * f.d, 0);
    expect(floor).toBeLessThan(layout.bounds.maxGx * layout.bounds.maxGy);
    let drawn = 0;
    const ctx = { drawImage: () => drawn++ } as unknown as CanvasRenderingContext2D;
    const get = () => ({ ...WIDEST_TAG, source: "placeholder" as const });
    drawFloor(ctx, layout, fitScene(layout.bounds, 900, layout.floors), 1, { props: { get } as unknown as AssetProvider, actors });
    expect(drawn).toBe(floor + layout.props.filter((p) => p.kind === "rug").length);
  });
});
