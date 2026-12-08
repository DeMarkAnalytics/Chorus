// Procedural pixel art for the workspace scene, drawn in logical scene pixels.
import {
  ARCADE_PER_ROW,
  ARCADE_PITCH,
  ARCADE_ROWS,
  ARCADE_X0,
  LABEL_GAP,
  LIBRARY_ROWS,
  LIBRARY_X0,
  SCENE_CAPACITY,
  SCENE_H,
  SCENE_W,
  TOP_BAR_H,
  WHITEBOARDS,
  ZONES,
  deskCell,
  labelRect,
  hashKey,
  type PlacedAgent,
} from "@/lib/pixel-scene-layout";

type Ctx = CanvasRenderingContext2D;

/** Translated text drawn on the canvas. */
export interface SceneLabels {
  desks: string;
  library: string;
  whiteboards: string;
  arcade: string;
}

const SHIRTS = ["#e0533d", "#3d7be0", "#3dbf6e", "#c48a2a", "#9b59d0", "#2ab3b3", "#d04f8f", "#6b7a8f"];
const SKINS = ["#f1c9a5", "#d9a57b", "#a8754f", "#7a4e2d"];
const HAIRS = ["#2b1d14", "#6b3e1f", "#d8b25a", "#1a1a1a", "#8a8a8a"];

function rect(ctx: Ctx, x: number, y: number, w: number, h: number, color: string) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

function caption(ctx: Ctx, text: string, x: number, y: number) {
  ctx.font = "bold 6px monospace";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = "rgba(40,40,60,0.75)";
  ctx.fillText(text, x, y);
}

function drawFloor(ctx: Ctx) {
  rect(ctx, 0, 0, SCENE_W, SCENE_H, "#c9b99a");
  // Office carpet tiles on the left, wood on the right.
  for (let y = TOP_BAR_H; y < SCENE_H; y += 16) {
    for (let x = 0; x < 272; x += 16) {
      rect(ctx, x, y, 16, 16, ((x + y) / 16) % 2 === 0 ? "#9fa8b8" : "#97a0b0");
    }
  }
  for (let y = TOP_BAR_H; y < SCENE_H; y += 8) rect(ctx, 272, y, SCENE_W - 272, 1, "#b8a785");
  rect(ctx, 270, TOP_BAR_H, 4, SCENE_H - TOP_BAR_H, "#6d6458");
  // Right-side room dividers.
  rect(ctx, 274, 118, SCENE_W - 274, 3, "#6d6458");
  rect(ctx, 274, 218, SCENE_W - 274, 3, "#6d6458");
}

function drawDesks(ctx: Ctx, label: string) {
  for (let i = 0; i < SCENE_CAPACITY; i++) {
    const c = deskCell(i);
    // Desk with monitor and keyboard.
    rect(ctx, c.x + 4, c.y + 14, 34, 14, "#8a5a32");
    rect(ctx, c.x + 4, c.y + 26, 34, 2, "#5e3d22");
    rect(ctx, c.x + 13, c.y + 4, 16, 11, "#2c2f3a");
    rect(ctx, c.x + 14, c.y + 5, 14, 8, "#5fb3e6");
    rect(ctx, c.x + 19, c.y + 15, 4, 2, "#2c2f3a");
    rect(ctx, c.x + 14, c.y + 20, 12, 3, "#d8d8d8");
    // Chair.
    rect(ctx, c.x + 14, c.y + 34, 12, 12, "#3b3b4f");
    // Waiting mat beside the desk.
    rect(ctx, c.x + 41, c.y + 38, 14, 14, "#e8d27a");
    rect(ctx, c.x + 43, c.y + 40, 10, 10, "#f2e3a0");
  }
  caption(ctx, label, 10, TOP_BAR_H + 1);
}

function drawLibrary(ctx: Ctx, label: string) {
  const colors = ["#b03a2e", "#2e6eb0", "#2eb05a", "#b0952e", "#7d2eb0"];
  for (let x = 280; x < SCENE_W - 8; x += 28) {
    rect(ctx, x, 26, 26, 20, "#5e3d22");
    for (let shelf = 0; shelf < 2; shelf++) {
      for (let b = 0; b < 6; b++) {
        rect(ctx, x + 2 + b * 4, 28 + shelf * 9, 3, 7, colors[(x / 4 + b + shelf) % colors.length]);
      }
    }
  }
  for (const feetY of LIBRARY_ROWS) {
    rect(ctx, LIBRARY_X0 - 10, feetY - 26, 200, 8, "#8a5a32");
    rect(ctx, LIBRARY_X0 - 10, feetY - 19, 200, 1, "#5e3d22");
  }
  caption(ctx, label, 278, TOP_BAR_H + 1);
}

function drawWhiteboards(ctx: Ctx, label: string) {
  for (const board of WHITEBOARDS) {
    rect(ctx, board.x, 128, 104, 26, "#8c8c8c");
    rect(ctx, board.x + 2, 130, 100, 22, "#fbfbf8");
    rect(ctx, board.x + 8, 135, 30, 1, "#2e6eb0");
    rect(ctx, board.x + 8, 139, 22, 1, "#2e6eb0");
    rect(ctx, board.x + 50, 134, 14, 10, "#b03a2e");
    rect(ctx, board.x + 51, 135, 12, 8, "#fbfbf8");
    rect(ctx, board.x + 70, 140, 24, 1, "#2eb05a");
    rect(ctx, board.x + 30, 154, 44, 2, "#6d6d6d");
  }
  caption(ctx, label, 278, 121);
}

