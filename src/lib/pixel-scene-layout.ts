// Activity zones for the pixel workspace scene: the state-to-zone mapping and
// stable per-agent home indices. Slot geometry lives in lib/iso/layout.

import type { AgentActivity } from "@/lib/agent-activity";
import { layoutCapacity } from "@/lib/iso/layout";

export type ZoneId = "workstation" | "waiting" | "library" | "whiteboard" | "arcade";

export const ACTIVITY_ZONE: Record<AgentActivity, ZoneId> = {
  working: "workstation",
  waiting: "waiting",
  researching: "library",
  planning: "whiteboard",
  idle: "arcade",
};

// FNV-1a: a cheap, deterministic string hash for preferred slots and colours.
export function hashKey(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Give each online agent a home index in [0, capacity). An agent keeps its
 * previous index while online; new agents take hash-preferred, then next-free.
 * Agents absent from `agentKeys` (offline) drop out and free their index.
 * Agents beyond capacity get no index.
 */
export function assignHomeSlots(
  agentKeys: readonly string[],
  previous: ReadonlyMap<string, number> = new Map(),
  capacity: number = layoutCapacity(new Set(agentKeys).size),
): Map<string, number> {
  const online = [...new Set(agentKeys)];
  const homes = new Map<string, number>();
  const taken = new Set<number>();
  for (const key of online) {
    const prev = previous.get(key);
    if (prev !== undefined && prev >= 0 && prev < capacity && !taken.has(prev)) {
      homes.set(key, prev);
      taken.add(prev);
    }
  }
  const newcomers = online.filter((k) => !homes.has(k)).sort();
  for (const key of newcomers) {
    if (taken.size >= capacity) break;
    let idx = hashKey(key) % capacity;
    while (taken.has(idx)) idx = (idx + 1) % capacity;
    homes.set(key, idx);
    taken.add(idx);
  }
  return homes;
}

export interface SceneAgent {
  key: string;
  name: string;
  activity: AgentActivity;
}

export interface PlacedAgent extends SceneAgent {
  zone: ZoneId;
  home: number;
}

/** Give each agent that has a home index its activity's zone. */
export function placeAgents<T extends SceneAgent>(
  agents: readonly T[],
  homes: ReadonlyMap<string, number>,
): (T & PlacedAgent)[] {
  const placed: (T & PlacedAgent)[] = [];
  for (const agent of agents) {
    const home = homes.get(agent.key);
    if (home !== undefined) placed.push({ ...agent, zone: ACTIVITY_ZONE[agent.activity], home });
  }
  return placed;
}
