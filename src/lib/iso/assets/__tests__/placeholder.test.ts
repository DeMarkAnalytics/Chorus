import { describe, expect, it } from "vitest";
import { buildLayout } from "@/lib/iso/layout";
import { PlaceholderProvider, PLACEHOLDER_ASSET_IDS, baseAssetId, snapDpr } from "@/lib/iso/assets/placeholder";
import { floorAssetId, propAssetId, wallAssetId, spriteDrawRect } from "@/lib/iso/assets";
import type { Facing8 } from "@/lib/iso/path";
import { asFake, fakeCanvasFactory } from "./fake-canvas";

const FACINGS_8: Facing8[] = ["n", "ne", "e", "se", "s", "sw", "w", "nw"];
const FACINGS_4 = [0, 90, 180, 270] as const;

function setup() {
  const f = fakeCanvasFactory();
  return { provider: new PlaceholderProvider({ createCanvas: f.create }), ...f };
}

describe("PlaceholderProvider", () => {
  it("returns a drawn sprite for every zone prop kind, floor and wall the layout can emit", () => {
    const { provider } = setup();
    const layout = buildLayout(20);
    const ids = new Set<string>();
    for (const p of layout.props) for (let i = 0; i < 3; i++) ids.add(propAssetId(p.kind, i));
    for (const z of Object.values(layout.zones)) ids.add(floorAssetId(z.floor));
    for (const w of layout.walls) ids.add(wallAssetId(w.height));
    expect(ids.size).toBeGreaterThan(10);
    for (const id of ids) {
      for (const dpr of [1, 2]) {
        for (const facing of FACINGS_4) {
          const s = provider.get(id, facing, dpr);
          expect(s.source).toBe("placeholder");
          expect(s.dpr).toBe(dpr);
          expect(asFake(s.image).fills.length, `${id}@${facing}x${dpr}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it("covers every placeholder id, including decor", () => {
    const { provider } = setup();
    for (const id of PLACEHOLDER_ASSET_IDS) expect(provider.get(id, 0, 1, { label: "x" }).w).toBeGreaterThan(0);
  });

  it("draws an unknown id, or an inherited object key, as one generic block instead of throwing", () => {
    const { provider } = setup();
    const sofa = provider.get("sofa", 0, 1);
    expect(sofa.source).toBe("placeholder");
    expect(asFake(sofa.image).fills.length).toBeGreaterThan(0);
    for (const id of ["constructor", "toString", "__proto__", "hasOwnProperty"]) expect(provider.get(id, 0, 1)).toBe(sofa);
    expect(provider.get("generic", 0, 1)).toBe(sofa);
  });

  it("draws no contact shadow into sprites, as the baked ones have none", () => {
    const { provider } = setup();
    // Three polygons of four points each; a shadow would add an ellipse's two corner points.
    expect(asFake(provider.get("wait-a", 0, 1).image).points).toHaveLength(12);
  });

  it("sizes bitmaps and anchors from the art-direction frame classes, doubled at DPR 2", () => {
    const { provider } = setup();
    const t1 = provider.get("desk-a", 0, 1);
    const t2 = provider.get("desk-a", 0, 2);
    expect([t1.w, t1.h, t1.anchor.x, t1.anchor.y]).toEqual([256, 448, 128, 384]);
    expect([t2.w, t2.h, t2.anchor.x, t2.anchor.y]).toEqual([512, 896, 256, 768]);
    expect(asFake(t2.image).width).toBe(512);
    const s = provider.get("wait-a", 0, 1);
    expect([s.w, s.h, s.anchor.y]).toEqual([256, 256, 190]);
    const x = provider.get("wall-full", 0, 1);
    expect([x.w, x.h, x.anchor.y]).toEqual([384, 512, 416]);
  });

  it("keeps everything it draws inside the bitmap", () => {
    const { provider } = setup();
    for (const id of PLACEHOLDER_ASSET_IDS.filter((i) => i !== "nametag")) {
      for (const facing of id === "character" ? FACINGS_8 : FACINGS_4) {
        const s = provider.get(id, facing, 2, { tint: "#E06C75" });
        for (const [x, y] of asFake(s.image).points) {
          expect(x, `${id} ${facing} x`).toBeGreaterThanOrEqual(-0.5);
          expect(x, `${id} ${facing} x`).toBeLessThanOrEqual(s.w + 0.5);
          expect(y, `${id} ${facing} y`).toBeGreaterThanOrEqual(-0.5);
          expect(y, `${id} ${facing} y`).toBeLessThanOrEqual(s.h + 0.5);
        }
      }
    }
  });

  it("draws a tinted character at all 8 facings and DPR 1 and 2, each facing different", () => {
    const { provider } = setup();
    for (const dpr of [1, 2]) {
      const shapes = new Set<string>();
      for (const facing of FACINGS_8) {
        const s = provider.get("character", facing, dpr, { tint: "#E06C75" });
        expect(s.anchor).toEqual({ x: 96 * dpr, y: 272 * dpr });
        shapes.add(JSON.stringify(asFake(s.image).points));
      }
      expect(shapes.size).toBe(8);
    }
  });

  it("colours the body with the tint and shades its faces, falling back to grey for a bad tint", () => {
    const { provider } = setup();
    const red = asFake(provider.get("character", "s", 1, { tint: "#E06C75" }).image).fills;
    const blue = asFake(provider.get("character", "s", 1, { tint: "#61AFEF" }).image).fills;
    expect(red).toContain("rgb(224,108,117)"); // top face is unshaded
    expect(red).not.toEqual(blue);
    const bad = asFake(provider.get("character", "s", 1, { tint: "url(x)" }).image).fills;
    expect(bad).toContain("rgb(163,158,147)");
    expect(provider.get("character", "s", 1, { tint: "#E06C75" })).toBe(provider.get("character", "s", 1, { tint: "#E06C75" }));
    expect(provider.get("character", "s", 1, { tint: "#E06C75" })).not.toBe(provider.get("character", "s", 1, { tint: "#61AFEF" }));
  });

  it("shows the visor only when the character faces the camera", () => {
    const { provider } = setup();
    const fills = (f: Facing8) => asFake(provider.get("character", f, 1).image).fills.length;
    expect(fills("s")).toBeGreaterThan(fills("n"));
    expect(fills("se")).toBeGreaterThan(fills("ne"));
  });

  it("turns non-square props with the 4 facings and treats a Facing8 on a prop as 0", () => {
    const { provider } = setup();
    const pts = (f: Parameters<typeof provider.get>[1]) => JSON.stringify(asFake(provider.get("desk-a", f, 1).image).points);
    expect(pts(0)).not.toBe(pts(90));
    expect(pts(0)).not.toBe(pts(270));
    expect(pts(90)).not.toBe(pts(180));
    expect(pts("se")).toBe(pts(0));
  });

  it("turns a prop's front from +gy towards +gx at 90, the way the baked sprites turn", () => {
    const { provider } = setup();
    // A chair's only off-centre part is its backrest, behind the seat. Screen x runs with gx - gy, so the backrest is
    // right of the anchor when the front points along +gy (0) or -gx (270), and left of it for +gx (90) or -gy (180).
    const lean = (facing: 0 | 90 | 180 | 270) => {
      const sprite = provider.get("chair-a", facing, 1);
      const xs = asFake(sprite.image).points.map(([x]) => x);
      return xs.reduce((sum, x) => sum + x, 0) / xs.length - sprite.anchor.x;
    };
    expect(lean(0)).toBeGreaterThan(0.5);
    expect(lean(270)).toBeGreaterThan(0.5);
    expect(lean(90)).toBeLessThan(-0.5);
    expect(lean(180)).toBeLessThan(-0.5);
  });

  it("draws name tags sized to the label, anchored bottom centre, and truncates long labels", () => {
    const { provider } = setup();
    const a = provider.get("nametag", 0, 1, { label: "Homer" });
    const b = provider.get("nametag", 0, 1, { label: "Bob" });
    expect(a.w).toBeGreaterThan(b.w);
    expect(a.anchor).toEqual({ x: a.w / 2, y: a.h });
    expect(asFake(a.image).texts).toEqual(["Homer"]);
    const long = provider.get("nametag", 0, 1, { label: "x".repeat(100) });
    expect(asFake(long.image).texts[0]).toHaveLength(24);
    expect(provider.get("nametag", 0, 2, { label: "Homer" }).h).toBe(40);
  });

  it("caches sprites per (id, facing, dpr) and bounds the name tag cache", () => {
    const { provider, canvases } = setup();
    expect(provider.get("desk-a", 0, 1)).toBe(provider.get("desk-a", 0, 1));
    expect(provider.get("desk-a", 0, 1)).not.toBe(provider.get("desk-a", 90, 1));
    expect(provider.get("desk-a", 0, 1)).not.toBe(provider.get("desk-a", 0, 2));
    expect(provider.get("desk-b", 0, 1)).toBe(provider.get("desk-b", 0, 1));
    const first = provider.get("nametag", 0, 1, { label: "agent-0" });
    for (let i = 1; i <= 300; i++) provider.get("nametag", 0, 1, { label: `agent-${i}` });
    expect(provider.get("nametag", 0, 1, { label: "agent-0" })).not.toBe(first);
    expect(canvases.length).toBeGreaterThan(300);
  });

  it("keeps the sprite cache bounded across tints and zoom steps", () => {
    const { provider, canvases } = setup();
    for (let i = 0; i < 700; i++) provider.get("character", "s", 1, { tint: `#${(i * 2371).toString(16).padStart(6, "0")}` });
    const made = canvases.length;
    // Oldest tints were evicted, so asking for the first again redraws it.
    provider.get("character", "s", 1, { tint: "#000000" });
    expect(canvases.length).toBe(made + 1);
    // 1.01 .. 1.25 all snap to one quarter step, so a zoom drag does not multiply bitmaps.
    const before = canvases.length;
    for (let z = 1.01; z <= 1.25; z += 0.01) provider.get("desk-a", 0, z);
    expect(canvases.length - before).toBe(1);
  });

  it("snaps DPR up to quarter steps in (0, 4], and bad values to 1", () => {
    expect([1, 1.01, 1.25, 1.3, 2, 3.9, 4, 9].map(snapDpr)).toEqual([1, 1.25, 1.25, 1.5, 2, 4, 4, 4]);
    expect([0, -1, Number.NaN, Number.POSITIVE_INFINITY].map(snapDpr)).toEqual([1, 1, 1, 1]);
  });

  it("rounds name tag size to whole device pixels at fractional DPR", () => {
    const { provider } = setup();
    const tag = provider.get("nametag", 0, 1.1, { label: "Homer" });
    expect(Number.isInteger(tag.w) && Number.isInteger(tag.h)).toBe(true);
    expect(tag.anchor).toEqual({ x: tag.w / 2, y: tag.h });
  });

  it("evicts only name tags and shares one sprite between equivalent facings", () => {
    const { provider } = setup();
    const desk = provider.get("desk-a", 0, 1);
    const char = provider.get("character", "s", 1, { tint: "#E06C75" });
    for (let i = 0; i < 300; i++) provider.get("nametag", 0, 1, { label: `agent-${i}` });
    expect(provider.get("desk-a", 0, 1)).toBe(desk);
    expect(provider.get("character", "s", 1, { tint: "#E06C75" })).toBe(char);
    expect(provider.get("desk-a", "se", 1)).toBe(desk);
    expect(provider.get("desk-b", 0, 1)).toBe(provider.get("desk-c", 0, 1));
    expect(provider.get("character", 0, 1, { tint: "#E06C75" })).toBe(char);
  });

  it("clamps a bad DPR to 1 and caps a huge one", () => {
    const { provider } = setup();
    expect(provider.get("wait-a", 0, Number.NaN).dpr).toBe(1);
    expect(provider.get("wait-a", 0, -2).dpr).toBe(1);
    expect(provider.get("wait-a", 0, 50).dpr).toBe(4);
    expect(provider.get("wait-a", 0, 1.1).dpr).toBe(1.25);
  });

  it("maps variant ids to their base kind", () => {
    expect(baseAssetId("desk-c")).toBe("desk");
    expect(baseAssetId("plant")).toBe("plant");
    expect(baseAssetId("floor-wood")).toBe("floor-wood");
  });

  it("places the anchor on the requested point via spriteDrawRect", () => {
    const { provider } = setup();
    const s = provider.get("desk-a", 0, 2);
    const r = spriteDrawRect(s, 100, 200);
    expect(r).toEqual({ x: 100 - 128, y: 200 - 384, w: 256, h: 448 });
    expect(spriteDrawRect(s, 100, 200, 0.5)).toEqual({ x: 100 - 64, y: 200 - 192, w: 128, h: 224 });
  });
});