function drawArcade(ctx: Ctx, label: string) {
  const screens = ["#ff4fa3", "#4fd1ff", "#9dff4f", "#ffcf4f"];
  for (const row of ARCADE_ROWS) {
    for (let i = 0; i < ARCADE_PER_ROW; i++) {
      const x = ARCADE_X0 + i * ARCADE_PITCH;
      rect(ctx, x, row.cabinetY, 14, 24, "#3a2a5c");
      rect(ctx, x + 1, row.cabinetY + 1, 12, 3, screens[(i + 1) % screens.length]);
      rect(ctx, x + 2, row.cabinetY + 6, 10, 8, "#101018");
      rect(ctx, x + 3, row.cabinetY + 7, 8, 6, screens[i % screens.length]);
      rect(ctx, x + 2, row.cabinetY + 16, 10, 3, "#22183a");
      rect(ctx, x + 4, row.cabinetY + 16, 1, 2, "#e04040");
      rect(ctx, x + 9, row.cabinetY + 16, 2, 2, "#40e0e0");
    }
  }
  caption(ctx, label, 278, 221);
}

/** Draw everything that does not move. Callers may cache the result. */
export function drawSceneBackground(ctx: Ctx, labels: SceneLabels) {
  drawFloor(ctx);
  drawDesks(ctx, labels.desks);
  drawLibrary(ctx, labels.library);
  drawWhiteboards(ctx, labels.whiteboards);
  drawArcade(ctx, labels.arcade);
}

export function drawTopBar(ctx: Ctx, projectName: string, countText: string) {
  rect(ctx, 0, 0, SCENE_W, TOP_BAR_H, "#d0d0e0");
  rect(ctx, 0, 0, SCENE_W, 1, "#e4e4f0");
  rect(ctx, 0, TOP_BAR_H - 1, SCENE_W, 1, "#9999aa");
  ctx.font = "bold 7px monospace";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#333";
  ctx.textAlign = "left";
  const name = projectName.length > 40 ? projectName.slice(0, 38) + ".." : projectName;
  ctx.fillText(name, 6, TOP_BAR_H / 2);
  ctx.textAlign = "right";
  ctx.fillStyle = "#336";
  ctx.fillText(countText, SCENE_W - 6, TOP_BAR_H / 2);
}

function agentColors(key: string) {
  const h = hashKey(key);
  return {
    shirt: SHIRTS[h % SHIRTS.length],
    skin: SKINS[(h >>> 8) % SKINS.length],
    hair: HAIRS[(h >>> 16) % HAIRS.length],
  };
}

/** A 12x18 character with its feet at the slot point; `frame` toggles 0/1. */
export function drawAgent(ctx: Ctx, agent: PlacedAgent, frame: number) {
  const { x, y, seated } = agent.slot;
  const { shirt, skin, hair } = agentColors(agent.key);
  const left = x - 6;
  const top = y - 18 + (seated ? 3 : 0);
  // Shadow.
  rect(ctx, left + 1, y - 1, 10, 2, "rgba(0,0,0,0.25)");
  // Head (back view, hair covers most of it).
  rect(ctx, left + 3, top, 6, 6, skin);
  rect(ctx, left + 3, top, 6, 4, hair);
  // Body.
  rect(ctx, left + 2, top + 6, 8, 7, shirt);
  if (seated) {
    rect(ctx, left + 3, top + 13, 6, 2, "#2d3550");
  } else {
    rect(ctx, left + 3, top + 13, 2, 5, "#2d3550");
    rect(ctx, left + 7, top + 13, 2, 5, "#2d3550");
  }
  // Arms: zone-specific hint, refined by the poses task.
  const armY = top + 7 + (agent.zone === "workstation" && frame === 1 ? -1 : 0);
  rect(ctx, left, armY, 2, 5, skin);
  rect(ctx, left + 10, agent.zone === "whiteboard" && frame === 1 ? top + 2 : armY, 2, 5, skin);
  if (agent.zone === "library") rect(ctx, left + 2, top + 8, 8, 4, "#b03a2e");
  if (agent.zone === "waiting") {
    rect(ctx, left + 11, top - 1, 11, 6, "#ffffff");
    for (let d = 0; d < 3; d++) {
      rect(ctx, left + 13 + d * 3, top + 1, 1, 1, d <= frame + 1 ? "#333" : "#bbb");
    }
  }
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function drawAgentLabel(ctx: Ctx, agent: PlacedAgent) {
  ctx.font = "5px monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  // Fit by measured width, not character count: wide (e.g. CJK) glyphs must stay inside labelRect.
  const maxW = labelRect(agent.slot, ZONES[agent.zone].labelChars).w - 2;
  let text = agent.name;
  if (ctx.measureText(text).width > maxW) {
    // Grapheme clusters, so a cut never splits an emoji, ZWJ sequence, flag or combining mark.
    const chars = Array.from(graphemes.segment(text), (g) => g.segment);
    let n = Math.min(chars.length - 1, ZONES[agent.zone].labelChars);
    while (n > 0 && ctx.measureText(chars.slice(0, n).join("") + "…").width > maxW) n--;
    text = chars.slice(0, n).join("") + "…";
  }
  const tw = ctx.measureText(text).width;
  const px = agent.slot.x;
  const py = agent.slot.y - LABEL_GAP;
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.fillRect(px - tw / 2 - 1, py - 6, tw + 2, 7);
  ctx.fillStyle = "#fff";
  ctx.fillText(text, px, py);
}
