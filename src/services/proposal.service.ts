import { CLEAR_TASK_BLOCK } from "./task-block-fields";
// src/services/proposal.service.ts
// Proposal Service Layer (ARCHITECTURE.md §3.1 Service Layer)
// UUID-Based Architecture: All operations use UUIDs
// Container Model: Proposal contains documentDrafts and taskDrafts

import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { isIdeaTeamProductDelegate, type IdeaTeamActor } from "./idea-team.service";
import { createActivityInTx } from "./activity.service";
import { assertDesignGate, designGateIssues, validationFailureMessage } from "./design-plugins/design-gate.service";
import { pinForProposalInBackground, unpinForProposalInTx } from "./design-plugins/snapshot.service";
import { DesignChangedError, prepareDesignApproval, submittedDesignsFor, type DesignCheckResult, type ShownDesigns } from "./design-plugins/design-check.service";
import { Prisma } from "@/generated/prisma/client";
import { formatCreatedBy, formatReview, resolveAssigneeAgentUuid, batchResolveActorIdentities, type ActorIdentityMap } from "@/lib/uuid-resolver";
import { eventBus } from "@/lib/event-bus";
import { assertNoOpenRound } from "./question-round-gate";
import { accessibleProjectUuids, requireProjectAccess } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";
import { lockResearchProject } from "@/services/research-eligibility.service";
import { createDocumentFromProposal } from "./document.service";
import {
  copyRepositoriesToIdea, lockIdeaOfProposal, removeCopiedRepositories, storedRepositories, withRepositories, withoutRepository, type ProposalRepository,
} from "./idea-branches/repositories";
import { createTaskSets, deleteTaskSets, newTaskSets, storedTaskSets, taskSetIssues, withoutTaskDraft, type TaskSetInput } from "./task-set-drafts";
import type { TaskSetDraft } from "@/types/task-set";
import { isRecord } from "@/lib/action-args";
import { ApiError } from "@/lib/api-handler";
import { isPrismaNotFound } from "@/lib/errors";
import { assertTaskStoryPoints } from "./task-story-points-guard";
import { assertText } from "./text-field-guard";
import { FINISHED_TASK_STATUSES } from "./task-completion";
import { startReviewRefresh, type ReviewChange } from "./pull-request-review-notice.service";
import { createTasksFromProposal } from "./task.service";
import { directIdeaUuidOfProposal } from "./lineage.service";
import { prepareWaitingTaskRefresh } from "./waiting-task-refresh.service";
import { getReviewWarningInTx, type ReviewWarning } from "./review-status.service";
import {
  ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE,
  hasNonEmptyAcceptanceCriteria,
  normalizeAcceptanceCriteria,
  storedDraftCriteria,
} from "@/lib/acceptance-criteria";

type ExtendedTransactionClient = Omit<
  typeof prisma,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends"
>;

// ===== Draft Helper Functions =====

// Records, so that a field added to a draft type has to be listed here too.
const DOCUMENT_DRAFT_FIELDS: Record<keyof Omit<DocumentDraft, "uuid">, true> = { type: true, title: true, content: true };
const TASK_DRAFT_FIELDS: Record<keyof Omit<TaskDraft, "uuid">, true> = {
  title: true, description: true, storyPoints: true, priority: true, isDeploy: true,
  acceptanceCriteria: true, acceptanceCriteriaItems: true, dependsOnDraftUuids: true, kind: true,
};

// Drops the UUID and unknown keys. An undefined value is kept and clears the stored one; server actions and MCP never deliver one.
function pickFields<T extends object>(input: T, fields: Record<string, true>) {
  return Object.fromEntries(Object.entries(input).filter(([key]) => Object.hasOwn(fields, key))) as Omit<T, "uuid">;
}

const isCriterion = (item: unknown) => isRecord(item) && (item.required == null || typeof item.required === "boolean");

// REST and the server actions pass drafts on unparsed.
function assertDraftList(field: string, value: unknown, isItem: (item: unknown) => boolean, items: string) {
  if (value === undefined || value === null || (Array.isArray(value) && value.every(isItem))) return;
  throw new ApiError("VALIDATION_ERROR", `${field} must be an array of ${items}`, 422);
}

// The known fields of a document draft.
function pickDocumentDraftFields<T extends Partial<DocumentDraft>>(input: T) {
  for (const field of ["type", "title", "content"] as const) assertText(`Document draft ${field}`, input[field]);
  return pickFields(input, DOCUMENT_DRAFT_FIELDS);
}

// The known fields of a task draft. A null description means none. A repeated dependency is kept once, because approval stores each pair only once.
function pickTaskDraftFields<T extends TaskDraftUpdates & { uuid?: string }>(input: T) {
  assertDraftList("acceptanceCriteriaItems", input.acceptanceCriteriaItems, isCriterion, "objects with a description and an optional boolean required");
  assertDraftList("dependsOnDraftUuids", input.dependsOnDraftUuids, (item) => typeof item === "string", "strings");
  assertTaskStoryPoints(input.storyPoints);
  if (input.isDeploy !== undefined && typeof input.isDeploy !== "boolean") {
    throw new ApiError("VALIDATION_ERROR", "Task draft isDeploy must be a boolean", 422);
  }
  for (const field of ["title", "priority", "acceptanceCriteria", "kind"] as const) assertText(`Task draft ${field}`, input[field]);
  assertText("Task draft description", input.description, { nullable: true });
  const fields = pickFields(input, TASK_DRAFT_FIELDS);
  if (input.dependsOnDraftUuids) return { ...fields, dependsOnDraftUuids: [...new Set(input.dependsOnDraftUuids)] };
  return fields;
}

// Criteria can be unchecked JSON, and the criteria helpers throw on a description that is not a string.
function criteriaWithText({ acceptanceCriteriaItems: items }: Pick<TaskDraft, "acceptanceCriteriaItems">) {
  return Array.isArray(items) ? items.filter((item) => typeof item?.description === "string") : [];
}

// Only strings: other values can differ here and be equal once they are stored as JSON.
function draftUuid(uuid: unknown): string {
  if (!uuid) return randomUUID();
  if (typeof uuid !== "string") throw new ApiError("VALIDATION_ERROR", "Draft UUIDs must be strings", 422);
  return uuid;
}

// The known fields of a DocumentDraft, with a UUID
export function ensureDocumentDraftUuid(draft: DocumentDraftInput): DocumentDraft {
  return {
    ...pickDocumentDraftFields(draft),
    uuid: draftUuid(draft.uuid),
  };
}

// The known fields of a TaskDraft, with a UUID and only the criteria whose description is text
export function ensureTaskDraftUuid(draft: TaskDraftInput): TaskDraft {
  return {
    ...pickTaskDraftFields(draft),
    acceptanceCriteriaItems: draft.acceptanceCriteriaItems
      ? criteriaWithText(draft).map(({ description, required }) => ({ description, required }))
      : undefined,
    uuid: draftUuid(draft.uuid),
  };
}

function assertUniqueDraftUuids(drafts: Array<{ uuid: string }> = []) {
  if (new Set(drafts.map((draft) => draft.uuid)).size !== drafts.length) {
    throw new ApiError("VALIDATION_ERROR", "Draft UUIDs must be unique within a proposal", 422);
  }
}

// ===== Type Definitions =====

export interface ProposalListParams {
  companyUuid: string;
  projectUuid: string;
  skip: number;
  take: number;
  status?: string;
}

// Document draft type (with UUID for tracking and modification)
export interface DocumentDraft {
  uuid: string;      // Draft UUID for tracking
  type: string;
  title: string;
  content: string;
}

// Acceptance criteria item (stored in taskDrafts JSON)
export interface AcceptanceCriteriaItem {
  description: string;
  required?: boolean;  // defaults to true
}

// Task draft type (with UUID for tracking and modification)
/**
 * What a task draft is for. Optional on purpose: existing proposals predate the
 * field, so validation treats a missing kind as "unknown" rather than an error.
 * Declared in `@/types/task-draft` so tool schemas can import it without pulling
 * in this service (tests mock the service module).
 */
export { TASK_DRAFT_KINDS };
export type { TaskDraftKind };

import { TASK_DRAFT_KINDS, type TaskDraftKind } from "@/types/task-draft";

export interface TaskDraft {
  uuid: string;      // Draft UUID for tracking
  title: string;
  description?: string;
  storyPoints?: number;
  priority?: string;
  isDeploy?: boolean;
  acceptanceCriteria?: string;  // legacy Markdown (read-only, kept for backward-compatible viewing of old data)
  acceptanceCriteriaItems?: AcceptanceCriteriaItem[];  // structured acceptance criteria items (primary format)
  dependsOnDraftUuids?: string[];  // list of dependent taskDraft UUIDs
  kind?: TaskDraftKind;  // optional role of the task; drives the implementation-coverage check
}

// Input types (uuid is optional, will be auto-generated)
export type DocumentDraftInput = Omit<DocumentDraft, "uuid"> & { uuid?: string };
export type TaskDraftInput = Omit<TaskDraft, "uuid"> & { uuid?: string };
/** What an update may change in a task draft. A null description or null story points clear the stored value. */
export type TaskDraftUpdates = Partial<Omit<TaskDraft, "uuid" | "description" | "storyPoints">> & { description?: string | null; storyPoints?: number | null };

