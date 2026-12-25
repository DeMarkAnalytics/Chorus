// Test helper: where the scene settles one agent, so tests need not repeat a place's offset.

import type { IsoLayout } from "@/lib/iso/layout";
import { settledPosition, type AgentPose, type MotionTarget } from "@/lib/iso/motion";
import { sceneTargets } from "@/lib/iso/targets";
import type { ZoneId } from "@/lib/pixel-scene-layout";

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
