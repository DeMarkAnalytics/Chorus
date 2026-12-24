// src/services/notification-types.ts
// The notification types written from activity events, and which of them never
// reach a person. No imports: the listener's resolveNotificationType and the
// wording test both read it.

// Map (targetType:action) → notification type
export const ACTIVITY_NOTIFICATION_TYPES: Readonly<Record<string, string>> = {
  "task:assigned": "task_assigned",
  "task:status_changed": "task_status_changed",
  "task:submitted": "task_submitted_for_verify",
  "task:verified": "task_verified",
  "task:reopened": "task_reopened",
  // An in-progress task changed hands or went back to open: tells the previous owner. Neither is a wake,
  // and neither is in PREF_FIELD_MAP, because the recipient has just lost work it was doing.
  "task:handed_off": "task_handed_off",
  "task:released": "task_released",
  "idea:assigned": "idea_claimed",
  // Proposal entered review (draft → pending). Recipients are the Proposal's
  // USER handlers only (same audience as its Pending item); never agents.
  "proposal:submitted": "proposal_submitted",
  "proposal:approved": "proposal_approved",
  "proposal:rejected_to_draft": "proposal_rejected",
  // comment_added is the same regardless of target type
  "task:comment_added": "comment_added",
  "idea:comment_added": "comment_added",
  "proposal:comment_added": "comment_added",
  "document:comment_added": "comment_added",
  // elaboration events (target type is always "idea")
  "idea:elaboration_started": "elaboration_requested",
  "idea:elaboration_answered": "elaboration_answered",
  // Human verified the elaboration → wake the Idea's assigned daemon agent to
  // write the proposal. Recipient is the agent (resolved in resolveRecipients);
  // deliberately NOT in PREF_FIELD_MAP so the agent wake is never preference-gated.
  "idea:elaboration_verified": "elaboration_verified",
  // Human clicked Start Development → wake the Idea's assigned daemon agent to
  // claim and execute ALL remaining tasks. Same agent-only wake shape as
  // elaboration_verified; deliberately NOT in PREF_FIELD_MAP so the agent wake
  // is never preference-gated.
  "idea:start_development": "start_development",
  // Human clicked Yolo → wake the Idea's assigned daemon agent to drive the
  // WHOLE idea to done via the yolo skill. Same agent-only wake shape as
  // start_development; deliberately NOT in PREF_FIELD_MAP so the agent wake is
  // never preference-gated.
  "idea:yolo_requested": "yolo_requested",
  // elaboration_followup is no longer emitted (the validate/follow-up
  // mechanism was removed); mapping retained for legacy activity rows.
  "idea:elaboration_followup": "elaboration_requested",
  "idea:elaboration_resolved": "elaboration_answered",
  "idea:elaboration_skipped": "elaboration_answered",
  "idea:report_created": "report_created",
  // Generic question rounds; Idea rounds keep emitting the elaboration_* actions above.
  "task:questions_opened": "questions_requested",
  "proposal:questions_opened": "questions_requested",
  "document:questions_opened": "questions_requested",
  "task:questions_answered": "questions_answered",
  "proposal:questions_answered": "questions_answered",
  "document:questions_answered": "questions_answered",
  // The answer has no entry: answerRequest stores the agent's wake with the answer.
  "idea:approval_requested": "approval_requested",
  "task:approval_requested": "approval_requested",
  "proposal:approval_requested": "approval_requested",
  "document:approval_requested": "approval_requested",
};

// Types that only ever wake an agent. The listener drops any other recipient of
// these, so they need no wording in messages/*.json. Every other type above can
// reach a person and must have a `notifications.types.<type>` entry in each
// language (src/i18n/__tests__/notification-type-wording.test.ts).
export const AGENT_ONLY_NOTIFICATION_TYPES: ReadonlySet<string> = new Set([
  "elaboration_verified",
  "start_development",
  "yolo_requested",
]);
