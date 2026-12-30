// Sets of task drafts. Here so that tool schemas and client components can import it without the services.

export const MAX_TASK_SETS = 10;
export const MAX_TASK_DRAFTS_PER_SET = 1_000;
export const MAX_SET_TITLE = 80;
export const MAX_SET_REASON = 200;

/** One of the ordered sets of a proposal's task drafts. */
export interface TaskSetDraft {
  uuid: string;
  title: string;
  /** Why the set can't share the earlier pull request. Every set after the first needs one. */
  reason: string | null;
  taskDraftUuids: string[];
}

/** For the reason of a person who lets a waiting set start. */
export const MAX_ALLOW_REASON = 500;
