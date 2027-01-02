import { activityAction, type ActivityAction } from "@/lib/activity-text";

// A notification about an action takes the color of that action's text in Activity, so the two can't differ.
const VERBS: Record<string, ActivityAction> = {
  task_assigned: "assigned",
  idea_claimed: "claimed",
  proposal_approved: "approved",
  task_verified: "verified",
  proposal_rejected: "rejected",
  task_reopened: "reopened",
  comment_added: "comment_added",
  mentioned: "mentioned",
  proposal_submitted: "submitted",
  task_status_changed: "status_changed",
  task_handed_off: "handed_off",
  task_released: "released",
  report_created: "report_created",
  approval_requested: "approval_requested",
  at_job_missed: "at_job_missed",
  task_set_pr_closed: "pull_request_closed",
  swarm_run_completed: "completed",
};

const PERSON_ACTS = "text-warning-text";
const ENDED = "text-muted-foreground";
const REQUEST = "text-primary";
// Notifications without an action of their own in Activity.
const OTHERS: Record<string, string> = {
  task_set_can_start: "text-info-text", // the set's state "Can start"
  pull_request_ready: "text-success-text", // the review state "Ready"
  pull_request_too_large: PERSON_ACTS,
  pull_request_needs_work: PERSON_ACTS,
  swarm_requested: PERSON_ACTS,
  swarm_request_cancelled: ENDED,
  swarm_run_auto_finalized: ENDED, // a normal end, not a failure
  idea_creation_requested: REQUEST,
  research_requested: REQUEST,
  pending_digest: REQUEST,
};

/** The color of a notification's icon, in the bell's list and in the toast. */
export function notificationIconColor(action: string): string {
  if (Object.hasOwn(VERBS, action)) return activityAction(VERBS[action]).color;
  return Object.hasOwn(OTHERS, action) ? OTHERS[action] : "text-muted-foreground";
}
