import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_ACTIVITIES } from "@/lib/agent-activity";
import {
  ACTIVITY_CLIP,
  CHARACTER_VIEWS,
  CLIP_HEAD_M,
  CLIP_IDS,
  clipFor,
  facingView,
  frameAt,
  headingFromGrid,
  headingFromScreen,
  parseCharacterSheet,
  type CharacterClip,
} from "@/lib/iso/characters";
import { MOVES, type Facing8 } from "@/lib/iso/path";
import { gridToScreen } from "@/lib/iso/projection";

const sheetJson = () => JSON.parse(readFileSync(join(process.cwd(), "public/iso/characters/characters.json"), "utf8"));

describe("state → clip", () => {
  it("maps each of the five states to its clip, unchanged from the state model", () => {
    expect(ACTIVITY_CLIP).toEqual({ working: "type", waiting: "idle-wait", researching: "read", planning: "write", idle: "play" });
    for (const activity of AGENT_ACTIVITIES) expect(clipFor(activity, false)).toBe(ACTIVITY_CLIP[activity]);
  });

  it("walks whenever the agent is moving between slots, whatever its state", () => {
    for (const activity of AGENT_ACTIVITIES) expect(clipFor(activity, true)).toBe("walk");
    expect(clipFor(undefined, true)).toBe("walk");
  });

  it("plays the waiting clip for an agent with no known state", () => {
    expect(clipFor(undefined, false)).toBe("idle-wait");
  });

  it("puts seated clips' heads lower than standing ones", () => {
    expect(CLIP_HEAD_M.type).toBeLessThan(CLIP_HEAD_M["idle-wait"]);
    expect(CLIP_HEAD_M.read).toBeLessThan(CLIP_HEAD_M.play);
  });
});

describe("heading → view", () => {
  it("draws the five rendered headings from their own view, unflipped", () => {
    expect(facingView("s")).toEqual({ view: "S", flip: false });
    expect(facingView("se")).toEqual({ view: "SE", flip: false });
    expect(facingView("e")).toEqual({ view: "E", flip: false });
    expect(facingView("ne")).toEqual({ view: "NE", flip: false });
    expect(facingView("n")).toEqual({ view: "N", flip: false });
  });

  it("draws SW, W and NW as the flipped SE, E and NE views", () => {
    expect(facingView("sw")).toEqual({ view: "SE", flip: true });
    expect(facingView("w")).toEqual({ view: "E", flip: true });
    expect(facingView("nw")).toEqual({ view: "NE", flip: true });
  });

  it("matches the mirror table in characters.json", () => {
    const { mirror } = sheetJson() as { mirror: Record<string, string> };
    for (const [to, from] of Object.entries(mirror)) {
      expect(facingView(to.toLowerCase() as Facing8)).toEqual({ view: from, flip: true });
    }
  });
});

describe("heading quantization", () => {
  it("gives each grid step its path facing, including the three mirrored octants", () => {
    for (const { dx, dy, facing } of MOVES) expect(headingFromGrid(dx, dy)).toBe(facing);
  });

  it("puts the octant edges at 22.5° either side of each step in the grid plane", () => {
    const at = (deg: number) => headingFromGrid(Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180));
    // 0° is +gx (se), 90° is +gy (sw), 180° is -gx (nw), 135° is -gx+gy (w).
    expect(at(22)).toBe("se");
    expect(at(23)).toBe("s");
    expect(at(112)).toBe("sw");
    expect(at(113)).toBe("w");
    expect(at(157)).toBe("w");
    expect(at(158)).toBe("nw");
    expect(at(-158)).toBe("nw");
    expect(at(-157)).toBe("n");
    expect(at(-22)).toBe("se");
    expect(at(-23)).toBe("e");
  });

  it("returns null for no movement or a broken vector", () => {
    expect(headingFromGrid(0, 0)).toBeNull();
    expect(headingFromGrid(Number.NaN, 1)).toBeNull();
    expect(headingFromScreen(0, 0)).toBeNull();
  });

  it("unprojects a screen walk vector to the same facing as its grid step, at any scale", () => {
    for (const { dx, dy, facing } of MOVES) {
      for (const len of [0.3, 1, 7]) {
        const a = gridToScreen(0, 0);
        const b = gridToScreen(dx * len, dy * len);
        expect(headingFromScreen(b.sx - a.sx, b.sy - a.sy)).toBe(facing);
      }
    }
  });

  it("reads straight down and straight right on screen as S and E, and their opposites as N and W", () => {
    expect(headingFromScreen(0, 10)).toBe("s");
    expect(headingFromScreen(10, 0)).toBe("e");
    expect(headingFromScreen(0, -10)).toBe("n");
    expect(headingFromScreen(-10, 0)).toBe("w");
  });
});

