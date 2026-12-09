import { describe, it, expect } from "vitest";
import type { AgentActivity } from "@/lib/agent-activity";
import { drawAgent, drawAgentLabel, drawSceneBackground, drawTopBar } from "@/lib/pixel-scene-art";
import { ACTIVITY_ZONE, ZONES, labelRect, type PlacedAgent } from "@/lib/pixel-scene-layout";

// Records fill calls; enough of CanvasRenderingContext2D for the painters.
function recordingCtx(charW = 3.01) {
  const rects: Array<[number, number, number, number]> = [];
  const texts: string[] = [];
  const ctx = {
    fillStyle: "",
    font: "",
    textAlign: "",
    textBaseline: "",
    fillRect: (x: number, y: number, w: number, h: number) => rects.push([x, y, w, h]),
    fillText: (t: string) => texts.push(t),
    // Per code point; "…" and Latin glyphs measure 3.01px, as in Chrome at 5px monospace.
    measureText: (t: string) => ({ width: [...t].reduce((w, ch) => w + (/[\x00-\x7f…]/.test(ch) ? 3.01 : charW), 0) }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, rects, texts };
}

const labels = { desks: "D", library: "L", whiteboards: "W", arcade: "A" };

function placed(activity: AgentActivity, name = "Homer"): PlacedAgent {
  const zone = ACTIVITY_ZONE[activity];
  return { key: `k-${activity}`, name, activity, zone, home: 3, slot: ZONES[zone].slots[3] };
}

describe("pixel scene art", () => {
  it("draws the background with the translated zone captions", () => {
    const { ctx, rects, texts } = recordingCtx();
    drawSceneBackground(ctx, labels);
    expect(texts).toEqual(["D", "L", "W", "A"]);
    expect(rects.length).toBeGreaterThan(100);
  });

  it("draws the top bar with the given count text", () => {
    const { ctx, texts } = recordingCtx();
    drawTopBar(ctx, "x".repeat(60), "3 agents");
    expect(texts[0]).toHaveLength(40);
    expect(texts[1]).toBe("3 agents");
  });

  it.each(["working", "waiting", "researching", "planning", "idle"] as AgentActivity[])(
    "draws a %s agent within a few pixels of its slot",
    (activity) => {
      for (const frame of [0, 1]) {
        const { ctx, rects } = recordingCtx();
        const agent = placed(activity);
        drawAgent(ctx, agent, frame);
        for (const [x, y] of rects) {
          expect(Math.abs(x - agent.slot.x)).toBeLessThanOrEqual(16);
          expect(agent.slot.y - y).toBeLessThanOrEqual(26);
        }
      }
    },
  );

  it.each([0, 1])("keeps the painted stride inside the slot on walking frame %i", (step) => {
    const { ctx, rects } = recordingCtx();
    const agent = placed("planning");
    drawAgent(ctx, { ...agent, step }, step);
    // The first rectangle is a translucent ground shadow, beneath the sprite.
    for (const [, y, , height] of rects.slice(1)) {
      expect(y + height).toBeLessThanOrEqual(agent.slot.y);
    }
  });

  it("shows a name that just fits in full", () => {
    const { ctx, texts } = recordingCtx();
    drawAgentLabel(ctx, placed("idle", "Homer"));
    expect(texts).toEqual(["Homer"]);
  });

  it("never splits an emoji or ZWJ sequence and handles names wider than one glyph", () => {
    // At 4px per emoji, a UTF-16 cut of 5 units (2.5 emoji) would fit; a code-point cut keeps 3 whole ones.
    const { ctx, texts } = recordingCtx(4);
    drawAgentLabel(ctx, placed("idle", "🤖🤖🤖🤖🤖🤖"));
    expect(texts).toEqual(["🤖🤖🤖…"]);
    // A ZWJ sequence is three code points; at 2px each a code-point cut would land inside one.
    const zwj = recordingCtx(2);
    drawAgentLabel(zwj.ctx, placed("idle", "👩‍💻👩‍💻👩‍💻"));
    expect(zwj.texts).toEqual(["👩‍💻👩‍💻…"]);
    const narrow = recordingCtx(40);
    drawAgentLabel(narrow.ctx, placed("idle", "诸葛"));
    expect(narrow.texts).toEqual(["…"]);
  });

  it("keeps wide-glyph labels inside the zone's label width", () => {
    const { ctx, rects, texts } = recordingCtx(5);
    const agent = placed("idle", "诸葛孔明先生");
    drawAgentLabel(ctx, agent);
    const [, , w] = rects[0];
    expect(w).toBeLessThanOrEqual(labelRect(agent.slot, ZONES[agent.zone].labelChars).w);
    expect(ctx.measureText(texts[0]).width).toBeLessThanOrEqual(w);
    expect(texts[0].endsWith("…")).toBe(true);
  });

  it("truncates labels to the zone's width", () => {
    const { ctx, texts } = recordingCtx();
    drawAgentLabel(ctx, placed("idle", "Bartholomew"));
    drawAgentLabel(ctx, placed("working", "Bartholomew"));
    expect(texts).toEqual(["Bart…", "Bartholom…"]);
  });
});
