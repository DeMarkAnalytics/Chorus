import { describe, it, expect } from "vitest";
import type { AgentActivity } from "@/lib/agent-activity";
import {
  ACTIVITY_ZONE,
  CHAR_H,
  SCENE_CAPACITY,
  SCENE_H,
  SCENE_W,
  TOP_BAR_H,
  ZONES,
  assignHomeSlots,
  labelRect,
  placeAgents,
  slotRect,
  type SceneAgent,
} from "@/lib/pixel-scene-layout";

const ACTIVITIES: AgentActivity[] = ["working", "waiting", "researching", "planning", "idle"];
const keys = (n: number, prefix = "agent") => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

function overlaps(a: ReturnType<typeof slotRect>, b: ReturnType<typeof slotRect>) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

// Deterministic PRNG so the random state mixes are reproducible.
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("scene zones", () => {
  it("has all five zones, one per activity, each seating the full capacity", () => {
    expect(Object.keys(ZONES).sort()).toEqual(["arcade", "library", "waiting", "whiteboard", "workstation"]);
    expect(new Set(Object.values(ACTIVITY_ZONE)).size).toBe(5);
    for (const zone of Object.values(ZONES)) expect(zone.slots).toHaveLength(SCENE_CAPACITY);
  });

  it("keeps every slot inside the scene, below the top bar", () => {
    for (const zone of Object.values(ZONES)) {
      for (const s of zone.slots) {
        const r = slotRect(s);
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.x + r.w).toBeLessThanOrEqual(SCENE_W);
        expect(r.y).toBeGreaterThanOrEqual(TOP_BAR_H);
        expect(r.y + r.h).toBeLessThanOrEqual(SCENE_H);
      }
    }
  });

  it("has no two slots anywhere in the scene whose characters overlap", () => {
    const all = Object.values(ZONES).flatMap((z) => z.slots.map((s) => ({ id: `${z.id}`, r: slotRect(s) })));
    expect(all).toHaveLength(5 * SCENE_CAPACITY);
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        expect(overlaps(all[i].r, all[j].r), `${all[i].id}#${i} vs ${all[j].id}#${j}`).toBe(false);
      }
    }
  });

  it("keeps every name label clear of other agents' bodies and labels", () => {
    // Slots sharing a home index belong to the same agent, so only one is ever occupied.
    const all = Object.values(ZONES).flatMap((z) =>
      z.slots.map((s, home) => ({ home, body: slotRect(s), label: labelRect(s, z.labelChars) })),
    );
    for (const a of all) {
      for (const b of all) {
        if (a.home === b.home) continue;
        expect(overlaps(a.label, b.body)).toBe(false);
        expect(overlaps(a.label, b.label)).toBe(false);
      }
    }
  });

  it("puts each waiting spot right next to the workstation with the same index", () => {
    ZONES.waiting.slots.forEach((w, i) => {
      const desk = ZONES.workstation.slots[i];
      expect(w.y).toBe(desk.y);
      expect(Math.abs(w.x - desk.x)).toBeLessThanOrEqual(CHAR_H * 2);
    });
  });
});

describe("assignHomeSlots", () => {
  it("gives 20 agents 20 distinct homes in range", () => {
    const homes = assignHomeSlots(keys(20));
    expect(homes.size).toBe(20);
    const values = [...homes.values()];
    expect(new Set(values).size).toBe(20);
    for (const v of values) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(SCENE_CAPACITY);
    }
  });

  it("is deterministic regardless of input order", () => {
    const a = assignHomeSlots(keys(12));
    const b = assignHomeSlots([...keys(12)].reverse());
    expect([...b.entries()].sort()).toEqual([...a.entries()].sort());
  });

  it("keeps an agent's home across re-renders while others come and go", () => {
    let homes = assignHomeSlots(keys(10));
    const before = new Map(homes);
    homes = assignHomeSlots([...keys(10), ...keys(5, "late")], homes);
    homes = assignHomeSlots([...keys(10).slice(3), ...keys(5, "late")], homes);
    homes = assignHomeSlots([...keys(10).slice(3), ...keys(5, "late")], homes);
    for (const k of keys(10).slice(3)) expect(homes.get(k)).toBe(before.get(k));
  });

  it("drops offline agents and frees their home for newcomers", () => {
    const first = assignHomeSlots(keys(20));
    const gone = "agent-4";
    const next = assignHomeSlots([...keys(20).filter((k) => k !== gone), "newcomer"], first);
    expect(next.has(gone)).toBe(false);
    expect(next.get("newcomer")).toBe(first.get(gone));
  });

  it("collapses duplicate keys and leaves agents beyond capacity unplaced", () => {
    const homes = assignHomeSlots([...keys(22), "agent-0"]);
    expect(homes.size).toBe(SCENE_CAPACITY);
  });

  it("ignores a stale previous index outside capacity", () => {
    const homes = assignHomeSlots(["x"], new Map([["x", 99]]));
    expect(homes.get("x")).toBeLessThan(SCENE_CAPACITY);
  });
});

describe("placeAgents", () => {
  it("places each agent in its activity's zone at its home slot", () => {
    const agents: SceneAgent[] = ACTIVITIES.map((activity, i) => ({ key: `k${i}`, name: `A${i}`, activity }));
    const homes = assignHomeSlots(agents.map((a) => a.key));
    for (const p of placeAgents(agents, homes)) {
      expect(p.zone).toBe(ACTIVITY_ZONE[p.activity]);
      expect(p.slot).toBe(ZONES[p.zone].slots[homes.get(p.key)!]);
    }
  });

  it("gives 20 agents distinct, non-overlapping spots in any state mix", () => {
    const rand = mulberry32(42);
    const mixes: AgentActivity[][] = [
      ...ACTIVITIES.map((a) => Array(20).fill(a)),
      ...Array.from({ length: 200 }, () => Array.from({ length: 20 }, () => ACTIVITIES[Math.floor(rand() * 5)])),
    ];
    for (const mix of mixes) {
      const agents = mix.map((activity, i) => ({ key: `agent-${i}`, name: `Agent ${i}`, activity }));
      const placed = placeAgents(agents, assignHomeSlots(agents.map((a) => a.key)));
      expect(placed).toHaveLength(20);
      for (let i = 0; i < placed.length; i++) {
        for (let j = i + 1; j < placed.length; j++) {
          expect(overlaps(slotRect(placed[i].slot), slotRect(placed[j].slot))).toBe(false);
        }
      }
    }
  });

  it("keeps an agent's spot across re-renders when its state is unchanged", () => {
    const agents = keys(20).map((key, i) => ({ key, name: key, activity: ACTIVITIES[i % 5] }));
    const homes1 = assignHomeSlots(agents.map((a) => a.key));
    const homes2 = assignHomeSlots(agents.map((a) => a.key), homes1);
    expect(placeAgents(agents, homes2)).toEqual(placeAgents(agents, homes1));
  });

  it("skips agents that have no home", () => {
    expect(placeAgents([{ key: "a", name: "A", activity: "idle" }], new Map())).toEqual([]);
  });
});
