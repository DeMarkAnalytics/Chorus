// Shared camera math and 20-desk layout for both demos. No three.js import: the sprite demo must stay three-free.
export const ELEVATION_DEG = 30;
export const YAW_DEG = 45;
export const PX_PER_M = 180;
export const SPRITE_SIZE = 256;
export const SPRITE_ANCHOR_Y = 190; // pixel row of the desk's base centre inside each sprite
export const CANVAS_W = 1280;
export const CANVAS_H = 800;
export const COLS = 5;
export const ROWS = 4;
export const SPACING_M = 1.2;
export const BOB_AMPLITUDE_M = 0.03;
export const FPS_WINDOW_MS = 10000;

const el = (ELEVATION_DEG * Math.PI) / 180;
const yaw = (YAW_DEG * Math.PI) / 180;

// Camera basis (orthographic): screen x runs along `right`, screen up along `up`, and `toCam` points at the camera.
export const RIGHT = [Math.cos(yaw), 0, -Math.sin(yaw)];
export const UP = [-Math.sin(el) * Math.sin(yaw), Math.cos(el), -Math.sin(el) * Math.cos(yaw)];
export const TO_CAM = [Math.cos(el) * Math.sin(yaw), Math.sin(el), Math.cos(el) * Math.cos(yaw)];

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// World point -> canvas pixel (origin at canvas centre) plus a depth key (bigger = nearer the camera).
export function project(x, y, z) {
  const p = [x, y, z];
  return { sx: CANVAS_W / 2 + dot(p, RIGHT) * PX_PER_M, sy: CANVAS_H / 2 - dot(p, UP) * PX_PER_M, depth: dot(p, TO_CAM) };
}

export function layout() {
  const desks = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const i = r * COLS + c;
      desks.push({
        i,
        x: (c - (COLS - 1) / 2) * SPACING_M,
        z: (r - (ROWS - 1) / 2) * SPACING_M,
        facing: i % 4,
      });
    }
  }
  return desks;
}

export const bobY = (i, tMs) => BOB_AMPLITUDE_M * Math.sin(tMs / 1000 * 2 * Math.PI * 0.8 + i * 0.7);
