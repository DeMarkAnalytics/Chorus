export const TASK_BLOCK_REASON_MAX = 500;

/** Text and icon colour of everything that says a task is blocked. */
export const BLOCKED_TEXT = "text-[#B33C00] dark:text-[#F0A050]";
export const BLOCKED_SURFACE = "bg-[#FFF3E0] dark:bg-[#3a2a12]";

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
