import { describe, expect, it } from "vitest";
import { activityAction } from "@/lib/activity-text";
import { notificationIconColor } from "@/lib/notification-icon-color";

describe("the color of a notification's icon", () => {
  it.each([
    ["task_assigned", "assigned"], ["idea_claimed", "claimed"], ["proposal_approved", "approved"], ["task_verified", "verified"],
    ["proposal_rejected", "rejected"], ["task_reopened", "reopened"], ["comment_added", "comment_added"], ["mentioned", "mentioned"],
    ["proposal_submitted", "submitted"], ["task_status_changed", "status_changed"], ["task_handed_off", "handed_off"],
    ["task_released", "released"], ["report_created", "report_created"], ["approval_requested", "approval_requested"],
    ["at_job_missed", "at_job_missed"], ["task_set_pr_closed", "pull_request_closed"], ["swarm_run_completed", "completed"],
  ])("%s has the color of %s in Activity", (notification, action) => {
    expect(notificationIconColor(notification)).toBe(activityAction(action).color);
  });

  it.each([
    ["proposal_approved", "text-success-text"],
    ["proposal_rejected", "text-error-text"],
    ["approval_requested", "text-warning-text"],
    ["at_job_missed", "text-warning-text"],
    ["mentioned", "text-info-text"],
    // About swarms, as in the approved picture: a finished run, also with failed parts, has the color of Done.
    ["swarm_run_completed", "text-status-done-text"],
    ["swarm_requested", "text-warning-text"],
    ["swarm_request_cancelled", "text-muted-foreground"],
    ["swarm_run_auto_finalized", "text-muted-foreground"],
    ["task_set_can_start", "text-info-text"],
    ["pull_request_ready", "text-success-text"],
    ["pull_request_too_large", "text-warning-text"],
    ["pull_request_needs_work", "text-warning-text"],
    ["pending_digest", "text-primary"],
    ["not_a_notification", "text-muted-foreground"],
    ["constructor", "text-muted-foreground"],
  ])("%s is %s", (notification, color) => {
    expect(notificationIconColor(notification)).toBe(color);
  });
});
