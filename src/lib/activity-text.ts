import { BLOCKED_TEXT } from "@/lib/task-block";
import { QUESTION_ANSWER_RECORDED } from "@/types/question-round";

/** The message key of a text, and its colour on the Activity page. */
export interface ActivityText {
  i18nKey: string;
  color: string;
}

const DEFAULT_ACTION_COLOR = "text-[#1976D2] dark:text-[#5AA9F0]";

/** Shared labels for stored actions on Activity and Overview. */
export const ACTIVITY_ACTIONS = {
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
  final_review_recorded: { i18nKey: "activity.actionFinalReviewRecorded", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  assigned: { i18nKey: "activity.actionAssigned", color: DEFAULT_ACTION_COLOR },
  status_changed: { i18nKey: "activity.actionStatusChanged", color: DEFAULT_ACTION_COLOR },
  submitted: { i18nKey: "activity.actionSubmitted", color: DEFAULT_ACTION_COLOR },
  released: { i18nKey: "activity.actionReleased", color: DEFAULT_ACTION_COLOR },
  reopened: { i18nKey: "activity.actionReopened", color: DEFAULT_ACTION_COLOR },
  closed: { i18nKey: "activity.actionClosed", color: DEFAULT_ACTION_COLOR },
  deleted: { i18nKey: "activity.actionDeleted", color: DEFAULT_ACTION_COLOR },
  comment_added: { i18nKey: "activity.actionCommentAdded", color: DEFAULT_ACTION_COLOR },
  mentioned: { i18nKey: "activity.actionMentioned", color: DEFAULT_ACTION_COLOR },
  reference_added: { i18nKey: "activity.actionReferenceAdded", color: DEFAULT_ACTION_COLOR },
  edited: { i18nKey: "activity.actionEdited", color: DEFAULT_ACTION_COLOR },
  reparented: { i18nKey: "activity.actionReparented", color: DEFAULT_ACTION_COLOR },
  moved: { i18nKey: "activity.actionMoved", color: DEFAULT_ACTION_COLOR },
  execution_started: { i18nKey: "activity.actionExecutionStarted", color: DEFAULT_ACTION_COLOR },
  force_status_change: { i18nKey: "activity.actionForceStatusChange", color: DEFAULT_ACTION_COLOR },
  verified: { i18nKey: "activity.actionVerified", color: DEFAULT_ACTION_COLOR },
  acceptance_criteria_replaced: { i18nKey: "activity.actionAcceptanceCriteriaReplaced", color: DEFAULT_ACTION_COLOR },
  review_requested: { i18nKey: "activity.actionReviewRequested", color: DEFAULT_ACTION_COLOR },
  product_delegated: { i18nKey: "activity.actionProductDelegated", color: DEFAULT_ACTION_COLOR },
  handed_off: { i18nKey: "activity.actionHandedOff", color: DEFAULT_ACTION_COLOR },
  rejected_to_draft: { i18nKey: "activity.actionRejectedToDraft", color: DEFAULT_ACTION_COLOR },
  elaboration_started: { i18nKey: "activity.actionElaborationStarted", color: DEFAULT_ACTION_COLOR },
  elaboration_answered: { i18nKey: "activity.actionElaborationAnswered", color: DEFAULT_ACTION_COLOR },
  elaboration_resolved: { i18nKey: "activity.actionElaborationResolved", color: DEFAULT_ACTION_COLOR },
  elaboration_verified: { i18nKey: "activity.actionElaborationVerified", color: DEFAULT_ACTION_COLOR },
  elaboration_skipped: { i18nKey: "activity.actionElaborationSkipped", color: DEFAULT_ACTION_COLOR },
  start_development: { i18nKey: "activity.actionStartDevelopment", color: DEFAULT_ACTION_COLOR },
  yolo_requested: { i18nKey: "activity.actionYoloRequested", color: DEFAULT_ACTION_COLOR },
  questions_opened: { i18nKey: "activity.actionQuestionsOpened", color: DEFAULT_ACTION_COLOR },
  questions_answered: { i18nKey: "activity.actionQuestionsAnswered", color: DEFAULT_ACTION_COLOR },
  questions_resolved: { i18nKey: "activity.actionQuestionsResolved", color: DEFAULT_ACTION_COLOR },
  questions_withdrawn: { i18nKey: "activity.actionQuestionsWithdrawn", color: DEFAULT_ACTION_COLOR },
  [QUESTION_ANSWER_RECORDED]: { i18nKey: "activity.actionQuestionAnswerRecorded", color: DEFAULT_ACTION_COLOR },
  project_member_added: { i18nKey: "activity.actionProjectMemberAdded", color: DEFAULT_ACTION_COLOR },
  project_member_role_changed: { i18nKey: "activity.actionProjectMemberRoleChanged", color: DEFAULT_ACTION_COLOR },
  project_member_removed: { i18nKey: "activity.actionProjectMemberRemoved", color: DEFAULT_ACTION_COLOR },
  project_visibility_changed: { i18nKey: "activity.actionProjectVisibilityChanged", color: DEFAULT_ACTION_COLOR },
  project_reordered: { i18nKey: "activity.actionProjectReordered", color: DEFAULT_ACTION_COLOR },
  project_group_changed: { i18nKey: "activity.actionProjectGroupChanged", color: DEFAULT_ACTION_COLOR },
  group_updated: { i18nKey: "activity.actionGroupUpdated", color: DEFAULT_ACTION_COLOR },
  group_deleted: { i18nKey: "activity.actionDeleted", color: DEFAULT_ACTION_COLOR },
  report_created: { i18nKey: "activity.actionReportCreated", color: DEFAULT_ACTION_COLOR },
  session_limit_set: { i18nKey: "activity.actionSessionLimitSet", color: DEFAULT_ACTION_COLOR },
  session_limit_changed: { i18nKey: "activity.actionSessionLimitChanged", color: DEFAULT_ACTION_COLOR },
  session_limit_cleared: { i18nKey: "activity.actionSessionLimitCleared", color: DEFAULT_ACTION_COLOR },
  document_created: { i18nKey: "activity.actionCreated", color: "text-[#5A9E6F] dark:text-[#6FD19A]" },
  task_created: { i18nKey: "activity.actionCreated", color: "text-[#5A9E6F] dark:text-[#6FD19A]" },
  revoked: { i18nKey: "activity.actionRevoked", color: DEFAULT_ACTION_COLOR },
  task_set_allowed: { i18nKey: "activity.actionTaskSetAllowed", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  task_set_changed: { i18nKey: "activity.actionTaskSetChanged", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  swarm_worker_delivered: { i18nKey: "activity.actionSwarmWorkerDelivered", color: DEFAULT_ACTION_COLOR },
} satisfies Record<string, ActivityText>;

export type ActivityAction = keyof typeof ACTIVITY_ACTIONS;

const ACTIVITY_ENTITIES: Record<string, ActivityText> = {
  idea: { i18nKey: "activity.entityIdea", color: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]" },
  proposal: { i18nKey: "activity.entityProposal", color: "bg-[#F3E5F5] dark:bg-[#281630] text-[#7B1FA2] dark:text-[#C98FE0]" },
  task: { i18nKey: "activity.entityTask", color: "bg-[#E3F2FD] dark:bg-[#13253a] text-[#1976D2] dark:text-[#5AA9F0]" },
  document: { i18nKey: "activity.entityDocument", color: "bg-[#E8F5E9] dark:bg-[#14281a] text-[#5A9E6F] dark:text-[#6FD19A]" },
  project: { i18nKey: "activity.entityProject", color: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]" },
  project_group: { i18nKey: "activity.entityProjectGroup", color: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]" },
};

/** The text of an action; an action without its own text reads "updated". */
export function activityAction(action: string): ActivityText {
  return Object.hasOwn(ACTIVITY_ACTIONS, action)
    ? ACTIVITY_ACTIONS[action as ActivityAction]
    : ACTIVITY_ACTIONS.updated;
}

/** The kind of item, shown after the action, whose text can end in "on" or "for". */
export function activityEntity(targetType: string): ActivityText {
  return ACTIVITY_ENTITIES[targetType] ?? ACTIVITY_ENTITIES.project;
}

export function activityActorName(
  activity: { actorType: string; actorName: string },
  t: (key: "common.system") => string,
): string {
  return activity.actorType === "system" ? t("common.system") : activity.actorName;
}