export interface ProposalCreateParams {
  companyUuid: string;
  projectUuid: string;
  title: string;
  description?: string | null;
  inputType: string;
  inputUuids: string[];  // UUID array
  documentDrafts?: DocumentDraftInput[];  // Optional: used by frontend, not exposed via MCP
  taskDrafts?: TaskDraftInput[];          // Optional: used by frontend, not exposed via MCP
  repositories?: string[];                // Each as Owner/Name or a link
  createdByUuid: string;
  createdByType?: string;  // agent | user
}

// API response format
export interface ProposalResponse {
  uuid: string;
  title: string;
  description: string | null;
  inputType: string;
  inputUuids: string[];
  documentDrafts: DocumentDraft[] | null;
  taskDrafts: TaskDraft[] | null;
  /** The repositories this proposal changes. Approval copies them to the idea. */
  repositories: ProposalRepository[];
  /** The ordered sets of the task drafts. Empty when the proposal has no sets. */
  taskSetDrafts: TaskSetDraft[];
  status: string;
  project?: { uuid: string; name: string };
  createdBy: { type: string; uuid: string; name: string; avatarSeed?: string | null } | null;
  createdByType: string;
  review: {
    reviewedBy: { type: string; uuid: string; name: string; avatarSeed?: string | null };
    reviewNote: string | null;
    reviewedAt: string | null;
  } | null;
  // Set when a person decided the proposal needs no design.
  designWaiver: {
    waivedBy: { type: string; uuid: string; name: string; avatarSeed?: string | null } | null;
    waivedAt: string;
    reason: string;
  } | null;
  createdAt: string;
  updatedAt: string;
}

// ===== Section-scoped views (MCP chorus_get_proposal) =====
// The MCP tool slices a proposal into one of these views to avoid returning the
// full document/task draft bodies on every call. See docs: getProposalSection.

export type ProposalSection = "basic" | "documents" | "tasks" | "full";

// Lightweight document-draft index entry — no `content` body.
export interface DocumentDraftIndexEntry {
  uuid: string;
  type: string;
  title: string;
  contentLength: number; // content.length, so callers can gauge cost before drilling in
}

// Lightweight task-draft index entry — no full description / criteria text.
export interface TaskDraftIndexEntry {
  uuid: string;
  title: string;
  kind?: TaskDraftKind;
  priority?: string;
  storyPoints?: number;
  acceptanceCriteriaCount: number; // count of acceptanceCriteriaItems (0 if none)
  dependsOnDraftUuids?: string[]; // preserve the dependency DAG
}

// Proposal metadata shared by every section view (everything except the heavy draft arrays).
export type ProposalMeta = Omit<ProposalResponse, "documentDrafts" | "taskDrafts">;

export interface ProposalBasicResponse extends ProposalMeta {
  section: "basic";
  documentDraftCount: number;
  taskDraftCount: number;
  documentDraftIndex: DocumentDraftIndexEntry[];
  taskDraftIndex: TaskDraftIndexEntry[];
}

export interface ProposalDocumentsResponse extends ProposalMeta {
  section: "documents";
  documentDrafts: DocumentDraft[] | null;
}

export interface ProposalTasksResponse extends ProposalMeta {
  section: "tasks";
  taskDrafts: TaskDraft[] | null;
}

export interface ProposalFullResponse extends ProposalResponse {
  section: "full";
}

export type ProposalSectionResponse =
  | ProposalBasicResponse
  | ProposalDocumentsResponse
  | ProposalTasksResponse
  | ProposalFullResponse;

// ===== Internal Helper Functions =====

// Format a single Proposal into API response format
async function formatProposalResponse(
  proposal: {
    companyUuid: string;
    uuid: string;
    title: string;
    description: string | null;
    inputType: string;
    inputUuids: unknown;  // JSON field - array of UUID strings
    documentDrafts: unknown;
    taskDrafts: unknown;
    repositories: unknown;
    taskSetDrafts: unknown;
    status: string;
    createdByUuid: string;
    createdByType: string;
    reviewedByUuid: string | null;
    reviewNote: string | null;
    reviewedAt: Date | null;
    designWaivedByUuid: string | null;
    designWaivedAt: Date | null;
    designWaiverReason: string | null;
    createdAt: Date;
    updatedAt: Date;
    project?: { uuid: string; name: string };
  },
  identities?: ActorIdentityMap,
): Promise<ProposalResponse> {
  const creatorType = proposal.createdByType === "user" ? "user" : "agent";
  const [createdBy, review, waivedBy] = await Promise.all([
    formatCreatedBy(proposal.createdByUuid, creatorType, proposal.companyUuid, identities),
    formatReview(proposal.reviewedByUuid, proposal.reviewNote, proposal.reviewedAt, proposal.companyUuid, identities),
    proposal.designWaivedByUuid ? formatCreatedBy(proposal.designWaivedByUuid, "user", proposal.companyUuid, identities) : null,
  ]);

  const response: ProposalResponse = {
    uuid: proposal.uuid,
    title: proposal.title,
    description: proposal.description,
    inputType: proposal.inputType,
    inputUuids: proposal.inputUuids as string[],
    documentDrafts: proposal.documentDrafts as DocumentDraft[] | null,
    taskDrafts: proposal.taskDrafts as TaskDraft[] | null,
    repositories: storedRepositories(proposal.repositories),
    taskSetDrafts: storedTaskSets(proposal.taskSetDrafts),
    status: proposal.status,
    createdBy,
    createdByType: proposal.createdByType,
    review,
    designWaiver: proposal.designWaivedAt
      ? { waivedBy, waivedAt: proposal.designWaivedAt.toISOString(), reason: proposal.designWaiverReason ?? "" }
      : null,
    createdAt: proposal.createdAt.toISOString(),
    updatedAt: proposal.updatedAt.toISOString(),
  };

  if (proposal.project) {
    response.project = proposal.project;
  }

  return response;
}

async function formatProposalResponses(
  companyUuid: string,
  proposals: Array<Omit<Parameters<typeof formatProposalResponse>[0], "companyUuid">>,
): Promise<ProposalResponse[]> {
  const actors = proposals.flatMap(proposal => [
    { type: proposal.createdByType === "user" ? "user" : "agent", uuid: proposal.createdByUuid },
    ...(proposal.reviewedByUuid ? [
      { type: "user", uuid: proposal.reviewedByUuid },
      { type: "agent", uuid: proposal.reviewedByUuid },
    ] : []),
    ...(proposal.designWaivedByUuid ? [{ type: "user", uuid: proposal.designWaivedByUuid }] : []),
  ]);
  const identities = await batchResolveActorIdentities(companyUuid, actors);
  return Promise.all(proposals.map(proposal => formatProposalResponse({ ...proposal, companyUuid }, identities)));
}

// ===== Validation Functions =====

export interface ValidationIssue {
  id: string;       // e.g. "E1", "W2"
  level: "error" | "warning" | "info";
  message: string;  // Human-readable English message
  field?: string;   // Optional: which draft/field has the issue
  params?: Record<string, string>; // Context for localized UI messages
}

/** A submission refused by the checklist. The message lists every issue in English; `issues` lets a page translate them. */
export class ProposalValidationError extends Error {
  constructor(public readonly issues: ValidationIssue[]) {
    super(validationFailureMessage(issues));
    this.name = "ProposalValidationError";
  }
}

/**
 * Return dependency cycles among task drafts, each rendered as "A -> B -> A".
 * Deterministic DFS (draft order), reporting each cycle once.
 */
export function findDependencyCycles(taskDrafts: TaskDraft[]): string[] {
  const byUuid = new Map(taskDrafts.map((d) => [d.uuid, d]));
  const state = new Map<string, "visiting" | "done">();
  const cycles: string[] = [];
  const seen = new Set<string>();

  const visit = (uuid: string, stack: string[]): void => {
    if (state.get(uuid) === "done") return;
    if (state.get(uuid) === "visiting") {
      const from = stack.indexOf(uuid);
      const path = [...stack.slice(from), uuid];
      const key = JSON.stringify([...path].sort());
      if (!seen.has(key)) {
        seen.add(key);
        cycles.push(path.map((id) => byUuid.get(id)?.title ?? id).join(" -> "));
      }
      return;
    }
    state.set(uuid, "visiting");
    const deps = (byUuid.get(uuid)?.dependsOnDraftUuids ?? []).filter((dep) => dep !== uuid && byUuid.has(dep));
    for (const dep of deps) visit(dep, [...stack, uuid]);
    state.set(uuid, "done");
  };

  for (const draft of taskDrafts) visit(draft.uuid, []);
  return cycles;
}

export interface ValidationResult {
  valid: boolean;           // true if no errors
  issues: ValidationIssue[];
}

