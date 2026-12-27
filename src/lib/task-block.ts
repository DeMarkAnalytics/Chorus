export const TASK_BLOCK_REASON_MAX = 500;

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
  since: string;
  until: string | null;
  setBy: TaskBlockActor | null;
}
