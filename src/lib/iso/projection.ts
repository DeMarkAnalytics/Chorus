// Isometric projection for the fixed spike camera (ADR 43641f50): orthographic, 30° elevation, 45° yaw.
// Grid units are metres, origin at the back corner. gx grows down-right on screen, gy down-left, gz up.

export const ELEVATION_DEG = 30;
export const YAW_DEG = 45;
export const PX_PER_M = 180;

const ELEVATION = (ELEVATION_DEG * Math.PI) / 180;
const YAW = (YAW_DEG * Math.PI) / 180;

// Screen pixels per grid metre along each axis, at DPR 1.
const X_STEP = Math.cos(YAW) * PX_PER_M; // horizontal run of one metre of gx or gy (127.28)
const Y_STEP = Math.sin(ELEVATION) * Math.sin(YAW) * PX_PER_M; // vertical drop of one metre of gx or gy (63.64)
const Z_STEP = Math.cos(ELEVATION) * PX_PER_M; // vertical rise of one metre of gz (155.88)

export interface ScreenPoint {
  sx: number;
  sy: number;
}

export interface GridPoint {
  gx: number;
  gy: number;
  gz: number;
}

/** Screen-space placement of the grid: pixels per metre (before DPR) and where the grid origin lands. */
export interface Camera {
  pxPerM: number;
  originX: number;
  originY: number;
}

export const DEFAULT_CAMERA: Readonly<Camera> = { pxPerM: PX_PER_M, originX: 0, originY: 0 };

export function gridToScreen(gx: number, gy: number, gz = 0, camera: Camera = DEFAULT_CAMERA): ScreenPoint {
  const k = camera.pxPerM / PX_PER_M;
  return {
    sx: camera.originX + (gx - gy) * X_STEP * k,
    sy: camera.originY + ((gx + gy) * Y_STEP - gz * Z_STEP) * k,
  };
}

/** The grid point under a screen point, on the horizontal plane at height `gz`. */
export function screenToGrid(sx: number, sy: number, gz = 0, camera: Camera = DEFAULT_CAMERA): GridPoint {
  const k = camera.pxPerM / PX_PER_M;
  const diff = (sx - camera.originX) / (X_STEP * k); // gx - gy
  const sum = ((sy - camera.originY) / k + gz * Z_STEP) / Y_STEP; // gx + gy
  return { gx: (sum + diff) / 2, gy: (sum - diff) / 2, gz };
}

export interface GridBounds {
  minGx: number;
  minGy: number;
  maxGx: number;
  maxGy: number;
}

/** The screen rectangle that encloses a floor area (gz = 0) at DPR 1. */
export function boundsToScreenRect(
  b: GridBounds,
  camera: Camera = DEFAULT_CAMERA,
): { x: number; y: number; w: number; h: number } {
  // Under a 45° yaw the left and right extremes are the side corners, the top and bottom the near and far ones.
  const left = gridToScreen(b.minGx, b.maxGy, 0, camera);
  const right = gridToScreen(b.maxGx, b.minGy, 0, camera);
  const top = gridToScreen(b.minGx, b.minGy, 0, camera);
  const bottom = gridToScreen(b.maxGx, b.maxGy, 0, camera);
  return { x: left.sx, y: top.sy, w: right.sx - left.sx, h: bottom.sy - top.sy };
}