// Validate Proposal completeness before submission
export async function validateProposal(
  companyUuid: string,
  proposalUuid: string
): Promise<ValidationResult> {
  const proposal = await prisma.proposal.findFirst({
    where: { uuid: proposalUuid, companyUuid },
  });

  if (!proposal) {
    throw new Error("Proposal not found");
  }

  const issues: ValidationIssue[] = [];
  const documentDrafts = (proposal.documentDrafts as unknown as DocumentDraft[]) || [];
  const taskDrafts = (proposal.taskDrafts as unknown as TaskDraft[]) || [];
  const inputUuids = (proposal.inputUuids as string[]) || [];

  // --- Error Level ---

  // E1: Must have at least one document draft (any type)
  if (documentDrafts.length === 0) {
    issues.push({
      id: "E1",
      level: "error",
      message: "Proposal must contain at least one document draft",
    });
  }

  // E2: Every document draft must have content >= 100 characters
  for (const draft of documentDrafts) {
    if (!draft.content || draft.content.length < 100) {
      issues.push({
        id: "E2",
        level: "error",
        message: `Document draft "${draft.title}" must have content with at least 100 characters`,
        field: draft.title,
      });
    }
  }

  // E3: Must have at least one task draft
  if (taskDrafts.length === 0) {
    issues.push({
      id: "E3",
      level: "error",
      message: "Proposal must contain at least one task draft",
    });
  }

  // E4: inputUuids must be non-empty
  if (inputUuids.length === 0) {
    issues.push({
      id: "E4",
      level: "error",
      message: "Proposal must have at least one input (idea or other source)",
    });
  }

  // E5: All input Ideas must have elaborationStatus === "resolved"
  if (proposal.inputType === "idea" && inputUuids.length > 0) {
    const ideas = await prisma.idea.findMany({
      where: { uuid: { in: inputUuids }, companyUuid },
      select: { uuid: true, title: true, elaborationStatus: true },
    });
    for (const idea of ideas) {
      if (idea.elaborationStatus !== "resolved") {
        issues.push({
          id: "E5",
          level: "error",
          message: `Input idea "${idea.title}" has unresolved elaboration (status: ${idea.elaborationStatus})`,
          field: idea.title,
        });
      }
    }
  }

  issues.push(...await designGateIssues(proposal));

  // --- Warning Level ---

  // W1: Should have at least one tech_design document draft
  if (!documentDrafts.some((d) => d.type === "tech_design")) {
    issues.push({
      id: "W1",
      level: "warning",
      message: "Proposal should contain at least one tech design document draft",
    });
  }

  // W2: Every task draft should have a non-empty description
  for (const draft of taskDrafts) {
    if (!draft.description || draft.description.trim().length === 0) {
      issues.push({
        id: "W2",
        level: "warning",
        message: `Task draft "${draft.title}" is missing a description`,
        field: draft.title,
      });
    }
  }

  // E-AC: Every task draft must have a structured acceptance criterion with text
  for (const draft of taskDrafts) {
    if (!hasNonEmptyAcceptanceCriteria(criteriaWithText(draft))) {
      issues.push({
        id: "E-AC",
        level: "error",
        message: `Task draft "${draft.title}" is missing acceptance criteria (structured items required)`,
        field: draft.title,
      });
    }
  }

  // E-DEP: every declared dependency must resolve inside this proposal. A dangling
  // uuid silently materializes as a task with no blocker, which is how "no
  // implementation task" proposals reached review: the dependency that should have
  // pointed at the missing work pointed nowhere.
  const draftByUuid = new Map(taskDrafts.map((d) => [d.uuid, d]));
  for (const draft of taskDrafts) {
    for (const dep of draft.dependsOnDraftUuids ?? []) {
      if (dep === draft.uuid) {
        issues.push({
          id: "E-DEP-SELF",
          level: "error",
          message: `Task draft "${draft.title}" depends on itself`,
          field: draft.title,
        });
      } else if (!draftByUuid.has(dep)) {
        issues.push({
          id: "E-DEP-UNKNOWN",
          level: "error",
          message: `Task draft "${draft.title}" depends on unknown draft UUID "${dep}" (not in this proposal)`,
          field: draft.title,
        });
      }
    }
  }

  // E-DEP-CYCLE: a cycle can never be materialized into a runnable DAG.
  for (const cycle of findDependencyCycles(taskDrafts)) {
    issues.push({
      id: "E-DEP-CYCLE",
      level: "error",
      message: `Task drafts form a dependency cycle: ${cycle}`,
      params: { cycle },
    });
  }

  issues.push(...await taskSetIssues(prisma, proposal, taskDrafts));

  // W4: When >= 2 task drafts, at least one should have dependsOnDraftUuids
  if (taskDrafts.length >= 2) {
    const hasDeps = taskDrafts.some(
      (d) => d.dependsOnDraftUuids && d.dependsOnDraftUuids.length > 0
    );
    if (!hasDeps) {
      issues.push({
        id: "W4",
        level: "warning",
        message: "When there are multiple tasks, at least one should declare dependencies",
      });
    }
  }

  // W5: Proposal description should be non-empty
  if (!proposal.description || proposal.description.trim().length === 0) {
    issues.push({
      id: "W5",
      level: "warning",
      message: "Proposal description should not be empty",
    });
  }

  // Kind coverage. There is no other way to tell an implementation task from a
  // verification or docs task: without a declared kind the check cannot run, so it
  // reports that it could not run instead of guessing from titles.
  if (taskDrafts.length > 0) {
    const withKind = taskDrafts.filter((d) => d.kind !== undefined);
    if (withKind.length === 0) {
      issues.push({
        id: "I-KIND",
        level: "info",
        message:
          "No task draft declares a kind; implementation coverage cannot be checked. " +
          `Set kind to one of ${TASK_DRAFT_KINDS.join(", ")} on each task draft.`,
      });
    } else if (!withKind.some((d) => d.kind === "implementation")) {
      issues.push({
        id: "W-IMPL",
        level: "warning",
        message:
          "No task draft is marked kind \"implementation\"; every task declares verification, docs or other work. " +
          "Confirm the implementation work is covered by an existing task before submitting.",
      });
    }
  }

  // --- Info Level ---

  // I-REPOSITORIES: an approver should see which repositories the tasks change
  if (taskDrafts.length > 0 && storedRepositories(proposal.repositories).length === 0) {
    issues.push({
      id: "I-REPOSITORIES",
      level: "info",
      message:
        "No repositories are listed. List the ones this proposal changes with chorus_pm_set_proposal_repositories. " +
        "A proposal that changes no repository can leave the list empty.",
    });
  }

  // I1: Every task draft should have priority set
  for (const draft of taskDrafts) {
    if (!draft.priority) {
      issues.push({
        id: "I1",
        level: "info",
        message: `Task draft "${draft.title}" does not have a priority set`,
        field: draft.title,
      });
    }
  }

  // I2: Every task draft should have storyPoints set
  for (const draft of taskDrafts) {
    if (draft.storyPoints == null) {
      issues.push({
        id: "I2",
        level: "info",
        message: `Task draft "${draft.title}" does not have story points set`,
        field: draft.title,
      });
    }
  }

  const hasErrors = issues.some((i) => i.level === "error");
  return {
    valid: !hasErrors,
    issues,
  };
}

// Check if Ideas are already used by other Proposals.
// Only proposals in projects the CALLER can see are considered: a proposal in a
// hidden private project must never surface its uuid or title (private-project
// isolation), even when it references a visible idea.
export async function checkIdeasAvailability(
  auth: AuthContext,
  ideaUuids: string[]
): Promise<{ available: boolean; usedIdeas: { uuid: string; proposalUuid: string; proposalTitle: string }[] }> {
  const visibleProjectUuids = await accessibleProjectUuids(auth);
  // Find visible proposals that use any of the given ideas
  const proposals = await prisma.proposal.findMany({
    where: {
      companyUuid: auth.companyUuid,
      inputType: "idea",
      projectUuid: { in: visibleProjectUuids },
    },
    select: {
      uuid: true,
      title: true,
      inputUuids: true,
    },
  });

  const usedIdeas: { uuid: string; proposalUuid: string; proposalTitle: string }[] = [];

  for (const proposal of proposals) {
    const proposalInputUuids = proposal.inputUuids as string[];
    for (const ideaUuid of ideaUuids) {
      if (proposalInputUuids.includes(ideaUuid)) {
        usedIdeas.push({
          uuid: ideaUuid,
          proposalUuid: proposal.uuid,
          proposalTitle: proposal.title,
        });
      }
    }
  }

  return {
    available: usedIdeas.length === 0,
    usedIdeas,
  };
}

// Check if the current user is the assignee of the Ideas
export async function checkIdeasAssignee(
  companyUuid: string,
  ideaUuids: string[],
  actorUuid: string,
  actorType: string
): Promise<{ valid: boolean; unassignedIdeas: string[] }> {
  const ideas = await prisma.idea.findMany({
    where: {
      uuid: { in: ideaUuids },
      companyUuid,
    },
    select: {
      uuid: true,
      assigneeType: true,
      assigneeUuid: true,
    },
  });

  const unassignedIdeas: string[] = [];

  for (const idea of ideas) {
    // Check if current actor is the assignee. An `agent_instance` assignment
    // belongs to its owning agent (its assigneeUuid is an instance uuid, not the
    // agent uuid), so resolve it before comparing — otherwise an instance-pinned
    // idea would never match its own agent author.
    let isAssignee = idea.assigneeType === actorType && idea.assigneeUuid === actorUuid;
    if (!isAssignee && actorType === "agent" && idea.assigneeType === "agent_instance") {
      const ownerAgentUuid = await resolveAssigneeAgentUuid(
        companyUuid,
        idea.assigneeType,
        idea.assigneeUuid
      );
      isAssignee = ownerAgentUuid === actorUuid;
    }

    // A Team product delegate authors the proposal while the orchestrator stays assignee.
    if (!isAssignee && actorType === "agent") {
      isAssignee = await isIdeaTeamProductDelegate(companyUuid, idea.uuid, actorUuid);
    }
    if (!isAssignee) {
      unassignedIdeas.push(idea.uuid);
    }
  }

  return {
    valid: unassignedIdeas.length === 0,
    unassignedIdeas,
  };
}

// ===== Service Methods =====

