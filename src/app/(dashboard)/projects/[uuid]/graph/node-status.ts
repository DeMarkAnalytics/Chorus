// src/app/(dashboard)/projects/[uuid]/graph/node-status.ts
//
// What the small badge on a graph card says and which colors it has. The canvas
// painter (mindmap-canvas.tsx) passes `(type, statusValue)` and gets the key of
// the label and the color roles.
//
//   - idea           → the derived `badgeHint`, with the labels of the tracker.
//   - proposal, task → the status.
//   - document       → the type (PRD, Tech Design, ...).
//
// The colors of a status come from `@/lib/status-colors`, as in every other
// place. The type of a document is not a status: it is a gray tag with square
// corners and no outline.
//
// Every label key exists in messages/en.json and messages/zh.json. A value
// that is not known resolves to `UNKNOWN_FALLBACK`, so the painter always has
// something to draw.

import { statusColors, type StatusColors } from "@/lib/status-colors";
import type { ResourceGraphNodeType } from "@/services/resource-graph.service";

export interface NodeStatusVisual {
  /** Full i18n key — pass directly to t() (e.g. `useTranslations()` root). */
  labelKey: string;
  /** The class names of the three color roles. A tag has no outline, so the painter leaves `outline` out for it. */
  colors: StatusColors;
  /** A status is a round pill with an outline. A type is a tag with square corners and none. */
  shape: "pill" | "tag";
}

// The badge hint of an idea → key suffix under `ideaTracker.badge.*`.
const IDEA_HINT_I18N: Record<string, string> = {
  open: "open",
  researching: "researching",
  answer_questions: "answerQuestions",
  planning: "planning",
  review_proposal: "reviewProposal",
  building: "building",
  verify_work: "verifyWork",
  done: "done",
  closed: "closed",
};

const PROPOSAL_STATUSES = ["draft", "pending", "approved", "rejected", "revised", "closed"];
const TASK_STATUSES = ["open", "assigned", "in_progress", "to_verify", "done", "closed"];

// Status raw enum value → `status.*` key suffix (same as node-tooltip's
// STATUS_I18N). idea badgeHint values are NOT in here — they route through
// `ideaTracker.badge.*` (IDEA_HINT_I18N above).
export const STATUS_I18N: Record<string, string> = {
  open: "open",
  // proposal
  draft: "draft",
  pending: "pendingReview",
  approved: "approved",
  rejected: "rejected",
  revised: "draft", // no dedicated key
  // task
  assigned: "assigned",
  in_progress: "inProgress",
  to_verify: "toVerify",
  done: "done",
  closed: "closed",
};

// The types of a document → label key.
export const DOC_TYPE_I18N: Record<string, string> = {
  prd: "documents.typePrd",
  tech_design: "documents.typeTechDesign",
  adr: "documents.typeAdr",
  spec: "documents.typeSpec",
  guide: "documents.typeGuide",
  report: "documents.typeReport",
  design: "documents.typeDesign",
  note: "documents.typeNote",
  other: "documents.typeOther",
};

// ---------------------------------------------------------------------------
// Sentinel + fallback
// ---------------------------------------------------------------------------

/**
 * Sentinel value the resource-graph service writes for a node whose status
 * could not be derived to a concrete state (e.g. an idea whose
 * `computeDerivedStatus` returned `badgeHint: null`). Keeping the field a
 * `string` keeps the payload self-describing; renderers map this to the
 * neutral fallback below.
 */
export const STATUS_UNKNOWN_SENTINEL = "unknown";

/**
 * Neutral fallback returned by `resolveNodeStatusVisual` for an unmapped or
 * sentinel status, so the painter always receives a complete record and never
 * fails on a missing key.
 */
export const UNKNOWN_FALLBACK: NodeStatusVisual = {
  labelKey: "graph.status.unknown",
  colors: statusColors("task", null),
  shape: "pill",
};

/** The gray tag of a type. Its outline is not drawn. */
const TYPE_TAG: StatusColors = { surface: "bg-secondary", text: "text-muted-foreground", outline: "border-transparent" };

/**
 * Resolve a `(type, statusValue)` pair to a complete visual record.
 * Unknown / sentinel values resolve to `UNKNOWN_FALLBACK` (no crash).
 */
export function resolveNodeStatusVisual(
  type: ResourceGraphNodeType,
  statusValue: string,
): NodeStatusVisual {
  if (!statusValue || statusValue === STATUS_UNKNOWN_SENTINEL) {
    return UNKNOWN_FALLBACK;
  }

  if (type === "idea") {
    const suffix = IDEA_HINT_I18N[statusValue];
    if (!suffix) return UNKNOWN_FALLBACK;
    return { labelKey: `ideaTracker.badge.${suffix}`, colors: statusColors("idea", statusValue), shape: "pill" };
  }

  if (type === "document") {
    const labelKey = DOC_TYPE_I18N[statusValue];
    if (!labelKey) return UNKNOWN_FALLBACK;
    return { labelKey, colors: TYPE_TAG, shape: "tag" };
  }

  // proposal | task — raw lifecycle status
  const known = type === "proposal" ? PROPOSAL_STATUSES : TASK_STATUSES;
  const suffix = STATUS_I18N[statusValue];
  if (!known.includes(statusValue) || !suffix) return UNKNOWN_FALLBACK;
  return { labelKey: `status.${suffix}`, colors: statusColors(type, statusValue), shape: "pill" };
}

/**
 * Every concrete (i.e. non-fallback) status value the resolver knows, grouped
 * by node type. Exposed for unit testing. Document type strings are listed
 * under `document`.
 */
export const KNOWN_STATUS_VALUES: Record<ResourceGraphNodeType, string[]> = {
  idea: Object.keys(IDEA_HINT_I18N),
  proposal: PROPOSAL_STATUSES,
  task: TASK_STATUSES,
  document: Object.keys(DOC_TYPE_I18N),
};
