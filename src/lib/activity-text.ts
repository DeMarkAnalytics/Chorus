import { kindTag } from "@/lib/kind-tag";
import { QUESTION_ANSWER_RECORDED } from "@/types/question-round";

/** The message key of a text, and its color on the Activity page. */
export interface ActivityText {
  i18nKey: string;
  color: string;
}

/** An action also has the color of its dot in the task panel: the same role as its text. */
export interface ActivityActionText extends ActivityText {
  dot: string;
}

// The five meanings of an action. Tailwind only finds whole class names, so none is put together from parts.
const GOOD_RESULT = { color: "text-success-text", dot: "bg-success-text" };
const CHANGE = { color: "text-info-text", dot: "bg-info-text" };
const PERSON_ACTS = { color: "text-warning-text", dot: "bg-warning-text" };
const REFUSED = { color: "text-error-text", dot: "bg-error-text" };
const COMPLETED = { color: "text-status-done-text", dot: "bg-status-done-text" };

/** Shared labels for stored actions on Activity and Overview. */
export const ACTIVITY_ACTIONS = {
  created: { i18nKey: "activity.actionCreated", ...GOOD_RESULT },
  updated: { i18nKey: "activity.actionUpdated", ...CHANGE },
  approved: { i18nKey: "activity.actionApproved", ...GOOD_RESULT },
  rejected: { i18nKey: "activity.actionRejected", ...REFUSED },
  claimed: { i18nKey: "activity.actionClaimed", ...CHANGE },
  at_job_ran: { i18nKey: "activity.actionAtJobRan", ...GOOD_RESULT },
  at_job_missed: { i18nKey: "activity.actionAtJobMissed", ...PERSON_ACTS },
  approval_requested: { i18nKey: "activity.actionApprovalRequested", ...PERSON_ACTS },
  approval_answered: { i18nKey: "activity.actionApprovalAnswered", ...GOOD_RESULT },
  approval_withdrawn: { i18nKey: "activity.actionApprovalWithdrawn", ...CHANGE },
  blocked: { i18nKey: "activity.actionBlocked", ...PERSON_ACTS },
  block_changed: { i18nKey: "activity.actionBlockChanged", ...PERSON_ACTS },
  unblocked: { i18nKey: "activity.actionUnblocked", ...GOOD_RESULT },
  completed: { i18nKey: "activity.actionCompleted", ...COMPLETED },
  // "No design needed" on a proposal, and its Undo.
  design_waived: { i18nKey: "activity.actionDesignWaived", ...PERSON_ACTS },
  design_snapshot_failed: { i18nKey: "activity.actionDesignSnapshotFailed", ...REFUSED },
  design_waiver_removed: { i18nKey: "activity.actionDesignWaiverRemoved", ...CHANGE },
  branch_recorded: { i18nKey: "activity.actionBranchRecorded", ...GOOD_RESULT },
  branch_record_changed: { i18nKey: "activity.actionBranchRecordChanged", ...CHANGE },
  branch_record_removed: { i18nKey: "activity.actionBranchRecordRemoved", ...CHANGE },
  repository_removed: { i18nKey: "activity.actionRepositoryRemoved", ...CHANGE },
  pull_request_merged: { i18nKey: "activity.actionPullRequestMerged", ...GOOD_RESULT },
  pull_request_closed: { i18nKey: "activity.actionPullRequestClosed", ...CHANGE },
  final_review_recorded: { i18nKey: "activity.actionFinalReviewRecorded", ...CHANGE },
  assigned: { i18nKey: "activity.actionAssigned", ...CHANGE },
  status_changed: { i18nKey: "activity.actionStatusChanged", ...CHANGE },
  submitted: { i18nKey: "activity.actionSubmitted", ...CHANGE },
  released: { i18nKey: "activity.actionReleased", ...CHANGE },
  reopened: { i18nKey: "activity.actionReopened", ...CHANGE },
  closed: { i18nKey: "activity.actionClosed", ...CHANGE },
  deleted: { i18nKey: "activity.actionDeleted", ...CHANGE },
  comment_added: { i18nKey: "activity.actionCommentAdded", ...CHANGE },
  mentioned: { i18nKey: "activity.actionMentioned", ...CHANGE },
  reference_added: { i18nKey: "activity.actionReferenceAdded", ...CHANGE },
  edited: { i18nKey: "activity.actionEdited", ...CHANGE },
  reparented: { i18nKey: "activity.actionReparented", ...CHANGE },
  moved: { i18nKey: "activity.actionMoved", ...CHANGE },
  execution_started: { i18nKey: "activity.actionExecutionStarted", ...CHANGE },
  force_status_change: { i18nKey: "activity.actionForceStatusChange", ...CHANGE },
  verified: { i18nKey: "activity.actionVerified", ...CHANGE },
  acceptance_criteria_replaced: { i18nKey: "activity.actionAcceptanceCriteriaReplaced", ...CHANGE },
  review_requested: { i18nKey: "activity.actionReviewRequested", ...CHANGE },
  product_delegated: { i18nKey: "activity.actionProductDelegated", ...CHANGE },
  handed_off: { i18nKey: "activity.actionHandedOff", ...CHANGE },
  rejected_to_draft: { i18nKey: "activity.actionRejectedToDraft", ...CHANGE },
  elaboration_started: { i18nKey: "activity.actionElaborationStarted", ...CHANGE },
  elaboration_answered: { i18nKey: "activity.actionElaborationAnswered", ...CHANGE },
  elaboration_resolved: { i18nKey: "activity.actionElaborationResolved", ...CHANGE },
  elaboration_verified: { i18nKey: "activity.actionElaborationVerified", ...CHANGE },
  elaboration_skipped: { i18nKey: "activity.actionElaborationSkipped", ...CHANGE },
  start_development: { i18nKey: "activity.actionStartDevelopment", ...CHANGE },
  yolo_requested: { i18nKey: "activity.actionYoloRequested", ...CHANGE },
  questions_opened: { i18nKey: "activity.actionQuestionsOpened", ...CHANGE },
  questions_answered: { i18nKey: "activity.actionQuestionsAnswered", ...CHANGE },
  questions_resolved: { i18nKey: "activity.actionQuestionsResolved", ...CHANGE },
  questions_withdrawn: { i18nKey: "activity.actionQuestionsWithdrawn", ...CHANGE },
  [QUESTION_ANSWER_RECORDED]: { i18nKey: "activity.actionQuestionAnswerRecorded", ...CHANGE },
  project_member_added: { i18nKey: "activity.actionProjectMemberAdded", ...CHANGE },
  project_member_role_changed: { i18nKey: "activity.actionProjectMemberRoleChanged", ...CHANGE },
  project_member_removed: { i18nKey: "activity.actionProjectMemberRemoved", ...CHANGE },
  project_visibility_changed: { i18nKey: "activity.actionProjectVisibilityChanged", ...CHANGE },
  project_reordered: { i18nKey: "activity.actionProjectReordered", ...CHANGE },
  project_group_changed: { i18nKey: "activity.actionProjectGroupChanged", ...CHANGE },
  group_updated: { i18nKey: "activity.actionGroupUpdated", ...CHANGE },
  group_deleted: { i18nKey: "activity.actionDeleted", ...CHANGE },
  report_created: { i18nKey: "activity.actionReportCreated", ...CHANGE },
  session_limit_set: { i18nKey: "activity.actionSessionLimitSet", ...CHANGE },
  session_limit_changed: { i18nKey: "activity.actionSessionLimitChanged", ...CHANGE },
  session_limit_cleared: { i18nKey: "activity.actionSessionLimitCleared", ...CHANGE },
  document_created: { i18nKey: "activity.actionCreated", ...GOOD_RESULT },
  task_created: { i18nKey: "activity.actionCreated", ...GOOD_RESULT },
  revoked: { i18nKey: "activity.actionRevoked", ...CHANGE },
  task_set_allowed: { i18nKey: "activity.actionTaskSetAllowed", ...CHANGE },
  task_set_changed: { i18nKey: "activity.actionTaskSetChanged", ...CHANGE },
  swarm_worker_delivered: { i18nKey: "activity.actionSwarmWorkerDelivered", ...CHANGE },
} satisfies Record<string, ActivityActionText>;

export type ActivityAction = keyof typeof ACTIVITY_ACTIONS;

// A kind of item is a tag in the color of its kind. A project and a project group have no kind color.
const ACTIVITY_ENTITIES: Record<string, ActivityText> = {
  idea: { i18nKey: "activity.entityIdea", color: kindTag("idea") },
  proposal: { i18nKey: "activity.entityProposal", color: kindTag("proposal") },
  task: { i18nKey: "activity.entityTask", color: kindTag("task") },
  document: { i18nKey: "activity.entityDocument", color: kindTag("document") },
  project: { i18nKey: "activity.entityProject", color: kindTag(null) },
  project_group: { i18nKey: "activity.entityProjectGroup", color: kindTag(null) },
};

/** The text of an action; an action without its own text reads "updated". */
export function activityAction(action: string): ActivityActionText {
  return Object.hasOwn(ACTIVITY_ACTIONS, action)
    ? ACTIVITY_ACTIONS[action as ActivityAction]
    : ACTIVITY_ACTIONS.updated;
}

/** The dot of an action in the task panel, in the role of its text. Older rows of a task store "task_completed". */
export function activityDot(action: string): string {
  return activityAction(action === "task_completed" ? "completed" : action).dot;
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