// Get proposals that reference a specific idea UUID
export async function getProposalsByIdeaUuid(
  companyUuid: string,
  projectUuid: string,
  ideaUuid: string,
): Promise<ProposalResponse[]> {
  const rawProposals = await prisma.proposal.findMany({
    where: { projectUuid, companyUuid },
    orderBy: { createdAt: "desc" },
    select: {
      uuid: true,
      title: true,
      description: true,
      inputType: true,
      inputUuids: true,
      documentDrafts: true,
      taskDrafts: true,
      repositories: true,
      taskSetDrafts: true,
      status: true,
      createdByUuid: true,
      createdByType: true,
      reviewedByUuid: true,
      reviewNote: true,
      reviewedAt: true,
      designWaivedByUuid: true,
      designWaivedAt: true,
      designWaiverReason: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  // Filter by ideaUuid in the JSON inputUuids array (Prisma JSON filtering is DB-dependent)
  const matching = rawProposals.filter(
    (p) => Array.isArray(p.inputUuids) && (p.inputUuids as string[]).includes(ideaUuid),
  );

  return formatProposalResponses(companyUuid, matching);
}

// List proposals query
export async function listProposals({
  companyUuid,
  projectUuid,
  skip,
  take,
  status,
}: ProposalListParams): Promise<{ proposals: ProposalResponse[]; total: number }> {
  const where = {
    projectUuid,
    companyUuid,
    ...(status && { status }),
  };

  const [rawProposals, total] = await Promise.all([
    prisma.proposal.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
      select: {
        uuid: true,
        title: true,
        description: true,
        inputType: true,
        inputUuids: true,
        documentDrafts: true,
        taskDrafts: true,
        repositories: true,
        taskSetDrafts: true,
        status: true,
        createdByUuid: true,
        createdByType: true,
        reviewedByUuid: true,
        reviewNote: true,
        reviewedAt: true,
        designWaivedByUuid: true,
        designWaivedAt: true,
        designWaiverReason: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    prisma.proposal.count({ where }),
  ]);

  const proposals = await formatProposalResponses(companyUuid, rawProposals);
  return { proposals, total };
}

// Get Proposal details
export async function getProposal(
  companyUuid: string,
  uuid: string
): Promise<ProposalResponse | null> {
  const proposal = await prisma.proposal.findFirst({
    where: { uuid, companyUuid },
    include: {
      project: { select: { uuid: true, name: true } },
    },
  });

  if (!proposal) return null;
  return formatProposalResponse(proposal);
}

// ===== Section-scoped projection (MCP chorus_get_proposal) =====

// Project a full document draft into its lightweight index entry.
export function toDocumentDraftIndex(draft: DocumentDraft): DocumentDraftIndexEntry {
  return {
    uuid: draft.uuid,
    type: draft.type,
    title: draft.title,
    contentLength: (draft.content ?? "").length,
  };
}

// Project a full task draft into its lightweight index entry.
export function toTaskDraftIndex(draft: TaskDraft): TaskDraftIndexEntry {
  const entry: TaskDraftIndexEntry = {
    uuid: draft.uuid,
    title: draft.title,
    acceptanceCriteriaCount: draft.acceptanceCriteriaItems?.length ?? 0,
  };
  if (draft.priority !== undefined) entry.priority = draft.priority;
  if (draft.kind !== undefined) entry.kind = draft.kind;
  if (draft.storyPoints !== undefined) entry.storyPoints = draft.storyPoints;
  if (draft.dependsOnDraftUuids !== undefined) entry.dependsOnDraftUuids = draft.dependsOnDraftUuids;
  return entry;
}

// Get a single section ("view") of a Proposal. Used only by the MCP tool to avoid
// returning the full document/task draft bodies on every call. Reuses getProposal()
// (single DB read) and derives the requested slice purely in memory — getProposal()
// and the REST contract are left untouched.
export async function getProposalSection(
  companyUuid: string,
  uuid: string,
  section: ProposalSection
): Promise<ProposalSectionResponse | null> {
  const proposal = await getProposal(companyUuid, uuid);
  if (!proposal) return null;

  // Split metadata from the heavy draft arrays.
  const { documentDrafts, taskDrafts, ...meta } = proposal;

  switch (section) {
    case "documents":
      return { ...meta, section: "documents", documentDrafts };
    case "tasks":
      return { ...meta, section: "tasks", taskDrafts };
    case "full":
      return { ...proposal, section: "full" };
    case "basic":
    default:
      return {
        ...meta,
        section: "basic",
        documentDraftCount: documentDrafts?.length ?? 0,
        taskDraftCount: taskDrafts?.length ?? 0,
        documentDraftIndex: (documentDrafts ?? []).map(toDocumentDraftIndex),
        taskDraftIndex: (taskDrafts ?? []).map(toTaskDraftIndex),
      };
  }
}

// Get raw Proposal data by UUID (internal use)
export async function getProposalByUuid(companyUuid: string, uuid: string) {
  return prisma.proposal.findFirst({
    where: { uuid, companyUuid },
  });
}

// Clear, per-surface error thrown when a container idea is used to create a proposal.
export const CONTAINER_PROPOSAL_BLOCKED_MESSAGE =
  "Container ideas cannot create proposals — derive a child idea instead.";

// Create Proposal (container)
export async function createProposal(
  params: ProposalCreateParams
): Promise<ProposalResponse> {
  // Container guard (single authoritative choke point): a container idea may
  // elaborate but MUST NOT create a proposal. When the input is ideas, reject if
  // ANY input idea is flagged isContainer. This blocks ONLY new creation — it never
  // mutates or cascades over existing proposals/tasks (containers stay freely
  // reversible). No Proposal row is written when the guard trips.
  if (params.inputType === "idea" && params.inputUuids.length > 0) {
    const inputIdeas = await prisma.idea.findMany({
      where: { uuid: { in: params.inputUuids }, companyUuid: params.companyUuid },
      select: { uuid: true, isContainer: true },
    });
    if (inputIdeas.some((idea) => idea.isContainer === true)) {
      throw new ApiError("BAD_REQUEST", CONTAINER_PROPOSAL_BLOCKED_MESSAGE, 400);
    }
  }

  // Ensure all drafts have UUIDs (frontend may still pass drafts at creation time)
  assertDraftList("documentDrafts", params.documentDrafts, isRecord, "objects");
  assertDraftList("taskDrafts", params.taskDrafts, isRecord, "objects");
  const documentDraftsWithUuids = params.documentDrafts?.map(ensureDocumentDraftUuid);
  const taskDraftsWithUuids = params.taskDrafts?.map(ensureTaskDraftUuid);
  assertUniqueDraftUuids(documentDraftsWithUuids);
  assertUniqueDraftUuids(taskDraftsWithUuids);
  const repositories = params.repositories && withRepositories([], params.repositories);

  const proposal = await prisma.proposal.create({
    data: {
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      title: params.title,
      description: params.description,
      inputType: params.inputType,
      inputUuids: params.inputUuids as unknown as Prisma.InputJsonValue,
      ...(documentDraftsWithUuids && { documentDrafts: documentDraftsWithUuids as unknown as Prisma.InputJsonValue }),
      ...(taskDraftsWithUuids && { taskDrafts: taskDraftsWithUuids as unknown as Prisma.InputJsonValue }),
      ...(repositories && { repositories: repositories as unknown as Prisma.InputJsonValue }),
      status: "draft",
      createdByUuid: params.createdByUuid,
      createdByType: params.createdByType || "agent",
    },
    select: {
      uuid: true,
      title: true,
      description: true,
      inputType: true,
      inputUuids: true,
      documentDrafts: true,
      taskDrafts: true,
      repositories: true,
      taskSetDrafts: true,
      status: true,
      createdByUuid: true,
      createdByType: true,
      reviewedByUuid: true,
      reviewNote: true,
      reviewedAt: true,
      designWaivedByUuid: true,
      designWaivedAt: true,
      designWaiverReason: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  eventBus.emitChange({ companyUuid: params.companyUuid, projectUuid: params.projectUuid, entityType: "proposal", entityUuid: proposal.uuid, action: "created" });

  return formatProposalResponse({ ...proposal, companyUuid: params.companyUuid });
}

// Update Proposal content (add/modify document drafts and tasks)
export async function updateProposalContent(
  proposalUuid: string,
  companyUuid: string,
  updates: {
    title?: string;
    description?: string | null;
    documentDrafts?: DocumentDraft[] | null;
    taskDrafts?: TaskDraft[] | null;
  }
): Promise<ProposalResponse> {
  // Build update data with proper JSON null handling
  const updateData: Prisma.ProposalUpdateInput = {};

  if (updates.title) {
    updateData.title = updates.title;
  }
  if (updates.description !== undefined) {
    updateData.description = updates.description;
  }
  if (updates.documentDrafts !== undefined) {
    updateData.documentDrafts = updates.documentDrafts === null
      ? Prisma.JsonNull
      : (updates.documentDrafts as unknown as Prisma.InputJsonValue);
  }
  if (updates.taskDrafts !== undefined) {
    updateData.taskDrafts = updates.taskDrafts === null
      ? Prisma.JsonNull
      : (updates.taskDrafts as unknown as Prisma.InputJsonValue);
  }

  const proposal = await prisma.proposal.update({
    where: { uuid: proposalUuid, companyUuid },
    data: updateData,
    include: {
      project: { select: { uuid: true, name: true } },
    },
  });

  return formatProposalResponse(proposal);
}

// Approve Proposal
export interface ApprovalResult extends ProposalResponse {
  reviewWarning?: ReviewWarning;
  project: { uuid: string; name: string };
  materializedTasks?: Array<{ draftUuid: string; taskUuid: string; title: string; isDeploy: boolean }>;
  materializedDocuments?: Array<{ draftUuid: string; documentUuid: string; title: string }>;
  /** How many linked designs had each result of the check before the approval, without `same`. */
  designCheck?: Partial<Record<DesignCheckResult, number>>;
}

export interface RevokeResult {
  proposalUuid: string;
  projectUuid: string;
  closedTasks: { uuid: string; title: string }[];
  deletedDocuments: { uuid: string; title: string }[];
}

function pendingProposalConflict(error: unknown): never {
  if (!isPrismaNotFound(error)) throw error;
  throw new ApiError("CONFLICT", "Proposal is no longer pending review. Refresh and try again.", 409);
}

// Locks the project, then the proposal, as moving and deleting do. If the proposal moved meanwhile, it starts over with the new project.
async function withProposalLock<T>(
  { uuid, companyUuid, projectUuid }: { uuid: string; companyUuid: string; projectUuid: string },
  change: (tx: ExtendedTransactionClient, projectUuid: string) => Promise<T>,
): Promise<T> {
  for (;;) {
    const lockedProject = projectUuid;
    const done = await prisma.$transaction(async (tx) => {
      await lockResearchProject(tx, companyUuid, lockedProject);
      const [row] = await tx.$queryRaw<{ projectUuid: string }[]>`SELECT "projectUuid" FROM "Proposal" WHERE "uuid" = ${uuid} FOR UPDATE`;
      if (row && row.projectUuid !== lockedProject) {
        projectUuid = row.projectUuid;
        return null;
      }
      return { value: await change(tx, lockedProject) };
    }, { timeout: 15000 });
    if (done) return done.value;
  }
}

export async function approveProposal(
  proposalUuid: string,
  companyUuid: string,
  reviewedByUuid: string,
  reviewNote?: string | null,
  reviewerType?: string,
  reviewerAuth?: AuthContext,
  shownDesigns?: ShownDesigns,
): Promise<ApprovalResult> {
  const proposal = await prisma.proposal.findFirst({
    where: { uuid: proposalUuid, companyUuid },
  });

  if (!proposal) {
    throw new Error("Proposal not found");
  }

  // The check for missing designs comes first, as the transaction repeats it: the check below can draw a picture
  // that this one asks for, and its refusal would cover this one.
  if (proposal.status === "pending") await assertDesignGate(proposal, prisma);

  // Before the transaction: the check can wait for the design tool, and the pictures it approves are large.
  const designs = await prepareDesignApproval(
    proposal, { actorType: reviewerType === "agent" ? "agent" : "user", actorUuid: reviewedByUuid }, reviewerAuth, shownDesigns,
  ).catch(async (error: unknown) => {
    // Rejected and submitted again during the check: the refusal would show the designs of a submission that is gone.
    if (error instanceof DesignChangedError) {
      const { submittedAt, reviewedAt } = proposal;
      await prisma.proposal.findFirstOrThrow({ where: { uuid: proposalUuid, companyUuid, status: "pending", submittedAt, reviewedAt }, select: { uuid: true } })
        .catch(pendingProposalConflict);
    }
    throw error;
  });

  const {
    updatedProposal, materializedTasks, materializedDocuments, changedIdeaUuid, reviewWarning, approvalActivity,
  } = await withProposalLock(proposal, async (tx, projectUuid) => {
    // A move may have committed after the caller checked access in the source project.
    if (reviewerAuth) await requireProjectAccess(reviewerAuth, projectUuid, "editor", tx);
    const agentApproval = reviewerAuth?.type === "agent";
    const reviewWarning = agentApproval
      ? await getReviewWarningInTx(
          tx, { companyUuid, targetType: "proposal", targetUuid: proposalUuid }, { projectUuid },
        )
      : undefined;

    // 1. Update Proposal status. Callers check for pending before this lock, so the row must still be pending.
    // It must also be the submission whose designs were checked: a reject and a new submission change these two.
    const updated = await tx.proposal.update({
      where: { uuid: proposalUuid, status: "pending", submittedAt: proposal.submittedAt, reviewedAt: proposal.reviewedAt },
      data: {
        status: "approved",
        reviewedByUuid,
        reviewNote: reviewNote || null,
        reviewedAt: new Date(),
      },
      include: {
        project: { select: { uuid: true, name: true } },
      },
    }).catch(pendingProposalConflict);

    // Uses the row just locked, so the proposal stays in the project that is checked until the commit.
    await assertDesignGate(updated, tx);
    await designs.pinInTx(tx);

    const documentDrafts = updated.documentDrafts as DocumentDraft[] | null;
    const taskDrafts = updated.taskDrafts as TaskDraft[] | null;
    assertUniqueDraftUuids(taskDrafts ?? []);

    const setOfDraft = await createTaskSets(tx, updated, taskDrafts ?? [], reviewerType ?? "user");

    // Before the tasks: every path locks the idea first.
    const changedIdeaUuid = await copyRepositoriesToIdea(tx, updated, { type: reviewerType ?? "user", uuid: reviewedByUuid });

    const matTasks: NonNullable<ApprovalResult["materializedTasks"]> = [];
    const matDocs: Array<{ draftUuid: string; documentUuid: string; title: string }> = [];

    // 2. Batch create documents (1 SQL)
    if (documentDrafts && documentDrafts.length > 0) {
      const createdDocs = await tx.document.createManyAndReturn({
        data: documentDrafts.map((draft) => ({
          companyUuid: updated.companyUuid,
          projectUuid: updated.projectUuid,
          type: draft.type || "prd",
          title: draft.title,
          content: draft.content || null,
          version: 1,
          proposalUuid: updated.uuid,
          createdByUuid: updated.createdByUuid,
        })),
        select: { uuid: true, title: true },
      });
      for (let i = 0; i < documentDrafts.length; i++) {
        matDocs.push({ draftUuid: documentDrafts[i].uuid, documentUuid: createdDocs[i].uuid, title: createdDocs[i].title });
      }
    }

    // 3. Batch create tasks (1 SQL)
    if (taskDrafts && taskDrafts.length > 0) {
      // Validate AC items before materializing — every draft with AC must have
      // at least one non-blank criterion. Only a missing or empty list counts as no AC.
      for (const draft of taskDrafts) {
        const items: unknown = draft.acceptanceCriteriaItems ?? [];
        if (!(Array.isArray(items) && items.length === 0) && !hasNonEmptyAcceptanceCriteria(criteriaWithText(draft))) {
          throw new Error(
            `Task draft "${draft.title}": acceptanceCriteriaItems has no non-empty description`
          );
        }
      }

      const createdTasks = await tx.task.createManyAndReturn({
        data: taskDrafts.map((draft) => ({
          companyUuid: updated.companyUuid,
          projectUuid: updated.projectUuid,
          title: draft.title,
          description: draft.description || null,
          status: "open",
          priority: draft.priority || "medium",
          // A stored draft is unchecked JSON: 0 is an estimate, any other empty value is none.
          storyPoints: draft.storyPoints === 0 ? 0 : draft.storyPoints || null,
          isDeploy: draft.isDeploy === true,
          acceptanceCriteria: draft.acceptanceCriteria || null,
          proposalUuid: updated.uuid,
          ...(setOfDraft.size && { taskSetUuid: setOfDraft.get(draft.uuid) }),
          createdByUuid: updated.createdByUuid,
        })),
        select: { uuid: true, title: true, isDeploy: true },
      });

      // Build draftUuid -> taskUuid mapping
      const draftToTaskUuidMap = new Map<string, string>();
      for (let i = 0; i < taskDrafts.length; i++) {
        const draftUuid = taskDrafts[i].uuid;
        const { uuid: taskUuid, title, isDeploy } = createdTasks[i];
        draftToTaskUuidMap.set(draftUuid, taskUuid);
        matTasks.push({ draftUuid, taskUuid, title, isDeploy });
      }

      // 4. Batch create dependencies (1 SQL)
      const allDeps: Array<{ taskUuid: string; dependsOnUuid: string }> = [];
      for (const draft of taskDrafts) {
        if (draft.dependsOnDraftUuids && draft.dependsOnDraftUuids.length > 0) {
          const taskUuid = draftToTaskUuidMap.get(draft.uuid);
          if (!taskUuid) continue;
          // Proposals stored earlier can still repeat a dependency.
          for (const depDraftUuid of new Set(draft.dependsOnDraftUuids)) {
            const depTaskUuid = draftToTaskUuidMap.get(depDraftUuid);
            if (!depTaskUuid) continue;
            allDeps.push({ taskUuid, dependsOnUuid: depTaskUuid });
          }
        }
      }
      if (allDeps.length > 0) {
        await tx.taskDependency.createMany({ data: allDeps });
      }

      // 5. Batch create ALL acceptance criteria (1 SQL)
      const allAC: Array<{ taskUuid: string; description: string; required: boolean; sortOrder: number }> = [];
      for (const draft of taskDrafts) {
        const taskUuid = draftToTaskUuidMap.get(draft.uuid);
        if (!taskUuid) continue;
        const normalized = normalizeAcceptanceCriteria(storedDraftCriteria(draft.acceptanceCriteriaItems));
        normalized.forEach((item, i) => {
          allAC.push({ taskUuid, description: item.description, required: item.required, sortOrder: i });
        });
      }
      if (allAC.length > 0) {
        await tx.acceptanceCriterion.createMany({ data: allAC });
      }
    }

    const approvalActivity = agentApproval ? await createActivityInTx(tx, {
      companyUuid, projectUuid, targetType: "proposal", targetUuid: proposalUuid,
      actorType: "agent", actorUuid: reviewedByUuid, action: "approved",
      value: reviewNote || reviewWarning || designs.counts ? {
        ...(reviewNote && { reviewNote }),
        ...(reviewWarning && { reviewWarning: reviewWarning.code }),
        ...(designs.counts && { designCheck: designs.counts }),
      } : undefined,
    }) : undefined;
    return { updatedProposal: updated, materializedTasks: matTasks, materializedDocuments: matDocs, changedIdeaUuid, reviewWarning, approvalActivity };
  }).catch(async (error: unknown) => {
    throw await designs.fail(error);
  });

  eventBus.emitChange({ companyUuid: updatedProposal.companyUuid, projectUuid: updatedProposal.projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  if (changedIdeaUuid) eventBus.emitChange({ companyUuid, projectUuid: updatedProposal.projectUuid, entityType: "idea", entityUuid: changedIdeaUuid, action: "updated" });
  approvalActivity?.publish();
  if (materializedTasks.length) refreshReviewsOfProposal(updatedProposal);
  await designs.recordMissingPictures(updatedProposal.projectUuid);

  // Note: We do NOT auto-complete input Ideas here.
  // The Idea's derived status is computed from its linked Tasks' progress:
  //   proposal_created + approved proposal → in_review (tasks not started)
  //   proposal_created + tasks to_verify   → verifying
  //   All tasks done                       → idea auto-completed by task completion flow
  // See computeDerivedStatus() in idea.service.ts.

  const response: ApprovalResult = {
    ...await formatProposalResponse(updatedProposal),
    project: updatedProposal.project,
  };
  if (reviewWarning) response.reviewWarning = reviewWarning;
  if (materializedTasks.length > 0) response.materializedTasks = materializedTasks;
  if (materializedDocuments.length > 0) response.materializedDocuments = materializedDocuments;
  if (designs.counts) response.designCheck = designs.counts;
  return response;
}

/** Its tasks were added or closed, which changes whether the shared branch of its idea has open work. */
function refreshReviewsOfProposal(proposal: Parameters<typeof directIdeaUuidOfProposal>[0], change?: ReviewChange): void {
  const ideaUuid = directIdeaUuidOfProposal(proposal);
  if (ideaUuid) startReviewRefresh(ideaUuid, change);
}

export async function getMaterializedEntities(companyUuid: string, proposalUuid: string) {
  const [tasks, documents] = await Promise.all([
    prisma.task.findMany({
      where: { companyUuid, proposalUuid, status: { not: "closed" } },
      select: { uuid: true, title: true, status: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.document.findMany({
      where: { companyUuid, proposalUuid },
      select: { uuid: true, title: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  return { tasks, documents };
}

// Revoke Proposal (approved -> draft, undo materialization)
// Cascade-closes tasks, deletes documents, cleans up related records
export async function revokeProposal(
  proposalUuid: string,
  companyUuid: string,
  revokedByUuid: string,
  reviewNote?: string,
  actor?: AuthContext,
): Promise<RevokeResult> {
  // 1. Validate proposal exists, belongs to company, status === 'approved'
  const proposal = await prisma.proposal.findFirst({
    where: { uuid: proposalUuid, companyUuid },
  });

  if (!proposal) {
    throw new Error("Proposal not found");
  }

  if (proposal.status !== "approved") {
    throw new Error("Only approved proposals can be revoked");
  }

  const { projectUuid, closedTasks, deletedDocuments, activity, changedIdeaUuid, refreshWaitingTasks } = await withProposalLock(proposal, async (tx) => {
    // Like move and approval, lock the proposal before touching its tasks or documents.
    const updated = await tx.proposal.update({
      where: { uuid: proposalUuid, companyUuid, status: "approved" },
      data: {
        status: "draft",
        reviewedByUuid: revokedByUuid,
        reviewedAt: new Date(),
        reviewNote: reviewNote || null,
      },
    }).catch((error: unknown) => {
      if (!isPrismaNotFound(error)) throw error;
      throw new ApiError("CONFLICT", "Proposal is no longer approved. Refresh and try again.", 409);
    });

    if (actor) await requireProjectAccess(actor, updated.projectUuid, "editor", tx);

    // Idea before tasks, as recording a branch locks them.
    const ideaUuid = await lockIdeaOfProposal(tx, updated);
    const repositoriesChanged = Boolean(ideaUuid && await removeCopiedRepositories(tx, updated, ideaUuid));

    // Read the cleanup set after locking the proposal. Lock tasks before reading
    // their status so tasks concurrently reopened are closed and reported too.
    const lockedTasks = await tx.$queryRaw<{ uuid: string; title: string; status: string }[]>`SELECT "uuid", "title", "status"
      FROM "Task" WHERE "companyUuid" = ${companyUuid} AND "proposalUuid" = ${proposalUuid}
      ORDER BY "uuid" FOR UPDATE`;
    const closedTasks = lockedTasks.filter((task) => task.status !== "closed").map(({ uuid, title }) => ({ uuid, title }));
    const taskUuids = closedTasks.map((task) => task.uuid);
    const refreshWaitingTasks = await prepareWaitingTaskRefresh(tx, companyUuid, taskUuids);
    // The idea's page and the Pending list show the request for a new set that this withdraws.
    const requestWithdrawn = await deleteTaskSets(tx, companyUuid, proposalUuid);
    const changedIdeaUuid = repositoriesChanged || requestWithdrawn ? ideaUuid : null;

    const scope = { companyUuid, proposalUuid };
    const deletedDocuments = await tx.document.findMany({ where: scope, select: { uuid: true, title: true } });
    const docUuids = deletedDocuments.map((document) => document.uuid);

    if (taskUuids.length > 0) {
      await tx.sessionTaskCheckin.deleteMany({
        where: { taskUuid: { in: taskUuids } },
      });

      // Remove external dependencies (other tasks depending on revoked tasks)
      // Internal deps (both sides in taskUuids) are kept for history
      await tx.taskDependency.deleteMany({
        where: {
          dependsOnUuid: { in: taskUuids },
          taskUuid: { notIn: taskUuids },
        },
      });

      const lockedTaskScope = { ...scope, uuid: { in: taskUuids } };
      await tx.task.updateMany({
        where: { ...lockedTaskScope, status: { in: FINISHED_TASK_STATUSES } },
        data: { status: "closed" },
      });
      await tx.task.updateMany({
        where: { ...lockedTaskScope, status: { notIn: FINISHED_TASK_STATUSES } },
        data: { status: "closed", completedAt: new Date(), ...CLEAR_TASK_BLOCK },
      });
    }

    if (docUuids.length > 0) {
      await tx.comment.deleteMany({
        where: { targetType: "document", targetUuid: { in: docUuids } },
      });

      await tx.document.deleteMany({
        where: { ...scope, uuid: { in: docUuids } },
      });
      // Links go after their documents so the delete waits out an in-flight link insert.
      // One that is also on a proposal stays there with its pictures.
      const onDocuments = { companyUuid, documentUuid: { in: docUuids } };
      await tx.designLink.updateMany({ where: { ...onDocuments, proposalUuid: { not: null } }, data: { documentUuid: null } });
      await tx.designLink.deleteMany({ where: onDocuments });
    }

    await unpinForProposalInTx(tx, companyUuid, proposalUuid);

    // Record the activity before releasing the proposal so a later move carries it too.
    const activity = actor && await createActivityInTx(tx, {
      companyUuid,
      projectUuid: updated.projectUuid,
      targetType: "proposal",
      targetUuid: proposalUuid,
      actorType: actor.type,
      actorUuid: revokedByUuid,
      action: "revoked",
      value: { reviewNote, closedTaskCount: closedTasks.length, deletedDocumentCount: deletedDocuments.length },
    });

    return { projectUuid: updated.projectUuid, closedTasks, deletedDocuments, activity, changedIdeaUuid, refreshWaitingTasks };
  });

  eventBus.emitChange({ companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  if (changedIdeaUuid) eventBus.emitChange({ companyUuid, projectUuid, entityType: "idea", entityUuid: changedIdeaUuid, action: "updated" });
  emitTasksUpdated(companyUuid, projectUuid, closedTasks.map((task) => task.uuid));
  refreshWaitingTasks();
  activity?.publish();
  // Its sets are deleted by now, so its tasks count on the idea's own branch.
  if (closedTasks.length) refreshReviewsOfProposal(proposal, actor && { type: actor.type, actorUuid: actor.actorUuid, tasks: closedTasks.map(({ uuid }) => ({ uuid, taskSetUuid: null })) });

  return { proposalUuid, projectUuid, closedTasks, deletedDocuments };
}

// Reject Proposal (reject -> draft, can be re-edited)
export async function rejectProposal(
  proposalUuid: string,
  reviewedByUuid: string,
  reviewNote: string,
  actor?: AuthContext,
) {
  return endPendingProposal(proposalUuid, reviewedByUuid, reviewNote, "draft", actor, "rejected_to_draft");
}

// Closes the proposal's unfinished design tasks. All other tasks are left alone. Call the result after the commit.
async function closeDesignTasksInTx(
  tx: ExtendedTransactionClient, { companyUuid, projectUuid }: { companyUuid: string; projectUuid: string }, proposalUuid: string,
): Promise<() => void> {
  // Finished tasks too: one that is being reopened right now must be seen with its new status.
  await tx.$queryRaw`SELECT "uuid" FROM "Task"
    WHERE "companyUuid" = ${companyUuid} AND "proposalUuid" = ${proposalUuid} AND "isDesign"
    ORDER BY "uuid" FOR UPDATE`;
  const closed = await tx.task.updateManyAndReturn({
    where: { companyUuid, proposalUuid, isDesign: true, status: { notIn: FINISHED_TASK_STATUSES } },
    data: { status: "closed", completedAt: new Date(), ...CLEAR_TASK_BLOCK },
    select: { uuid: true },
  });
  const taskUuids = closed.map((task) => task.uuid);
  const refreshWaitingTasks = await prepareWaitingTaskRefresh(tx, companyUuid, taskUuids);
  return () => {
    emitTasksUpdated(companyUuid, projectUuid, taskUuids);
    refreshWaitingTasks();
  };
}

function emitTasksUpdated(companyUuid: string, projectUuid: string, taskUuids: string[]) {
  for (const entityUuid of taskUuids) {
    eventBus.emitChange({ companyUuid, projectUuid, entityType: "task", entityUuid, action: "updated" });
  }
}

// Close Proposal (terminal state)
export async function closeProposal(
  proposalUuid: string,
  closedByUuid: string,
  reviewNote: string,
  actor?: AuthContext,
  recordActivity = false,
) {
  return endPendingProposal(proposalUuid, closedByUuid, reviewNote, "closed", actor, recordActivity ? "closed" : undefined);
}

async function endPendingProposal(
  proposalUuid: string,
  reviewedByUuid: string,
  reviewNote: string,
  status: "closed" | "draft",
  actor?: AuthContext,
  activityAction?: "closed" | "rejected_to_draft",
) {
  const { proposal, publishClosedTasks, activity } = await prisma.$transaction(async (tx) => {
    const proposal = await tx.proposal.update({
      where: { uuid: proposalUuid, status: "pending", ...(actor && { companyUuid: actor.companyUuid }) },
      data: { status, reviewedByUuid, reviewNote, reviewedAt: new Date() },
      include: { project: { select: { uuid: true, name: true } } },
    }).catch(pendingProposalConflict);

    if (actor) await requireProjectAccess(actor, proposal.projectUuid, "editor", tx);
    const publishClosedTasks = status === "closed" ? await closeDesignTasksInTx(tx, proposal, proposalUuid) : undefined;
    const activity = actor && activityAction && await createActivityInTx(tx, {
      companyUuid: proposal.companyUuid,
      projectUuid: proposal.projectUuid,
      targetType: "proposal",
      targetUuid: proposalUuid,
      actorType: actor.type,
      actorUuid: reviewedByUuid,
      action: activityAction,
      value: reviewNote ? { reviewNote } : undefined,
    });

    return { proposal, publishClosedTasks, activity };
  });

  eventBus.emitChange({ companyUuid: proposal.companyUuid, projectUuid: proposal.projectUuid, entityType: "proposal", entityUuid: proposal.uuid, action: "updated" });
  publishClosedTasks?.();
  if (activity) activity.publish();

  return { ...await formatProposalResponse(proposal), project: proposal.project };
}

// Delete Proposal (only draft or closed)
export async function deleteProposal(
  proposalUuid: string,
  companyUuid: string
): Promise<void> {
  const proposal = await prisma.proposal.findFirst({
    where: { uuid: proposalUuid, companyUuid },
  });

  if (!proposal) {
    throw new Error("Proposal not found");
  }

  const publishClosedTasks = await prisma.$transaction(async (tx) => {
    // Parent first: a concurrent link or design task holds the proposal row lock, and must be visible once we proceed.
    await tx.proposal.delete({ where: { uuid: proposalUuid } });
    await tx.designLink.deleteMany({ where: { companyUuid, proposalUuid } });
    const publishClosed = await closeDesignTasksInTx(tx, proposal, proposalUuid);
    await tx.task.updateMany({ where: { companyUuid, proposalUuid, isDesign: true }, data: { proposalUuid: null } });
    return publishClosed;
  });

  eventBus.emitChange({ companyUuid: proposal.companyUuid, projectUuid: proposal.projectUuid, entityType: "proposal", entityUuid: proposal.uuid, action: "deleted" });
  publishClosedTasks();
}

// ===== Draft Management Functions =====

// Submit Proposal for review (draft -> pending)
export async function submitProposal(
  proposalUuid: string,
  companyUuid: string,
  actorContext?: IdeaTeamActor
): Promise<ProposalResponse> {
  const proposal = await prisma.proposal.findFirst({
    where: { uuid: proposalUuid, companyUuid },
  });

  if (!proposal) {
    throw new Error("Proposal not found");
  }

  if (proposal.status !== "draft") {
    throw new Error("Only draft proposals can be submitted for review");
  }
  await assertNoOpenRound("proposal", proposalUuid, companyUuid);

  // Run full validation (includes elaboration gate E5 and all other checks)
  const validation = await validateProposal(companyUuid, proposalUuid);
  if (!validation.valid) {
    throw new ProposalValidationError(validation.issues);
  }

  // Re-checked in the same transaction as the status-guarded write, so a round opened during validation still refuses.
  const { updated, submission } = await prisma.$transaction(async (tx) => {
    await assertNoOpenRound("proposal", proposalUuid, companyUuid, tx);
    // After the row is locked, so no link is added until the commit: linking takes the same lock.
    await tx.$queryRaw`SELECT "uuid" FROM "Proposal" WHERE "uuid" = ${proposalUuid} FOR UPDATE`;
    const links = await tx.$queryRaw<{ uuid: string; title: string | null; kind: string; providerId: string }[]>`SELECT "uuid", "title", "kind", "providerId" FROM "DesignLink"
      WHERE "companyUuid" = ${companyUuid} AND "proposalUuid" = ${proposalUuid} ORDER BY "createdAt", "uuid"`;
    const updated = await tx.proposal.update({
      where: { uuid: proposalUuid, status: "draft" },
      // What a check before the approval compares with: the designs linked now, and their pictures of this moment.
      data: { status: "pending", submittedAt: new Date(), submittedDesigns: submittedDesignsFor(links) },
      include: { project: { select: { uuid: true, name: true } } },
    }).catch((error: unknown) => {
      if (isPrismaNotFound(error)) throw new Error("Only draft proposals can be submitted for review");
      throw error;
    });
    const submission = actorContext ? await createActivityInTx(tx, {
      companyUuid, projectUuid: updated.projectUuid, targetType: "proposal", targetUuid: updated.uuid,
      actorType: actorContext.actorType, actorUuid: actorContext.actorUuid, action: "submitted",
      // Use the same clock as verdicts after the proposal row is locked.
      createdAt: new Date(),
    }) : undefined;
    return { updated, submission };
  });

  eventBus.emitChange({ companyUuid: updated.companyUuid, projectUuid: updated.projectUuid, entityType: "proposal", entityUuid: updated.uuid, action: "updated" });
  pinForProposalInBackground(updated.uuid, actorContext);

  // Publish after commit so dashboard notifications and Team handoff can read
  // the submitted proposal and its activity together.
  submission?.publish();

  return formatProposalResponse(updated);
}

/**
 * Run a read-modify-write of a draft proposal's JSON draft lists under a row
 * lock. `documentDrafts` / `taskDrafts` are whole JSON columns: two concurrent
 * updates that read the same snapshot and each write back "their" array lose
 * the other's change with the last write winning (#555). `SELECT ... FOR
 * UPDATE` serializes them on the proposal row for the length of the
 * transaction, so the second caller reads the first caller's result.
 */
async function withLockedDraftProposal<T>(
  proposalUuid: string,
  companyUuid: string,
  mutate: (
    tx: ExtendedTransactionClient,
    proposal: Prisma.ProposalGetPayload<Record<string, never>>
  ) => Promise<T>
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "uuid" FROM "Proposal" WHERE "uuid" = ${proposalUuid} FOR UPDATE`;
    const proposal = await tx.proposal.findFirst({
      where: { uuid: proposalUuid, companyUuid, status: "draft" },
    });
    if (!proposal) {
      throw new ApiError("CONFLICT", "Proposal not found or not in draft status", 409);
    }
    return mutate(tx, proposal);
  });
}

// Reads and writes the list under the lock, so two people who add one at once both keep theirs.
async function changeRepositories(
  proposalUuid: string,
  companyUuid: string,
  change: (current: ProposalRepository[]) => ProposalRepository[],
): Promise<ProposalResponse> {
  const updated = await withLockedDraftProposal(proposalUuid, companyUuid, (tx, proposal) => tx.proposal.update({
    where: { uuid: proposalUuid },
    data: { repositories: change(storedRepositories(proposal.repositories)) as unknown as Prisma.InputJsonValue },
    include: { project: { select: { uuid: true, name: true } } },
  }));
  eventBus.emitChange({ companyUuid, projectUuid: updated.projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  return formatProposalResponse(updated);
}

/** Replaces the list of repositories. Each is Owner/Name or a link. */
export const setProposalRepositories = (proposalUuid: string, companyUuid: string, repositories: string[]) =>
  changeRepositories(proposalUuid, companyUuid, () => withRepositories([], repositories));

export const addProposalRepository = (proposalUuid: string, companyUuid: string, repository: string) =>
  changeRepositories(proposalUuid, companyUuid, (current) => withRepositories(current, [repository]));

export const removeProposalRepository = (proposalUuid: string, companyUuid: string, url: string) =>
  changeRepositories(proposalUuid, companyUuid, (current) => withoutRepository(current, url));

/** Replaces the sets of a draft's tasks; an empty list removes them. What is wrong with the grouping is reported by `validateProposal`. */
export async function setProposalTaskSets(proposalUuid: string, companyUuid: string, projectUuid: string, sets: TaskSetInput[]): Promise<ProposalResponse> {
  const taskSetDrafts = newTaskSets(sets);
  const updated = await withLockedDraftProposal(proposalUuid, companyUuid, (tx, proposal) => {
    if (proposal.projectUuid !== projectUuid) {
      throw new ApiError("CONFLICT", "The proposal changed projects. Refresh and try again.", 409);
    }
    return tx.proposal.update({
      where: { uuid: proposalUuid },
      data: { taskSetDrafts: taskSetDrafts as unknown as Prisma.InputJsonValue },
      include: { project: { select: { uuid: true, name: true } } },
    });
  });
  eventBus.emitChange({ companyUuid, projectUuid: updated.projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  return formatProposalResponse(updated);
}

// Add document draft to Proposal
export async function addDocumentDraft(
  proposalUuid: string,
  companyUuid: string,
  draft: DocumentDraftInput
): Promise<ProposalResponse> {
  const { updated, projectUuid } = await withLockedDraftProposal(
    proposalUuid,
    companyUuid,
    async (tx, proposal) => {
      const existingDrafts = (proposal.documentDrafts as unknown as DocumentDraft[]) || [];
      const newDraft = ensureDocumentDraftUuid(draft);
      const updatedDrafts = [...existingDrafts, newDraft];
      assertUniqueDraftUuids(updatedDrafts);
      const updated = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          documentDrafts: updatedDrafts as unknown as Prisma.InputJsonValue,
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      return { updated, projectUuid: proposal.projectUuid };
    }
  );

  eventBus.emitChange({ companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  return formatProposalResponse(updated);
}

// Add task draft to Proposal
export async function addTaskDraft(
  proposalUuid: string,
  companyUuid: string,
  draft: TaskDraftInput
): Promise<ProposalResponse> {
  const { updated, projectUuid } = await withLockedDraftProposal(
    proposalUuid,
    companyUuid,
    async (tx, proposal) => {
      // Acceptance criteria are mandatory on creation: a task draft must carry at
      // least one criterion with a non-blank description.
      const newDraft = ensureTaskDraftUuid(draft);
      newDraft.acceptanceCriteriaItems = normalizeAcceptanceCriteria(criteriaWithText(newDraft));
      if (newDraft.acceptanceCriteriaItems.length === 0) {
        throw new ApiError("BAD_REQUEST", ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE, 400);
      }

      const existingDrafts = (proposal.taskDrafts as unknown as TaskDraft[]) || [];
      const updatedDrafts = [...existingDrafts, newDraft];
      assertUniqueDraftUuids(updatedDrafts);
      const updated = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          taskDrafts: updatedDrafts as unknown as Prisma.InputJsonValue,
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      return { updated, projectUuid: proposal.projectUuid };
    }
  );

  eventBus.emitChange({ companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  return formatProposalResponse(updated);
}

// Update document draft
export async function updateDocumentDraft(
  proposalUuid: string,
  companyUuid: string,
  draftUuid: string,
  updates: Partial<Omit<DocumentDraft, "uuid">>
): Promise<ProposalResponse> {
  const { updated, projectUuid } = await withLockedDraftProposal(
    proposalUuid,
    companyUuid,
    async (tx, proposal) => {
      const existingDrafts = (proposal.documentDrafts as unknown as DocumentDraft[]) || [];
      const draftIndex = existingDrafts.findIndex(d => d.uuid === draftUuid);

      if (draftIndex === -1) {
        throw new ApiError("NOT_FOUND", "Document draft not found", 404);
      }

      existingDrafts[draftIndex] = { ...existingDrafts[draftIndex], ...pickDocumentDraftFields(updates) };
      const updated = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          documentDrafts: existingDrafts as unknown as Prisma.InputJsonValue,
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      return { updated, projectUuid: proposal.projectUuid };
    }
  );

  eventBus.emitChange({ companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  return formatProposalResponse(updated);
}

// Update task draft
export async function updateTaskDraft(
  proposalUuid: string,
  companyUuid: string,
  draftUuid: string,
  updates: TaskDraftUpdates
): Promise<ProposalResponse> {
  const { updated, projectUuid } = await withLockedDraftProposal(
    proposalUuid,
    companyUuid,
    async (tx, proposal) => {
      const existingDrafts = (proposal.taskDrafts as unknown as TaskDraft[]) || [];
      const draftIndex = existingDrafts.findIndex(d => d.uuid === draftUuid);

      if (draftIndex === -1) {
        throw new ApiError("NOT_FOUND", "Task draft not found", 404);
      }

      // Partial-update semantics for acceptance criteria: if the caller supplied the
      // field (including an explicit empty array), it must be non-empty — the field
      // cannot be used to clear AC. If the caller omitted it, existing AC are kept.
      const appliedUpdates = pickTaskDraftFields(updates);
      if ("acceptanceCriteriaItems" in updates) {
        appliedUpdates.acceptanceCriteriaItems = normalizeAcceptanceCriteria(criteriaWithText(updates));
        if (appliedUpdates.acceptanceCriteriaItems.length === 0) {
          throw new ApiError("BAD_REQUEST", ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE, 400);
        }
      }

      // A null description or null story points leave the draft without that field, as an undefined value does.
      // A server action cannot deliver undefined.
      const { description, storyPoints, ...otherUpdates } = appliedUpdates;
      const draft: TaskDraft = { ...existingDrafts[draftIndex], ...otherUpdates };
      if ("description" in appliedUpdates) draft.description = description ?? undefined;
      if ("storyPoints" in appliedUpdates) draft.storyPoints = storyPoints ?? undefined;
      existingDrafts[draftIndex] = draft;
      const updated = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          taskDrafts: existingDrafts as unknown as Prisma.InputJsonValue,
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      return { updated, projectUuid: proposal.projectUuid };
    }
  );

  eventBus.emitChange({ companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  return formatProposalResponse(updated);
}

// Remove document draft
export async function removeDocumentDraft(
  proposalUuid: string,
  companyUuid: string,
  draftUuid: string
): Promise<ProposalResponse> {
  const { updated, projectUuid } = await withLockedDraftProposal(
    proposalUuid,
    companyUuid,
    async (tx, proposal) => {
      const existingDrafts = (proposal.documentDrafts as unknown as DocumentDraft[]) || [];
      const updatedDrafts = existingDrafts.filter(d => d.uuid !== draftUuid);
      const updated = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          documentDrafts: updatedDrafts.length > 0
            ? (updatedDrafts as unknown as Prisma.InputJsonValue)
            : Prisma.JsonNull,
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      return { updated, projectUuid: proposal.projectUuid };
    }
  );

  eventBus.emitChange({ companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  return formatProposalResponse(updated);
}

// Remove task draft
export async function removeTaskDraft(
  proposalUuid: string,
  companyUuid: string,
  draftUuid: string
): Promise<ProposalResponse> {
  const { updated, projectUuid } = await withLockedDraftProposal(
    proposalUuid,
    companyUuid,
    async (tx, proposal) => {
      const existingDrafts = (proposal.taskDrafts as unknown as TaskDraft[]) || [];
      const updatedDrafts = existingDrafts
        .filter(d => d.uuid !== draftUuid)
        .map(d => ({
          ...d,
          dependsOnDraftUuids: d.dependsOnDraftUuids?.filter(uuid => uuid !== draftUuid),
        }));
      const taskSets = storedTaskSets(proposal.taskSetDrafts);
      const updated = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          taskDrafts: updatedDrafts.length > 0
            ? (updatedDrafts as unknown as Prisma.InputJsonValue)
            : Prisma.JsonNull,
          ...(taskSets.length && { taskSetDrafts: withoutTaskDraft(taskSets, draftUuid) as unknown as Prisma.InputJsonValue }),
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      return { updated, projectUuid: proposal.projectUuid };
    }
  );

  eventBus.emitChange({ companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  return formatProposalResponse(updated);
}

// Get lightweight proposal list with task counts (for filter dropdown)
export async function getProjectProposals(
  companyUuid: string,
  projectUuid: string,
): Promise<Array<{ uuid: string; title: string; sequenceNumber: number; taskCount: number }>> {
  const proposals = await prisma.proposal.findMany({
    where: { companyUuid, projectUuid, status: "approved" },
    select: {
      uuid: true,
      title: true,
      createdAt: true,
    },
    orderBy: { createdAt: "asc" },
  });

  // Count tasks per proposal
  const taskCounts = await prisma.task.groupBy({
    by: ["proposalUuid"],
    where: {
      companyUuid,
      projectUuid,
      proposalUuid: { in: proposals.map(p => p.uuid) },
    },
    _count: true,
  });

  const countMap = new Map(taskCounts.map(tc => [tc.proposalUuid, tc._count]));

  return proposals.map((p, index) => ({
    uuid: p.uuid,
    title: p.title,
    sequenceNumber: index + 1,
    taskCount: countMap.get(p.uuid) ?? 0,
  }));
}
