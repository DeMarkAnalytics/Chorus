import type { BadgeHint } from "@/services/idea.service";

/** The class names of one state. A state is a round pill with all three; a dot or a bar uses `text` alone. */
export interface StatusColors {
  surface: string;
  text: string;
  outline: string;
}

// Tailwind only finds whole class names, so none of them is put together from parts.
const NEUTRAL: StatusColors = { surface: "bg-secondary", text: "text-muted-foreground", outline: "border-border" };
const AGENT_WORKS: StatusColors = { surface: "bg-info-surface", text: "text-info-text", outline: "border-info-border" };
const PERSON_ACTS: StatusColors = { surface: "bg-warning-surface", text: "text-warning-text", outline: "border-warning-border" };
const DONE: StatusColors = { surface: "bg-status-done-surface", text: "text-status-done-text", outline: "border-status-done-border" };
const CLOSED: StatusColors = { surface: "bg-status-closed-surface", text: "text-status-closed-text", outline: "border-status-closed-border" };

export const TASK_STATUS_COLORS: Record<string, StatusColors> = {
  open: { surface: "bg-status-open-surface", text: "text-status-open-text", outline: "border-status-open-border" },
  assigned: { surface: "bg-status-assigned-surface", text: "text-status-assigned-text", outline: "border-status-assigned-border" },
  in_progress: { surface: "bg-status-in-progress-surface", text: "text-status-in-progress-text", outline: "border-status-in-progress-border" },
  to_verify: { surface: "bg-status-to-verify-surface", text: "text-status-to-verify-text", outline: "border-status-to-verify-border" },
  done: DONE,
  closed: CLOSED,
};

export const PROPOSAL_STATUS_COLORS: Record<string, StatusColors> = {
  draft: NEUTRAL,
  pending: PERSON_ACTS,
  approved: { surface: "bg-success-surface", text: "text-success-text", outline: "border-success-border" },
  closed: CLOSED,
};

/** By the badge hint of an idea, which says who has to act. */
export const IDEA_STATUS_COLORS: Record<NonNullable<BadgeHint> | "closed", StatusColors> = {
  open: NEUTRAL,
  researching: AGENT_WORKS,
  planning: AGENT_WORKS,
  building: AGENT_WORKS,
  answer_questions: PERSON_ACTS,
  review_proposal: PERSON_ACTS,
  verify_work: PERSON_ACTS,
  done: DONE,
  closed: CLOSED,
};

/** By the group of the idea tracker, which is the derived status of an idea. */
export const IDEA_GROUP_COLORS: Record<string, StatusColors> = {
  todo: NEUTRAL,
  in_progress: AGENT_WORKS,
  human_conduct_required: PERSON_ACTS,
  done: DONE,
};

const LISTS = {
  task: TASK_STATUS_COLORS,
  proposal: PROPOSAL_STATUS_COLORS,
  idea: IDEA_STATUS_COLORS as Record<string, StatusColors>,
  idea_group: IDEA_GROUP_COLORS,
};

/** The colors of a state. An unknown one is neutral. */
export function statusColors(kind: keyof typeof LISTS, status: string | null | undefined): StatusColors {
  return status && Object.hasOwn(LISTS[kind], status) ? LISTS[kind][status] : NEUTRAL;
}

/** The three class names of a pill in one string. */
export function statusPill(kind: keyof typeof LISTS, status: string | null | undefined): string {
  const { surface, text, outline } = statusColors(kind, status);
  return `${surface} ${text} ${outline}`;
}
