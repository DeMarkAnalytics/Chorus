export const TASK_BLOCK_REASON_MAX = 500;

/** Text and icon colour of everything that says a task is blocked. */
export const BLOCKED_TEXT = "text-warning-text";
/** A badge, a line or a box that says so has this surface and this outline. */
export const BLOCKED_SURFACE = "bg-warning-surface";
export const BLOCKED_OUTLINE = "border border-warning-border";

/** Why the server refuses a block, as the key of its text in `tasks.block`. */
export type TaskBlockRefusal = "finished" | "endTimePast" | "recipientWithoutAccess";

export interface TaskBlockActor {
  type: "user" | "agent";
  uuid: string;
  name: string;
  /** Set for people only. */
  avatarSeed?: string | null;
}

export interface TaskBlock {
  reason: string;
  waitingOn: TaskBlockActor | null;
  /** A recipient was recorded but could no longer be resolved. */
  waitingOnUnavailable?: true;
  since: string;
  until: string | null;
  setBy: TaskBlockActor | null;
}
