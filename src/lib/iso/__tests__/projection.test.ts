import { describe, expect, it } from "vitest";
import {
  ELEVATION_DEG,
  PX_PER_M,
  YAW_DEG,
  boundsToScreenRect,
  gridToScreen,
  screenToGrid,
  type Camera,
} from "@/lib/iso/projection";

// The spike's camera basis (spike/iso-render/src/shared.js), re-derived here as an independent oracle.
// World x = gx, world y = height (gz), world z = gy.
function spikeProject(gx: number, gy: number, gz: number) {
  const el = (ELEVATION_DEG * Math.PI) / 180;
  const yaw = (YAW_DEG * Math.PI) / 180;
  const right = [Math.cos(yaw), 0, -Math.sin(yaw)];
  const up = [-Math.sin(el) * Math.sin(yaw), Math.cos(el), -Math.sin(el) * Math.cos(yaw)];
  const p = [gx, gz, gy];
  const dot = (a: number[]) => a[0] * p[0] + a[1] * p[1] + a[2] * p[2];
  return { sx: dot(right) * 180, sy: -dot(up) * 180 };
}

describe("iso/projection", () => {
  it("uses the spike camera", () => {
    expect([ELEVATION_DEG, YAW_DEG, PX_PER_M]).toEqual([30, 45, 180]);
  });

  it("puts the origin at the camera origin", () => {
    expect(gridToScreen(0, 0, 0)).toEqual({ sx: 0, sy: 0 });
  });

  it("matches the spike's camera math", () => {
    for (const [gx, gy, gz] of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [3.5, 2.25, 0.75], [-2, 4, 1.2]]) {
      const p = gridToScreen(gx, gy, gz);
      const s = spikeProject(gx, gy, gz);
      expect(p.sx).toBeCloseTo(s.sx, 9);
      expect(p.sy).toBeCloseTo(s.sy, 9);
    }
  });

  it("draws a 1 m tile as the 255 x 127 diamond of the art direction", () => {
    const right = gridToScreen(1, 0);
    const left = gridToScreen(0, 1);
    expect(Math.round(right.sx - left.sx)).toBe(255);
    expect(Math.round(gridToScreen(1, 1).sy)).toBe(127);
  });

  it("runs gx down-right, gy down-left and gz up", () => {
    expect(gridToScreen(1, 0).sx).toBeGreaterThan(0);
    expect(gridToScreen(1, 0).sy).toBeGreaterThan(0);
    expect(gridToScreen(0, 1).sx).toBeLessThan(0);
    expect(gridToScreen(0, 1).sy).toBeGreaterThan(0);
    expect(gridToScreen(0, 0, 1).sy).toBeLessThan(0);
    expect(gridToScreen(0, 0, 1).sy).toBeCloseTo(-155.88, 2);
  });

  it("round-trips grid -> screen -> grid on the floor and at height", () => {
    for (const [gx, gy, gz] of [[0, 0, 0], [5, 3, 0], [12.25, 0.5, 0], [-3, 7, 0], [4, 4, 1.8], [9.5, 2, 0.45]]) {
      const s = gridToScreen(gx, gy, gz);
      const g = screenToGrid(s.sx, s.sy, gz);
      expect(g.gx).toBeCloseTo(gx, 9);
      expect(g.gy).toBeCloseTo(gy, 9);
      expect(g.gz).toBe(gz);
    }
  });

  it("round-trips screen -> grid -> screen", () => {
    for (const [sx, sy] of [[0, 0], [300, 200], [-120, 640], [41.5, -17.25]]) {
      const g = screenToGrid(sx, sy);
      const s = gridToScreen(g.gx, g.gy, 0);
      expect(s.sx).toBeCloseTo(sx, 9);
      expect(s.sy).toBeCloseTo(sy, 9);
    }
  });

  it("applies the camera origin and scale in both directions", () => {
    const camera: Camera = { pxPerM: 90, originX: 400, originY: 50 };
    const s = gridToScreen(2, 1, 0, camera);
    expect(s.sx).toBeCloseTo(400 + (1 * 127.2792206) / 2, 4);
    expect(s.sy).toBeCloseTo(50 + (3 * 63.6396103) / 2, 4);
    const g = screenToGrid(s.sx, s.sy, 0, camera);
    expect(g.gx).toBeCloseTo(2, 9);
    expect(g.gy).toBeCloseTo(1, 9);
  });

  it("encloses a floor area in a screen rectangle", () => {
    const r = boundsToScreenRect({ minGx: 0, minGy: 0, maxGx: 4, maxGy: 2 });
    expect(r.x).toBeCloseTo(gridToScreen(0, 2).sx, 9);
    expect(r.w).toBeCloseTo(gridToScreen(4, 0).sx - gridToScreen(0, 2).sx, 9);
    expect(r.y).toBeCloseTo(0, 9);
    expect(r.h).toBeCloseTo(gridToScreen(4, 2).sy, 9);
  });
});
