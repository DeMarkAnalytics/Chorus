import { BLOCKED_TEXT } from "@/lib/task-block";

/** The message key of a text, and its colour on the Activity page. */
export interface ActivityText {
  i18nKey: string;
  color: string;
}

/** What happened, by stored action code. The Activity page and "Recent activity" on the Overview page both read it. */
export const ACTIVITY_ACTIONS: Record<string, ActivityText> = {
  created: { i18nKey: "activity.actionCreated", color: "text-[#5A9E6F] dark:text-[#6FD19A]" },
  updated: { i18nKey: "activity.actionUpdated", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  approved: { i18nKey: "activity.actionApproved", color: "text-[#5A9E6F] dark:text-[#6FD19A]" },
  rejected: { i18nKey: "activity.actionRejected", color: "text-[#D32F2F] dark:text-[#F08078]" },
  claimed: { i18nKey: "activity.actionClaimed", color: "text-[#7B1FA2] dark:text-[#C98FE0]" },
  at_job_ran: { i18nKey: "activity.actionAtJobRan", color: "text-green-700 dark:text-green-400" },
  at_job_missed: { i18nKey: "activity.actionAtJobMissed", color: "text-amber-700 dark:text-amber-400" },
  approval_requested: { i18nKey: "activity.actionApprovalRequested", color: "text-amber-700 dark:text-amber-400" },
  approval_answered: { i18nKey: "activity.actionApprovalAnswered", color: "text-green-700 dark:text-green-400" },
  approval_withdrawn: { i18nKey: "activity.actionApprovalWithdrawn", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  blocked: { i18nKey: "activity.actionBlocked", color: BLOCKED_TEXT },
  block_changed: { i18nKey: "activity.actionBlockChanged", color: BLOCKED_TEXT },
  unblocked: { i18nKey: "activity.actionUnblocked", color: "text-green-700 dark:text-green-400" },
  completed: { i18nKey: "activity.actionCompleted", color: "text-[#00796B] dark:text-[#4FD1C0]" },
  // "No design needed" on a proposal, and its Undo.
  design_waived: { i18nKey: "activity.actionDesignWaived", color: "text-amber-700 dark:text-amber-400" },
  design_snapshot_failed: { i18nKey: "activity.actionDesignSnapshotFailed", color: "text-[#D32F2F] dark:text-[#F08078]" },
  design_waiver_removed: { i18nKey: "activity.actionDesignWaiverRemoved", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  branch_recorded: { i18nKey: "activity.actionBranchRecorded", color: "text-green-700 dark:text-green-400" },
  branch_record_changed: { i18nKey: "activity.actionBranchRecordChanged", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  branch_record_removed: { i18nKey: "activity.actionBranchRecordRemoved", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  repository_removed: { i18nKey: "activity.actionRepositoryRemoved", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  pull_request_merged: { i18nKey: "activity.actionPullRequestMerged", color: "text-green-700 dark:text-green-400" },
  pull_request_closed: { i18nKey: "activity.actionPullRequestClosed", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  task_set_allowed: { i18nKey: "activity.actionTaskSetAllowed", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  task_set_changed: { i18nKey: "activity.actionTaskSetChanged", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
};

const ACTIVITY_ENTITIES: Record<string, ActivityText> = {
  idea: { i18nKey: "activity.entityIdea", color: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]" },
  proposal: { i18nKey: "activity.entityProposal", color: "bg-[#F3E5F5] dark:bg-[#281630] text-[#7B1FA2] dark:text-[#C98FE0]" },
  task: { i18nKey: "activity.entityTask", color: "bg-[#E3F2FD] dark:bg-[#13253a] text-[#1976D2] dark:text-[#5AA9F0]" },
  document: { i18nKey: "activity.entityDocument", color: "bg-[#E8F5E9] dark:bg-[#14281a] text-[#5A9E6F] dark:text-[#6FD19A]" },
  project: { i18nKey: "activity.entityProject", color: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]" },
};

/** The text of an action; an action without its own text reads "updated". */
export function activityAction(action: string): ActivityText {
  return ACTIVITY_ACTIONS[action] ?? ACTIVITY_ACTIONS.updated;
}

/** The kind of item, shown after the action, whose text can end in "on" or "for". */
export function activityEntity(targetType: string): ActivityText {
  return ACTIVITY_ENTITIES[targetType] ?? ACTIVITY_ENTITIES.project;
}
