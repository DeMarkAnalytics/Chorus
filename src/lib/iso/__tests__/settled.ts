// Test helpers: an agent of a roster, a seeded random source, and where the scene settles one agent, so tests need
// not repeat a place's offset.

import type { IsoLayout } from "@/lib/iso/layout";
import { settledPosition, type AgentPose, type MotionTarget } from "@/lib/iso/motion";
import { sceneTargets } from "@/lib/iso/targets";
import type { AgentActivity } from "@/lib/agent-activity";
import { ACTIVITY_ZONE, type PlacedAgent, type ZoneId } from "@/lib/pixel-scene-layout";

/** An agent in the zone of its activity. */
export const agent = (key: string, activity: AgentActivity, home: number): PlacedAgent => ({ key, name: key, activity, zone: ACTIVITY_ZONE[activity], home });

/** A small seeded generator (mulberry32), so every run of a test makes the same choices. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The target of an agent alone in `zone` at `home`: at a whiteboard it is the only one there, so it writes. */
export function targetAt(layout: IsoLayout, zone: ZoneId, home: number): MotionTarget {
  return sceneTargets([{ key: "a", name: "a", activity: "working", zone, home }], layout).targets[0];
}

/** Where that agent is drawn once settled: grid metres, and the height of the body above the floor. */
export function settledAt(layout: IsoLayout, zone: ZoneId, home: number): { gx: number; gy: number; gz: number } {
  return settledPosition(targetAt(layout, zone, home));
}

/** The pose a target settles into, as `IsoMotion.poses` gives it once the agent has arrived. */
export function settledPose(target: MotionTarget): AgentPose {
  const pose: AgentPose = { key: target.key, ...settledPosition(target), facing: target.facing, walking: false, step: 0 };
  if (target.clip) pose.clip = target.clip;
  if (target.under) pose.under = target.under;
  if (target.sit) pose.sit = target.sit;
  return pose;
}
