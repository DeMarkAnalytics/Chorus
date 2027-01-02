export const TASK_BLOCK_REASON_MAX = 500;
export const TASK_BLOCK_LINK_MAX = 500;

/** Text and icon colour of everything that says a task is blocked. */
export const BLOCKED_TEXT = "text-warning-text";
/** A badge, a line or a box that says so has this surface and this outline. */
export const BLOCKED_SURFACE = "bg-warning-surface";
export const BLOCKED_OUTLINE = "border border-warning-border";

/** Why the server refuses a block, as the key of its text in `tasks.block`. */
export type TaskBlockRefusal = "finished" | "endTimePast" | "recipientWithoutAccess" | PullRequestRefusal;
/** Why a task can't wait for the pull request that was entered. */
export type PullRequestRefusal = "not_a_pull_request" | "not_watched" | "no_access" | "already_merged";

export interface TaskBlockActor {
  type: "user" | "agent";
  uuid: string;
  name: string;
  /** Set for people only. */
  avatarSeed?: string | null;
}

/** The pull request whose merge clears the block. */
export interface TaskBlockPullRequest {
  url: string;
  /** "Owner/Name#12" */
  name: string;
  /** The name of its Git host. */
  host: string;
  /** null: not known yet. */
  status: "draft" | "open" | "changes_requested" | "approved" | "merged" | "closed" | null;
  /** Why its Git host can't be read now: "not_connected" or the code of the failed read. */
  problem: string | null;
  /** Chorus can't read it, but it has a record: a report of the merge clears the block. */
  waitsForReport?: true;
}

export interface TaskBlock {
  reason: string;
  waitingOn: TaskBlockActor | null;
  /** A recipient was recorded but could no longer be resolved. */
  waitingOnUnavailable?: true;
  since: string;
  until: string | null;
  pullRequest: TaskBlockPullRequest | null;
  setBy: TaskBlockActor | null;
}
