import type { useTranslations } from "next-intl";
import type { BadgeHint } from "@/services/idea.service";
import { formatDateTime } from "@/lib/format-date";
import { statusPill } from "@/lib/status-colors";

export type TranslateFn = ReturnType<typeof useTranslations>;

// ===== Shared Task Types =====

/** Flattened task shape used across panel components */
export interface FlatTask {
  uuid: string;
  title: string;
  status: string;
  commentCount: number;
  assignee?: { type: string; uuid: string; name: string; avatarSeed?: string | null } | null;
  acceptanceSummary?: {
    total: number;
    required: number;
    passed: number;
    failed: number;
    pending: number;
    requiredPassed: number;
    requiredFailed: number;
    requiredPending: number;
  } | null;
}

// The dot of a task has the text color of its status, which is readable on a card and on a quiet surface.
// Tailwind only finds whole class names, so none of them is put together from parts.
const TASK_STATUS_DOT_COLORS: Record<string, string> = {
  open: "bg-status-open-text",
  assigned: "bg-status-assigned-text",
  in_progress: "bg-status-in-progress-text",
  to_verify: "bg-status-to-verify-text",
  done: "bg-status-done-text",
  closed: "bg-status-closed-text",
};

/** The dot color of a task status (shared by overview-timeline and task-list-view). An unknown status is gray. */
export function getTaskStatusDotColor(status: string): string {
  return Object.hasOwn(TASK_STATUS_DOT_COLORS, status) ? TASK_STATUS_DOT_COLORS[status] : "bg-muted-foreground";
}

// ===== Relative Time Formatting =====

export function formatRelativeTime(dateString: string, t: TranslateFn): string {
  const date = new Date(dateString);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return t("time.justNow");
  if (diffMins < 60) return t("time.minutesAgo", { minutes: diffMins });
  if (diffHours < 24) return t("time.hoursAgo", { hours: diffHours });
  if (diffDays < 7) return t("time.daysAgo", { days: diffDays });
  return formatDateTime(date);
}

// ===== Derived Status UI Mapping =====

/** Pill colors keyed by derived status: the surface, the text and the outline of its group. */
export const DERIVED_STATUS_COLORS: Record<string, string> = {
  todo: statusPill("idea_group", "todo"),
  in_progress: statusPill("idea_group", "in_progress"),
  human_conduct_required: statusPill("idea_group", "human_conduct_required"),
  done: statusPill("idea_group", "done"),
};

/** i18n key mapping for derived status labels (under "ideaTracker.status" namespace) */
export const DERIVED_STATUS_I18N_KEYS: Record<string, string> = {
  todo: "todo",
  in_progress: "inProgress",
  human_conduct_required: "humanConductRequired",
  done: "done",
};

// ===== Badge Hint i18n =====

export const BADGE_HINT_I18N_KEYS: Record<string, string> = {
  open: "open",
  researching: "researching",
  answer_questions: "answerQuestions",
  planning: "planning",
  review_proposal: "reviewProposal",
  building: "building",
  verify_work: "verifyWork",
  done: "done",
};

export function getBadgeHintLabel(badgeHint: BadgeHint, t: TranslateFn): string {
  if (!badgeHint) return "";
  return t(BADGE_HINT_I18N_KEYS[badgeHint] || "open");
}
