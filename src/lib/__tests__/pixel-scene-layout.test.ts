import { describe, it, expect } from "vitest";
import type { AgentActivity } from "@/lib/agent-activity";
import { ACTIVITY_ZONE, assignHomeSlots, placeAgents, type SceneAgent } from "@/lib/pixel-scene-layout";

const ACTIVITIES: AgentActivity[] = ["working", "waiting", "researching", "planning", "idle"];
const CAPACITY = 22;
const keys = (n: number, prefix = "agent") => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

describe("activity zones", () => {
  it("maps each of the five activities to its own zone", () => {
    expect(ACTIVITY_ZONE).toEqual({
      working: "workstation",
      waiting: "waiting",
      researching: "library",
      planning: "whiteboard",
      idle: "arcade",
    });
    expect(new Set(Object.values(ACTIVITY_ZONE)).size).toBe(5);
  });
});

describe("assignHomeSlots", () => {
  it("gives 20 agents 20 distinct homes in range", () => {
    const homes = assignHomeSlots(keys(20), new Map(), CAPACITY);
    expect(homes.size).toBe(20);
    const values = [...homes.values()];
    expect(new Set(values).size).toBe(20);
    for (const v of values) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(CAPACITY);
    }
  });

  it("is deterministic regardless of input order", () => {
    const a = assignHomeSlots(keys(12), new Map(), CAPACITY);
    const b = assignHomeSlots([...keys(12)].reverse(), new Map(), CAPACITY);
    expect([...b.entries()].sort()).toEqual([...a.entries()].sort());
  });

  it("keeps an agent's home across re-renders while others come and go", () => {
    let homes = assignHomeSlots(keys(10), new Map(), CAPACITY);
    const before = new Map(homes);
    homes = assignHomeSlots([...keys(10), ...keys(5, "late")], homes, CAPACITY);
    homes = assignHomeSlots([...keys(10).slice(3), ...keys(5, "late")], homes, CAPACITY);
    homes = assignHomeSlots([...keys(10).slice(3), ...keys(5, "late")], homes, CAPACITY);
    for (const k of keys(10).slice(3)) expect(homes.get(k)).toBe(before.get(k));
  });

  it("drops offline agents and frees their home for newcomers", () => {
    const first = assignHomeSlots(keys(22), new Map(), CAPACITY);
    const gone = "agent-4";
    const next = assignHomeSlots([...keys(22).filter((k) => k !== gone), "newcomer"], first, CAPACITY);
    expect(next.has(gone)).toBe(false);
    expect(next.get("newcomer")).toBe(first.get(gone));
  });

  it("collapses duplicate keys and leaves agents beyond capacity unplaced", () => {
    const homes = assignHomeSlots([...keys(25), "agent-0"], new Map(), CAPACITY);
    expect(homes.size).toBe(CAPACITY);
  });

  it("ignores a stale previous index outside capacity", () => {
    const homes = assignHomeSlots(["x"], new Map([["x", 99]]), CAPACITY);
    expect(homes.get("x")).toBeLessThan(CAPACITY);
  });
});

describe("placeAgents", () => {
  it("puts each agent in its activity's zone at its home index", () => {
    const agents: SceneAgent[] = ACTIVITIES.map((activity, i) => ({ key: `k${i}`, name: `A${i}`, activity }));
    const homes = assignHomeSlots(agents.map((a) => a.key), new Map(), CAPACITY);
    for (const p of placeAgents(agents, homes)) {
      expect(p.zone).toBe(ACTIVITY_ZONE[p.activity]);
      expect(p.home).toBe(homes.get(p.key));
    }
  });

  it("keeps an agent's home across re-renders when its state changes", () => {
    const homes = assignHomeSlots(["a"], new Map(), CAPACITY);
    const [working] = placeAgents([{ key: "a", name: "A", activity: "working" }], homes);
    const [idle] = placeAgents([{ key: "a", name: "A", activity: "idle" }], homes);
    expect(idle.home).toBe(working.home);
    expect(idle.zone).not.toBe(working.zone);
  });

  it("skips agents that have no home", () => {
    expect(placeAgents([{ key: "a", name: "A", activity: "idle" }], new Map())).toEqual([]);
  });
});
