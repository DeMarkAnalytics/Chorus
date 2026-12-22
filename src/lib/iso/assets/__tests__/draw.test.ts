import { describe, expect, it } from "vitest";
import { DEFAULT_CAMERA } from "@/lib/iso/projection";
import { drawContactShadow, drawPrism } from "@/lib/iso/assets/draw";
import { asFake, fakeCanvasFactory } from "./fake-canvas";

function fills(rot: number) {
  const { create } = fakeCanvasFactory();
  const c = create(10, 10) as unknown as { getContext(k: string): CanvasRenderingContext2D };
  const ctx = c.getContext("2d");
  drawPrism(ctx, { cx: 0, cy: 0, w: 1, d: 1, z0: 0, z1: 1, rot, colour: [200, 100, 50] }, DEFAULT_CAMERA, 0, 0);
  return asFake(c).fills;
}

describe("drawPrism", () => {
  it("draws only the two camera-facing sides and the top of an axis-aligned box, shaded right < left < top", () => {
    const f = fills(0);
    expect(f).toEqual(["rgb(144,72,36)", "rgb(176,88,44)", "rgb(200,100,50)"]);
  });

  it("culls back sides at any quarter turn and shows one side when the box is on its corner", () => {
    expect(fills(Math.PI / 2)).toHaveLength(3);
    expect(fills(Math.PI)).toHaveLength(3);
    expect(fills(Math.PI / 4)).toHaveLength(2);
  });
});

describe("drawContactShadow", () => {
  it("is the same size wherever the camera puts the grid origin", () => {
    const radii = (camera: typeof DEFAULT_CAMERA) => {
      const { create } = fakeCanvasFactory();
      const c = create(10, 10) as unknown as { getContext(k: string): CanvasRenderingContext2D };
      drawContactShadow(c.getContext("2d"), 1, 1, camera, 50, 60);
      const [[x0, y0], [x1, y1]] = asFake(c).points;
      return [(x1 - x0) / 2, (y1 - y0) / 2];
    };
    expect(radii({ ...DEFAULT_CAMERA, originX: 900, originY: 400 })).toEqual(radii(DEFAULT_CAMERA));
  });
});