describe("frameAt", () => {
  const clip = (fps: number, n: number, loop = true): CharacterClip => ({
    fps,
    loop,
    frames: Object.fromEntries(CHARACTER_VIEWS.map((v) => [v, Array.from({ length: n }, (_, i) => [i, 0])])) as CharacterClip["frames"],
  });

  it("advances at the clip's (decimal) frame rate and loops", () => {
    const walk = clip(5.71, 8);
    expect(frameAt(walk, "S", 0)).toBe(0);
    expect(frameAt(walk, "S", 174)).toBe(0);
    expect(frameAt(walk, "S", 176)).toBe(1);
    expect(frameAt(walk, "S", 8 * (1000 / 5.71) + 1)).toBe(0);
  });

  it("holds the last frame of a clip that does not loop, and frame 0 for a bad clock", () => {
    expect(frameAt(clip(4, 4, false), "N", 60_000)).toBe(3);
    expect(frameAt(clip(4, 4), "N", -50)).toBe(0);
    expect(frameAt(clip(4, 4), "N", Number.NaN)).toBe(0);
  });
});

describe("parseCharacterSheet", () => {
  it("accepts the committed characters.json with every clip in all five views", () => {
    const sheet = parseCharacterSheet(sheetJson());
    expect(sheet.image).toBe("characters.png");
    expect(sheet.mask).toBe("characters-mask.png");
    expect(sheet.frameSize).toEqual({ w: 224, h: 354 });
    expect(sheet.anchor).toEqual({ x: 112, y: 310 });
    for (const id of CLIP_IDS) for (const view of CHARACTER_VIEWS) expect(sheet.clips[id].frames[view].length).toBeGreaterThan(0);
  });

  it("rejects sheets the renderer cannot draw", () => {
    const good = sheetJson();
    const bad = (patch: (j: Record<string, unknown>) => void) => {
      const j = structuredClone(good);
      patch(j);
      return () => parseCharacterSheet(j);
    };
    expect(() => parseCharacterSheet(null)).toThrow(/version/);
    expect(bad((j) => (j.version = 2))).toThrow(/version/);
    expect(bad((j) => (j.image = "../secret.png"))).toThrow(/image/);
    expect(bad((j) => (j.mask = "https://evil.test/m.png"))).toThrow(/mask/);
    expect(bad((j) => (j.frameSize = { w: 0, h: 10 }))).toThrow(/frameSize/);
    expect(bad((j) => (j.anchor = { x: "1", y: 2 }))).toThrow(/anchor/);
    expect(bad((j) => delete (j.clips as Record<string, unknown>).play)).toThrow(/clip play/);
    expect(bad((j) => ((j.clips as Record<string, { fps: number }>).walk.fps = 0))).toThrow(/clip walk/);
    expect(bad((j) => delete (j.clips as Record<string, { frames: Record<string, unknown> }>).read.frames.NE)).toThrow(/frames read NE/);
    expect(bad((j) => ((j.clips as Record<string, { frames: Record<string, unknown> }>).type.frames.S = [[1]]))).toThrow(/frames type S/);
  });
});
