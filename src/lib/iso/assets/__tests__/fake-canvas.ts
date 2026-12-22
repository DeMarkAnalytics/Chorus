// A recording stand-in for canvas: vitest runs in node, so there is no bitmap, only the drawing calls.

import type { CanvasFactory } from "@/lib/iso/assets/types";

export interface FakeCanvas {
  width: number;
  height: number;
  fills: string[];
  points: Array<[number, number]>;
  texts: string[];
  getContext(kind: string): unknown;
}

export function fakeCanvasFactory(): { create: CanvasFactory; canvases: FakeCanvas[] } {
  const canvases: FakeCanvas[] = [];
  const create = ((width: number, height: number) => {
    const c: FakeCanvas = {
      width,
      height,
      fills: [],
      points: [],
      texts: [],
      getContext() {
        const state = { fillStyle: "" as string };
        const ctx: Record<string, unknown> = {
          font: "",
          textAlign: "",
          textBaseline: "",
          globalAlpha: 1,
          moveTo: (x: number, y: number) => c.points.push([x, y]),
          lineTo: (x: number, y: number) => c.points.push([x, y]),
          fill: () => c.fills.push(state.fillStyle),
          fillRect: (x: number, y: number, w: number, h: number) => {
            c.points.push([x, y], [x + w, y + h]);
            c.fills.push(state.fillStyle);
          },
          ellipse: (x: number, y: number, rx: number, ry: number) => c.points.push([x - rx, y - ry], [x + rx, y + ry]),
          fillText: (t: string) => c.texts.push(t),
          measureText: (t: string) => ({ width: t.length * 7 }),
          beginPath: () => {},
          closePath: () => {},
          save: () => {},
          restore: () => {},
        };
        Object.defineProperty(ctx, "fillStyle", { get: () => state.fillStyle, set: (v: string) => (state.fillStyle = v) });
        return ctx;
      },
    };
    canvases.push(c);
    return c as unknown as HTMLCanvasElement;
  }) as CanvasFactory;
  return { create, canvases };
}

export const asFake = (image: unknown) => image as FakeCanvas;
