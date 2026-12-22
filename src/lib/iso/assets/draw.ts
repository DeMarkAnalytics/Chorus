// Prism drawing for placeholder art: shaded boxes in grid metres, projected with the scene camera.

import { DEFAULT_CAMERA, gridToScreen, type Camera } from "@/lib/iso/projection";
import { CHARCOAL, shade, type Rgb } from "@/lib/iso/assets/color";

// Face shading from the art direction (drawnFaceShading): top 1, left (+gy side) 0.88, right (+gx side) 0.72.
const TOP = 1;
const LEFT = 0.88;
const RIGHT = 0.72;

export interface Prism {
  // Centre of the footprint in grid metres relative to the sprite's base centre, plus size and rotation about gz.
  cx: number;
  cy: number;
  w: number;
  d: number;
  z0: number;
  z1: number;
  // Radians about the vertical axis; 0 keeps w along gx and d along gy.
  rot?: number;
  colour: Rgb;
}

/** Outward unit normals of the four sides of a footprint rotated by `rot`, with their corner pairs. */
function sides(p: Prism) {
  const c = Math.cos(p.rot ?? 0);
  const s = Math.sin(p.rot ?? 0);
  const hw = p.w / 2;
  const hd = p.d / 2;
  const at = (x: number, y: number) => ({ gx: p.cx + x * c - y * s, gy: p.cy + x * s + y * c });
  const corners = [at(-hw, -hd), at(hw, -hd), at(hw, hd), at(-hw, hd)];
  const normals = [
    { nx: s, ny: -c },
    { nx: c, ny: s },
    { nx: -s, ny: c },
    { nx: -c, ny: -s },
  ];
  return corners.map((a, i) => ({ a, b: corners[(i + 1) % 4], ...normals[i] }));
}

/** Fill the camera-facing sides and the top of a prism; `ox`, `oy` is where the base centre lands in the bitmap. */
export function drawPrism(ctx: CanvasRenderingContext2D, p: Prism, camera: Camera, ox: number, oy: number): void {
  const pt = (gx: number, gy: number, gz: number) => {
    const s = gridToScreen(gx, gy, gz, camera);
    return [ox + s.sx, oy + s.sy] as const;
  };
  const poly = (pts: ReadonlyArray<readonly [number, number]>, fill: string) => {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  // The camera looks along (-1, -1), so a side faces it when its normal points toward larger gx + gy.
  const all = sides(p);
  for (const f of all.filter((s) => s.nx + s.ny > 1e-9)) {
    // t runs -1 (pure +gx side) to 1 (pure +gy side), which maps onto the right and left shades.
    const t = Math.max(-1, Math.min(1, f.ny - f.nx));
    const k = (LEFT + RIGHT) / 2 + ((LEFT - RIGHT) / 2) * t;
    poly([pt(f.a.gx, f.a.gy, p.z0), pt(f.b.gx, f.b.gy, p.z0), pt(f.b.gx, f.b.gy, p.z1), pt(f.a.gx, f.a.gy, p.z1)], shade(p.colour, k));
  }
  poly(all.map((f) => pt(f.a.gx, f.a.gy, p.z1)), shade(p.colour, TOP));
}

/** Screen half-width and half-height of a w x d floor footprint. These are offsets, so the camera's origin does not enter them. */
export function footprintRadii(w: number, d: number, camera: Camera): { rx: number; ry: number } {
  const k = camera.pxPerM / DEFAULT_CAMERA.pxPerM;
  const a = gridToScreen(w / 2, d / 2);
  const b = gridToScreen(w / 2, -d / 2);
  return { rx: Math.max(Math.abs(a.sx), Math.abs(b.sx)) * k, ry: Math.max(Math.abs(a.sy), Math.abs(b.sy)) * k };
}

/** Soft ellipse on the floor under a footprint (the art direction draws contact shadows in the renderer). */
export function drawContactShadow(ctx: CanvasRenderingContext2D, w: number, d: number, camera: Camera, ox: number, oy: number): void {
  const { rx, ry } = footprintRadii(w, d, camera);
  ctx.save();
  ctx.globalAlpha = 0.3;
  ctx.fillStyle = shade(CHARCOAL, 1);
  ctx.beginPath();
  ctx.ellipse(ox, oy, 0.8 * rx, 0.8 * ry, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
