// src/services/idea.service.ts
// Idea Service Layer (ARCHITECTURE.md §3.1 Service Layer)
// UUID-Based Architecture: All operations use UUIDs

import { confirmDescriptionVisible } from "./description-mention-revision";
import { prisma } from "@/lib/prisma";
import { formatAssigneeComplete, formatCreatedBy, buildAssigneeMatch, batchResolveActorIdentities, type ActorIdentityMap, type AssigneeCondition, type AssigneeInstanceInfo } from "@/lib/uuid-resolver";
import type { AuthContext } from "@/types/auth";
import { eventBus } from "@/lib/event-bus";
import { AlreadyClaimedError, NotClaimedError, isPrismaNotFound } from "@/lib/errors";
import { ApiError } from "@/lib/api-handler";
import { assertLoaded } from "@/services/edit-conflict-error";
import * as activityService from "@/services/activity.service";
import * as documentService from "@/services/document.service";
import * as proposalService from "@/services/proposal.service";
import {
  assertAssigneeProjectAccess,
  resolveLiveAssignee,
  AssigneeAccessError,
  ASSIGNEE_ACCESS_DENIED_MESSAGE,
  type AssigneeLookupClient,
  normalizeAssignmentProvenance,
  processNewMentions,
  resolveAssigneeFields,
} from "@/services/task.service";
import { assigneeForViewer, assigneeWithInstance, loadAssigneeInstances, type AssigneeInstances } from "@/services/assignee-access.service";
import { canActorAccessProject, type ProjectAccessClient } from "@/services/project-access.service";
import logger from "@/lib/logger";
import { ideasAwaitingMerge } from "@/services/pull-request-review.service";
import {
  emptyIdeaTaskContext,
  ideaTaskStatuses,
  loadIdeaTaskContexts,
  type IdeaTaskContext,
} from "@/services/idea-task-context.service";
import {
  assertFeatureBranchEditable,
  featureBranchChoiceData,
  fixIdeasWithStartedWork,
  getIdeaFeatureBranch,
  inputUuidsOf,
  type IdeaFeatureBranch,
} from "@/services/idea-feature-branch.service";
import { assertBranchKeptForSets, assertSetsStayWithIdea } from "@/services/task-set-branch-choice";
import {
  assertFeatureBranchNameEditable, featureBranchNameData, featureBranchNameFields, featureBranchNameOf, type FeatureBranchName,
} from "@/services/idea-branches/feature-branch-name";
import { lockProjects } from "@/services/project-group-mutation.service";
import { lockLiveAgent } from "@/services/task-owner-change";

// ===== Derived Status =====

export type DerivedIdeaStatus = 'todo' | 'in_progress' | 'human_conduct_required' | 'done';

// ===== Type Definitions =====

export interface IdeaListParams {
  companyUuid: string;
  projectUuid: string;
  skip: number;
  take: number;
  status?: string;
  assignedToMe?: boolean;  // Filter for ideas assigned to current user
  actorUuid?: string;      // Current user/agent UUID for assignedToMe filter
  actorType?: string;      // "user" | "agent" for assignedToMe filter
  ownerUuid?: string;      // Agent's owner UUID — matches owner-as-assignee ideas
  viewer: AuthContext;
}

export interface IdeaCreateParams {
  companyUuid: string;
  projectUuid: string;
  title: string;
  content?: string | null;
  attachments?: unknown;
  createdByUuid: string;
  // Optional lineage parent (single-parent forest). Must be a same-project Idea.
  parentUuid?: string | null;
  // Container idea flag (default false). A container may elaborate + derive
  // children but MUST NOT create a proposal. Orthogonal to parentUuid.
  isContainer?: boolean;
  includesUi?: boolean | null;
  useFeatureBranch?: boolean | null;
  createdByType?: string; // "user" | "agent"; recorded as who set includesUi and useFeatureBranch
}

// Lightweight lineage references emitted on single-idea reads.
export interface IdeaLineageParent {
  uuid: string;
  title: string;
  status: string;
}
export interface IdeaLineageChild {
  uuid: string;
  title: string;
  status: string;
  derivedStatus: DerivedIdeaStatus;
}

export interface IdeaClaimParams {
  ideaUuid: string;
  companyUuid: string;
  assigneeType: string;
  assigneeUuid: string;
  assignedByType?: "user" | "agent" | null;
  assignedByUuid?: string | null;
  // Optional durable AgentInstance pin (add-agent-instance-addressing). When
  // provided, the idea is pinned to that (agent, host, cwd) instance: the row is
  // persisted as assigneeType="agent_instance", assigneeUuid=<instance uuid>
  // (overriding the `assigneeType`/`assigneeUuid` the caller passed). The
  // instance must belong to `companyUuid`, otherwise the call is rejected. When
  // omitted/null, the assignment behaves exactly as before this change
  // (assigneeType="agent" → un-pinned, online-first at wake time).
  instanceUuid?: string | null;
  cwdSource?: string | null;
  cwdHost?: string | null;
  runtimeCwd?: string | null;
  // Allow a SAME-owning-agent cwd re-pin on an ALREADY-elaborated idea
  // (pin-cwd-before-wake). An elaborated idea normally rejects every assignment
  // (its elaboration lifecycle is done), but pinning the (host, cwd) of the
  // idea's EXISTING assignee agent is a wake-target refinement, NOT a
  // reassignment: the post-elaboration wakes — Start Development / Yolo /
  // proposal approve-reject — must run in the pinned cwd, and the spec requires
  // the pin to persist before those wakes fire. Only honored together with
  // `instanceUuid`, and ONLY when the instance's owning agent equals the idea's
  // current assignee owning agent; any other assignment on an elaborated idea
  // stays blocked. The assignee AGENT is unchanged — only its cwd is fixed.
  // Defaults false → all existing callers behave exactly as before.
  allowElaboratedInstanceRepin?: boolean;
  /** Who gets the returned idea. Without it, a pinned assignee is returned as a plain agent. */
  viewer?: AuthContext;
}

// API response format
export interface IdeaResponse {
  uuid: string;
  title: string;
  content: string | null;
  attachments: unknown;
  status: string;
  assignee: {
    type: string;
    uuid: string;
    name: string;
    avatarSeed?: string | null;
    assignedAt: string | null;
    assignedBy: { type: string; uuid: string; name: string; avatarSeed?: string | null } | null;
    // Present only when type === "agent_instance": the pinned (host, cwd) place +
    // owning agent uuid, so the UI can render the instance and gate ownership.
    instance?: AssigneeInstanceInfo;
  } | null;
  project?: { uuid: string; name: string };
  elaborationStatus?: string;
  elaborationDepth?: string;
  createdBy: { type: string; uuid: string; name: string; avatarSeed?: string | null } | null;
  createdAt: string;
  updatedAt: string;
  // Number of completion-report Documents (type="report") under this idea's
  // approved proposals. Always present on list rows; 0 when none exist.
  reportCount?: number;
  // Full content of completion-report Documents under this idea's approved
  // proposals, sorted by createdAt descending. Only emitted by getIdea
  // (single-entity reads), not by listIdeas — list rows carry the count only.
  reports?: import("./document.service").DocumentResponse[];
  // Container idea flag (default false). A container groups derived children and
  // may elaborate, but MUST NOT create a proposal. Orthogonal to lineage. Always
  // present on read payloads so clients can render container affordances.
  isContainer: boolean;
  // Whether the idea includes UI work; null = not set. An agent cannot change a person's choice.
  includesUi: boolean | null;
  includesUiSetByType: string | null;
  // Emitted by getIdea only.
  featureBranch?: IdeaFeatureBranch | null;
  featureBranchName?: FeatureBranchName | null;
  // Lineage (single-parent forest, weak read-only relation). parentUuid is the
  // stored edge; parent/children/descendantUuids are emitted by getIdea only.
  parentUuid?: string | null;
  parent?: IdeaLineageParent | null;
  children?: IdeaLineageChild[];
  // Direct-children rollup count (drives the "+N derived" chip). Emitted on
  // list rows (listIdeas). Direct children only, not the recursive subtree.
  childCount?: number;
  // Transitive descendant UUID set of THIS idea — used by the set-parent picker
  // to disable cycle-forming candidates. Distinct from the direct-child rollup.
  descendantUuids?: string[];
}

// Cascade-move counts — emitted by moveIdea / moveIdeaPreview so REST/MCP/UI
// callers can render a "moved N proposals, M documents, ..." preview/summary.
// Numbers come straight from each Prisma updateMany().count (or .count() for
// the preview path). See openspec change idea-cross-project-cascade-move §D4.
export interface MoveIdeaCounts {
  // Idea rows moved = the moved root + its full lineage descendant subtree.
  // Always >= 1. Added with the lineage cascade (see add-idea-lineage follow-up).
  ideas: number;
  proposals: number;
  documents: number;
  tasks: number;
  activities: number;
}

export interface MoveIdeaResponse extends IdeaResponse {
  moved: MoveIdeaCounts;
}

export interface MoveIdeaPreviewResult {
  moved: MoveIdeaCounts;
  blockedAssignees: BlockedAssignee[];
}

// A live assignee in the move cascade that lacks Editor on the target project,
// with every moved entity it holds (fix-idea-move-dangling-assignee D2).
export interface BlockedAssigneeEntity {
  type: "idea" | "task";
  uuid: string;
  title: string;
}

export interface BlockedAssignee {
  assigneeType: string; // as stored: "user" | "agent" | "agent_instance"
  assigneeUuid: string;
  name: string | null;
  entities: BlockedAssigneeEntity[];
}

// One moved entity, tagged for the blocked-assignee report.
export interface MoveAssigneeRow {
  entityType: "idea" | "task";
  uuid: string;
  title: string;
  assigneeType?: string | null;
  assigneeUuid?: string | null;
}

// Idea status transition rules — simplified 3-state model
// open → elaborating → elaborated
// Post-elaboration status is derived from Proposal + Task states (see computeDerivedStatus)
export const IDEA_STATUS_TRANSITIONS: Record<string, string[]> = {
  open: ["elaborating"],
  elaborating: ["elaborated"],
  elaborated: [],
};

// Map legacy statuses to current ones (for backward compatibility with historical data)
export function normalizeIdeaStatus(status: string): string {
  switch (status) {
    case "assigned":
    case "in_progress":
      return "elaborating";
    case "proposal_created":
    case "completed":
    case "closed":
    case "pending_review":
      return "elaborated";
    default:
      return status;
  }
}

// Validate whether a status transition is valid
export function isValidIdeaStatusTransition(from: string, to: string): boolean {
  const normalizedFrom = normalizeIdeaStatus(from);
  const allowed = IDEA_STATUS_TRANSITIONS[normalizedFrom] || [];
  return allowed.includes(to);
}

// ===== Internal Helper Functions =====

// Format a single Idea into API response format
async function formatIdeaResponse(
  idea: {
    companyUuid: string;
    uuid: string;
    title: string;
    content: string | null;
    attachments: unknown;
    status: string;
    elaborationStatus?: string | null;
    elaborationDepth?: string | null;
    assigneeType: string | null;
    assigneeUuid: string | null;
    assignedAt: Date | null;
    assignedByType: string | null;
    assignedByUuid: string | null;
    isContainer: boolean;
    includesUi: boolean | null;
    includesUiSetByType: string | null;
    createdByUuid: string;
    createdAt: Date;
    updatedAt: Date;
    project?: { uuid: string; name: string };
  },
  viewer: AuthContext | null,
  identities?: ActorIdentityMap,
  listInstances?: AssigneeInstances,
): Promise<IdeaResponse> {
  const [assignee, instances, createdBy] = await Promise.all([
    formatAssigneeComplete(
      idea.assigneeType,
      idea.assigneeUuid,
      idea.assignedAt,
      idea.assignedByUuid,
      idea.assignedByType,
      idea.companyUuid,
      identities,
    ),
    listInstances ?? loadAssigneeInstances(idea.companyUuid, viewer, [idea]),
    formatCreatedBy(idea.createdByUuid, undefined, idea.companyUuid, identities),
  ]);

  return {
    uuid: idea.uuid,
    title: idea.title,
    content: idea.content,
    attachments: idea.attachments,
    status: normalizeIdeaStatus(idea.status),
    isContainer: idea.isContainer,
    includesUi: idea.includesUi,
    includesUiSetByType: idea.includesUiSetByType,
    assignee: assigneeWithInstance(assignee, instances),
    ...(idea.project && { project: idea.project }),
    ...(idea.elaborationStatus != null && { elaborationStatus: idea.elaborationStatus }),
    ...(idea.elaborationDepth != null && { elaborationDepth: idea.elaborationDepth }),
    createdBy,
    createdAt: idea.createdAt.toISOString(),
    updatedAt: idea.updatedAt.toISOString(),
  };
}

// ===== Service Methods =====

// List ideas query
export async function listIdeas({
  companyUuid,
  projectUuid,
  skip,
  take,
  status,
  assignedToMe,
  actorUuid,
  actorType,
  ownerUuid,
  viewer,
}: IdeaListParams): Promise<{ ideas: IdeaResponse[]; total: number }> {
  const where: {
    projectUuid: string;
    companyUuid: string;
    status?: string;
    OR?: AssigneeCondition[];
  } = {
    projectUuid,
    companyUuid,
    ...(status && { status }),
  };

  // Add assignedToMe filter if requested. Route through buildAssigneeMatch so an
  // `agent_instance` assignment (whose assigneeUuid is an instance uuid, not the
  // agent uuid) is matched too — a flat {assigneeType,assigneeUuid} equality on
  // the actor uuid would silently drop instance-pinned ideas.
  if (assignedToMe && actorUuid && actorType) {
    where.OR = await buildAssigneeMatch({
      type: actorType === "agent" ? "agent" : "user",
      companyUuid,
      actorUuid,
      ownerUuid,
    } as AuthContext);
  }

  const [rawIdeas, total] = await Promise.all([
    prisma.idea.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
      select: {
        uuid: true,
        title: true,
        content: true,
        attachments: true,
        status: true,
        elaborationStatus: true,
        elaborationDepth: true,
        companyUuid: true,
        assigneeType: true,
        assigneeUuid: true,
        assignedAt: true,
        assignedByType: true,
        assignedByUuid: true,
        parentUuid: true,
        isContainer: true,
        includesUi: true,
        includesUiSetByType: true,
        createdByUuid: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    prisma.idea.count({ where }),
  ]);

  const actors = rawIdeas.flatMap(idea => {
    const identities = [
      { type: "user", uuid: idea.createdByUuid },
      { type: "agent", uuid: idea.createdByUuid },
    ];
    if (idea.assigneeType && idea.assigneeUuid) {
      identities.push({ type: idea.assigneeType, uuid: idea.assigneeUuid });
      if (idea.assignedByUuid) {
        const types = idea.assignedByType == null ? ["user", "agent"] : [idea.assignedByType];
        identities.push(...types.map(type => ({ type, uuid: idea.assignedByUuid! })));
      }
    }
    return identities;
  });
  const [identities, instances] = await Promise.all([
    batchResolveActorIdentities(companyUuid, actors),
    loadAssigneeInstances(companyUuid, viewer, rawIdeas),
  ]);
  const ideas = await Promise.all(rawIdeas.map(idea => formatIdeaResponse(idea, viewer, identities, instances)));
  // Carry the stored lineage edge onto every row so the client can build the
  // forest. (formatIdeaResponse omits it; set it from the raw row by index.)
  rawIdeas.forEach((raw, i) => {
    ideas[i].parentUuid = raw.parentUuid ?? null;
  });

  // Attach reportCount to every row. Two extra queries per page (independent
  // of page size) with early returns when there's nothing to count.
  if (ideas.length > 0) {
    const counts = await getReportCountsForIdeas(
      companyUuid,
      projectUuid,
      ideas.map((i) => i.uuid),
    );
    for (const idea of ideas) {
      idea.reportCount = counts.get(idea.uuid) ?? 0;
    }

    // Direct-child rollup for the "+N derived" chip — one groupBy across the
    // whole project (no N+1). childCount counts DIRECT children only.
    const childCountRows = (await prisma.idea.groupBy({
      by: ["parentUuid"],
      where: { companyUuid, projectUuid, parentUuid: { not: null } },
      _count: { _all: true },
    })) ?? [];
    const childCountByParent = new Map<string, number>();
    for (const row of childCountRows) {
      if (row.parentUuid) childCountByParent.set(row.parentUuid, row._count._all);
    }
    for (const idea of ideas) {
      idea.childCount = childCountByParent.get(idea.uuid) ?? 0;
    }
  }

  return { ideas, total };
}

// Proposals carrying a completion report — i.e. those an Idea's reports
// can live under. Approved is the live state; closed is post-cleanup. We
// treat them symmetrically because reports are durable artifacts: closing
// the proposal is housekeeping, not retraction. See proposal.service.ts
// closeProposal — the report Document remains.
const REPORT_BEARING_PROPOSAL_STATUSES = ["approved", "closed"] as const;

// Batch-resolve completion-report Document counts grouped by Idea, used by
// listIdeas. Fully short-circuited at every step so we don't pay the cost
// when there are no idea-rooted report-bearing proposals or no reports
// anywhere in the project. Returns a Map for caller-side fold-back.
async function getReportCountsForIdeas(
  companyUuid: string,
  projectUuid: string,
  ideaUuids: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (ideaUuids.length === 0) return out;

  // Step 1: idea-rooted report-bearing proposals in this project. JSON
  // Proposal.inputUuids forces a project-scoped scan; status filter +
  // inputType + same companyUuid keep the row count tight.
  const proposals = await prisma.proposal.findMany({
    where: {
      projectUuid,
      companyUuid,
      status: { in: [...REPORT_BEARING_PROPOSAL_STATUSES] },
      inputType: "idea",
    },
    select: { uuid: true, inputUuids: true },
  });
  if (proposals.length === 0) return out;

  // Step 2: keep only proposals that point at one of THIS PAGE's ideas.
  // Build proposalUuid -> set of pageIdeaUuid associations along the way.
  // Defensive: tolerate non-array inputUuids (legacy / drift) — a thrown
  // TypeError here would 500 the entire idea list.
  const ideaSet = new Set(ideaUuids);
  const proposalUuidToIdeaUuids = new Map<string, string[]>();
  for (const p of proposals) {
    if (!Array.isArray(p.inputUuids)) continue;
    const matched = (p.inputUuids as string[]).filter((u) => ideaSet.has(u));
    if (matched.length > 0) proposalUuidToIdeaUuids.set(p.uuid, matched);
  }
  if (proposalUuidToIdeaUuids.size === 0) return out;

  // Step 3: count reports grouped by proposalUuid, then fold to ideaUuid.
  const grouped = await prisma.document.groupBy({
    by: ["proposalUuid"],
    where: {
      companyUuid,
      type: "report",
      proposalUuid: { in: Array.from(proposalUuidToIdeaUuids.keys()) },
    },
    _count: { _all: true },
  });

  for (const g of grouped) {
    if (!g.proposalUuid) continue;
    const ideas = proposalUuidToIdeaUuids.get(g.proposalUuid);
    if (!ideas) continue;
    for (const ideaUuid of ideas) {
      out.set(ideaUuid, (out.get(ideaUuid) ?? 0) + g._count._all);
    }
  }

  return out;
}

// Get Idea details, including full content of any completion-report
// Documents (type="report") attached to this idea's approved proposals.
// Reports are sorted by createdAt descending. Each step short-circuits when
// there's nothing to do, so the worst case for an idea with no proposals or
// no reports is one extra cheap proposal lookup.
export async function getIdea(
  companyUuid: string,
  uuid: string,
  viewer: AuthContext,
): Promise<IdeaResponse | null> {
  const idea = await prisma.idea.findFirst({
    where: { uuid, companyUuid },
    include: {
      project: { select: { uuid: true, name: true } },
      parent: { select: { uuid: true, title: true, status: true } },
      children: {
        select: { uuid: true, title: true, status: true, elaborationStatus: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!idea) return null;
  const response = await formatIdeaResponse(idea, viewer);
  response.featureBranch = await getIdeaFeatureBranch(companyUuid, uuid);
  response.featureBranchName = featureBranchNameOf(idea, response.featureBranch);

  // Lineage: stored edge + resolved parent + direct children (with derived
  // status) + this idea's transitive descendant set (for the set-parent picker).
  response.parentUuid = idea.parentUuid ?? null;
  response.parent = idea.parent
    ? { uuid: idea.parent.uuid, title: idea.parent.title, status: normalizeIdeaStatus(idea.parent.status) }
    : null;
  const childRows = idea.children ?? [];
  if (childRows.length > 0) {
    // Reuse the batched project-wide derived-status computation (no N+1) and
    // pick out the derived status for each direct child.
    const projectIdeas = await getIdeasWithDerivedStatus(companyUuid, idea.projectUuid);
    const derivedByUuid = new Map(projectIdeas.map((i) => [i.uuid, i.derivedStatus]));
    response.children = childRows.map((child) => ({
      uuid: child.uuid,
      title: child.title,
      status: normalizeIdeaStatus(child.status),
      derivedStatus: derivedByUuid.get(child.uuid) ?? ("todo" as DerivedIdeaStatus),
    }));
  } else {
    response.children = [];
  }
  response.descendantUuids = await getDescendantUuids(uuid, companyUuid);

  // Step 1: idea-rooted report-bearing proposals (approved or closed —
  // see REPORT_BEARING_PROPOSAL_STATUSES rationale).
  const proposals = await proposalService.getProposalsByIdeaUuid(
    companyUuid,
    idea.projectUuid,
    uuid,
  );
  const reportBearing = proposals.filter((p) =>
    (REPORT_BEARING_PROPOSAL_STATUSES as readonly string[]).includes(p.status),
  );
  if (reportBearing.length === 0) {
    response.reports = [];
    return response;
  }

  // Step 2: pull report Documents across those proposals; helper already
  // includes content + sorts by createdAt desc.
  const reports = await documentService.listDocumentsByProposalUuids(
    companyUuid,
    reportBearing.map((p) => p.uuid),
    "report",
  );
  response.reports = reports;
  return response;
}

// Get raw Idea data by UUID (internal use, for permission checks etc.)
export async function getIdeaByUuid(companyUuid: string, uuid: string) {
  return prisma.idea.findFirst({
    where: { uuid, companyUuid },
  });
}

// Anything that is not a person is recorded as an agent, so it can never lock the mark. Clearing it unlocks it.
function uiMarkData(includesUi: boolean | null, actorType: string | undefined) {
  return { includesUi, includesUiSetByType: includesUi === null ? null : actorType === "user" ? "user" : "agent" };
}

const uiMarkLocked = () => new ApiError(
  "CONFLICT", "A person set whether this idea includes UI. Ask a person to change it", 409,
);

/** Throws 409 when an agent would change a UI mark that a person set. */
export function assertUiMarkEditable(
  idea: { includesUi: boolean | null; includesUiSetByType: string | null },
  includesUi: boolean | null | undefined,
  actorType: string | undefined,
): void {
  if (includesUi === undefined || actorType === "user") return;
  if (idea.includesUiSetByType === "user" && idea.includesUi !== includesUi) throw uiMarkLocked();
}

// Create Idea
export async function createIdea(params: IdeaCreateParams): Promise<IdeaResponse> {
  // Validate optional lineage parent: must exist, same company, same project.
  if (params.parentUuid) {
    const parent = await prisma.idea.findFirst({
      where: { uuid: params.parentUuid, companyUuid: params.companyUuid },
      select: { projectUuid: true },
    });
    if (!parent) {
      throw new Error("Parent idea not found");
    }
    if (parent.projectUuid !== params.projectUuid) {
      throw new Error("Parent idea must be in the same project");
    }
  }

  const idea = await prisma.idea.create({
    data: {
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      title: params.title,
      content: params.content,
      attachments: params.attachments || undefined,
      status: "open",
      createdByUuid: params.createdByUuid,
      parentUuid: params.parentUuid ?? undefined,
      isContainer: params.isContainer ?? undefined,
      ...(params.includesUi != null && uiMarkData(params.includesUi, params.createdByType)),
      ...(params.useFeatureBranch != null && featureBranchChoiceData(params.useFeatureBranch, params.createdByType)),
    },
    select: {
      uuid: true,
      title: true,
      content: true,
      attachments: true,
      status: true,
      elaborationStatus: true,
      elaborationDepth: true,
      companyUuid: true,
      assigneeType: true,
      assigneeUuid: true,
      assignedAt: true,
      assignedByType: true,
      assignedByUuid: true,
      parentUuid: true,
      isContainer: true,
      includesUi: true,
      includesUiSetByType: true,
      createdByUuid: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  eventBus.emitChange({ companyUuid: params.companyUuid, projectUuid: params.projectUuid, entityType: "idea", entityUuid: idea.uuid, action: "created" });

  const response = await formatIdeaResponse(idea, null);
  response.parentUuid = idea.parentUuid;
  return response;
}

/** What an edit form loaded. A change to one of these is saved only while the idea still stores the loaded value. */
export interface LoadedIdea {
  title?: string;
  content?: string | null;
}

// Update Idea
export async function updateIdea(
  uuid: string,
  companyUuid: string,
  { includesUi, useFeatureBranch, featureBranchName, ...data }: {
    title?: string; content?: string | null; status?: string; isContainer?: boolean;
    includesUi?: boolean | null; useFeatureBranch?: boolean | null; featureBranchName?: string | null;
  },
  // Without `auth`, a folder in a new mention is ignored and a pinned assignee is returned as a plain agent.
  actorContext?: { actorType: string; actorUuid: string; auth?: AuthContext },
  loaded?: LoadedIdea,
): Promise<IdeaResponse> {
  const tracksMentions = Boolean(actorContext && data.content);
  let oldContent: string | null = null;

  const mark = includesUi === undefined ? null
    : await prisma.idea.findFirst({ where: { uuid, companyUuid }, select: { includesUi: true, includesUiSetByType: true } });
  if (mark) assertUiMarkEditable(mark, includesUi, actorContext?.actorType);
  const markChanged = mark !== null && mark.includesUi !== includesUi;

  const byPerson = actorContext?.actorType === "user";
  /** Checks the feature branch choice and name against the idea as it is stored now, and as this call leaves its theme flag. */
  const readBranch = async () => {
    const stored = await prisma.idea.findFirst({
      where: { uuid, companyUuid },
      select: { useFeatureBranch: true, useFeatureBranchSetByType: true, featureBranchAtStart: true, isContainer: true, ...featureBranchNameFields },
    });
    if (!stored) return null;
    const idea = { ...stored, isContainer: data.isContainer ?? stored.isContainer };
    assertFeatureBranchEditable(idea, useFeatureBranch, actorContext?.actorType);
    assertFeatureBranchNameEditable(idea, featureBranchName, actorContext?.actorType);
    return idea;
  };
  const branch = useFeatureBranch === undefined && featureBranchName === undefined ? null : await readBranch();
  // A person who confirms an agent's choice takes it over, until work has started.
  const writesBranch = useFeatureBranch !== undefined && branch !== null && (branch.useFeatureBranch !== useFeatureBranch
    || (byPerson && (branch.isContainer || branch.featureBranchAtStart === null)));
  const writesName = featureBranchName !== undefined && branch !== null
    && (branch.featureBranchName !== featureBranchName || (byPerson && !branch.featureBranchNameFixed));

  // While the idea's tasks are in sets, only a person changes the choice or makes the idea a theme. Checked under the row lock below.
  const guardsSets = !byPerson && (useFeatureBranch !== undefined || data.isContainer === true);

  const update = {
    where: {
      uuid,
      // Re-checked in the write: a person may have set the mark since the read above.
      ...(markChanged && actorContext?.actorType !== "user" && {
        OR: [{ includesUiSetByType: null }, { includesUiSetByType: { not: "user" } }],
      }),
      // The same for the feature branch choice and name: a person or a start may have come first.
      ...((writesBranch || writesName) && { AND: [
        ...(writesBranch && !byPerson ? [{ OR: [{ useFeatureBranchSetByType: null }, { useFeatureBranchSetByType: { not: "user" } }] }] : []),
        ...(writesBranch && !data.isContainer ? [{ OR: [
          { featureBranchAtStart: null },
          ...(data.isContainer === undefined ? [{ isContainer: true }] : []),
        ] }] : []),
        ...(writesName ? [{ featureBranchNameFixed: false }] : []),
        ...(writesName && !byPerson ? [{ OR: [{ featureBranchNameSetByType: null }, { featureBranchNameSetByType: { not: "user" } }] }] : []),
      ] }),
    },
    data: {
      ...data,
      // A person confirming an agent's mark takes it over; an agent repeating a person's mark does not.
      ...(includesUi !== undefined && (markChanged || actorContext?.actorType === "user")
        && uiMarkData(includesUi, actorContext?.actorType)),
      ...(writesBranch && featureBranchChoiceData(useFeatureBranch, actorContext?.actorType)),
      ...(writesName && featureBranchNameData(featureBranchName, actorContext?.actorType)),
    },
    include: {
      project: { select: { uuid: true, name: true } },
    },
  };
  // Take the row lock before Prisma timestamps the edit or compares its content with the previous text.
  const idea = await (loaded || tracksMentions || guardsSets ? prisma.$transaction(async (tx) => {
    const [stored] = await tx.$queryRaw<{ title: string; content: string | null; useFeatureBranch: boolean | null; isContainer: boolean }[]>`
      SELECT "title", "content", "useFeatureBranch", "isContainer" FROM "Idea"
      WHERE "uuid" = ${uuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
    if (!stored) throw new ApiError("NOT_FOUND", "Idea not found", 404);
    if (guardsSets) {
      await assertBranchKeptForSets({ companyUuid, uuid, ...stored }, { useFeatureBranch, isContainer: data.isContainer }, actorContext?.actorType, tx);
    }
    if (loaded) {
      assertLoaded("Idea", data.title, loaded.title, stored.title);
      assertLoaded("Idea", data.content, loaded.content, stored.content);
    }
    // Mentions are compared with the text that this save replaces.
    oldContent = stored.content;
    return tx.idea.update({
      ...update,
      data: {
        ...update.data,
        ...(tracksMentions && data.content !== oldContent && { descriptionMentionRevision: { increment: 1 } }),
      },
    });
  }) : prisma.idea.update(update)).catch(async (error: unknown) => {
    if (!isPrismaNotFound(error)) throw error;
    // Read again to refuse with the reason that applies now.
    const changed = (writesBranch || writesName) && await readBranch();
    if (markChanged && !byPerson) throw uiMarkLocked();
    if (changed) throw new ApiError("CONFLICT", "Idea changed during update. Refresh and try again.", 409);
    throw error;
  });

  const visibility = actorContext?.actorType === "agent" && tracksMentions && data.content !== oldContent
    ? confirmDescriptionVisible(prisma) : null;
  eventBus.emitChange({ companyUuid: idea.companyUuid, projectUuid: idea.project!.uuid, entityType: "idea", entityUuid: idea.uuid, action: "updated" });

  // Record an "edited" activity for title/content edits (status changes have
  // their own dedicated activities elsewhere, so they're excluded here to avoid
  // double-logging). Attributed to the actor when actorContext is provided.
  if (actorContext) {
    const changedFields = (["title", "content"] as const).filter((f) => data[f] !== undefined);
    if (changedFields.length > 0) {
      await activityService.createActivity({
        companyUuid: idea.companyUuid,
        projectUuid: idea.project!.uuid,
        targetType: "idea",
        targetUuid: idea.uuid,
        actorType: actorContext.actorType,
        actorUuid: actorContext.actorUuid,
        action: "edited",
        value: { changedFields },
      });
    }
  }

  // Process new @mentions in content (append-only: only new mentions)
  if (data.content !== undefined && actorContext && data.content) {
    processNewMentions(
      idea.companyUuid,
      idea.project!.uuid,
      "idea",
      idea.uuid,
      idea.title,
      oldContent,
      data.content,
      actorContext.actorType,
      actorContext.actorUuid,
      { writtenAt: idea.updatedAt, visibility, revision: idea.descriptionMentionRevision },
      actorContext.auth,
    ).catch((err) => logger.error({ err }, "Failed to process idea mentions"));
  }

  return formatIdeaResponse(idea, actorContext?.auth ?? null);
}

// ===== Lineage (single-parent forest — weak read-only relation) =====

/**
 * Return the transitive descendant UUID set of a single idea (direct + indirect
 * children, all the way down). Bounded subtree walk via repeated indexed lookups
 * on parentUuid — this is an on-demand, single-idea query used by the set-parent
 * picker to disable cycle-forming candidates. It is intentionally distinct from
 * the direct-child-only list rollup (which stays shallow to avoid N+1 across
 * many rows); here we walk one idea's subtree only.
 *
 * A `visited` set guards against any pre-existing cyclic data so the walk always
 * terminates.
 */
export async function getDescendantUuids(
  uuid: string,
  companyUuid: string,
): Promise<string[]> {
  return (await getDescendants(uuid, companyUuid)).map((d) => d.uuid);
}

// Same BFS, also returning each descendant's assignee (used by the move preview so the
// subtree's assignees can be access-checked without an extra query).
type DescendantRow = { uuid: string; title?: string; assigneeType?: string | null; assigneeUuid?: string | null };

async function getDescendants(
  uuid: string,
  companyUuid: string,
): Promise<DescendantRow[]> {
  const descendants = new Map<string, DescendantRow>();
  let frontier = [uuid];
  while (frontier.length > 0) {
    const children = (await prisma.idea.findMany({
      where: { companyUuid, parentUuid: { in: frontier } },
      select: { uuid: true, title: true, assigneeType: true, assigneeUuid: true },
    })) ?? [];
    const next: string[] = [];
    for (const child of children) {
      if (child.uuid === uuid) continue; // defensive: skip self
      if (!descendants.has(child.uuid)) {
        descendants.set(child.uuid, child);
        next.push(child.uuid);
      }
    }
    frontier = next;
  }
  return [...descendants.values()];
}

/**
 * Set (or clear) an idea's lineage parent.
 *
 * - `parentUuid: null` detaches the idea (becomes top-level).
 * - Rejects self-parent, and any parent that is a descendant of the idea
 *   (transitive cycle) — the authoritative cycle guard.
 * - Enforces same-project (first version; cross-project deferred).
 *
 * Cycle detection walks the prospective parent's ancestor chain: if we reach
 * `uuid` while climbing from `parentUuid`, the assignment would close a loop.
 */
export async function setIdeaParent(
  uuid: string,
  parentUuid: string | null,
  companyUuid: string,
  // Without `auth`, a pinned assignee is returned as a plain agent.
  actorContext?: { actorType: string; actorUuid: string; auth?: AuthContext },
): Promise<IdeaResponse> {
  const idea = await prisma.idea.findFirst({
    where: { uuid, companyUuid },
    select: { uuid: true, projectUuid: true, parentUuid: true },
  });
  if (!idea) throw new ApiError("NOT_FOUND", "Idea not found", 404);
  const previousParentUuid = idea.parentUuid ?? null;

  if (parentUuid) {
    if (parentUuid === uuid) {
      throw new ApiError("BAD_REQUEST", "An idea cannot be its own parent", 400);
    }
    const parent = await prisma.idea.findFirst({
      where: { uuid: parentUuid, companyUuid },
      select: { uuid: true, projectUuid: true, parentUuid: true },
    });
    if (!parent) throw new ApiError("NOT_FOUND", "Parent idea not found", 404);
    if (parent.projectUuid !== idea.projectUuid) {
      throw new ApiError("BAD_REQUEST", "Parent idea must be in the same project", 400);
    }
    // Walk the prospective parent's ancestor chain; reject if it reaches `uuid`.
    const seen = new Set<string>();
    let cursor: string | null = parent.parentUuid;
    while (cursor) {
      if (cursor === uuid) {
        throw new ApiError("CONFLICT", "Cannot set parent: would create a cycle", 409);
      }
      if (seen.has(cursor)) break; // defensive against pre-existing cycles
      seen.add(cursor);
      const ancestor: { parentUuid: string | null } | null =
        await prisma.idea.findFirst({
          where: { uuid: cursor, companyUuid },
          select: { parentUuid: true },
        });
      cursor = ancestor?.parentUuid ?? null;
    }
  }

  const updated = await prisma.idea.update({
    where: { uuid },
    data: { parentUuid: parentUuid ?? null },
    include: { project: { select: { uuid: true, name: true } } },
  });

  eventBus.emitChange({
    companyUuid: updated.companyUuid,
    projectUuid: updated.projectUuid,
    entityType: "idea",
    entityUuid: updated.uuid,
    action: "updated",
  });

  // Record a "reparented" activity when the parent actually changed and we have
  // an actor. Captures from/to so the timeline can show the lineage move.
  const newParentUuid = updated.parentUuid ?? null;
  if (actorContext && newParentUuid !== previousParentUuid) {
    await activityService.createActivity({
      companyUuid: updated.companyUuid,
      projectUuid: updated.projectUuid,
      targetType: "idea",
      targetUuid: updated.uuid,
      actorType: actorContext.actorType,
      actorUuid: actorContext.actorUuid,
      action: "reparented",
      value: { fromParentUuid: previousParentUuid, toParentUuid: newParentUuid },
    });
  }

  const response = await formatIdeaResponse(updated, actorContext?.auth ?? null);
  response.parentUuid = updated.parentUuid;
  return response;
}

/** The idea row as it is under its lock. */
type HeldIdea = { projectUuid: string; status: string; assigneeUuid: string | null };

/**
 * Gives the idea to its new owner in one transaction, with the status that `statusFor` answers for the locked row;
 * `missing` is the refusal for an idea that this company does not have.
 * Lock order: the new owner if it is an agent, then the idea row, as an agent's deletion and a claim of a task take them.
 * The agent lock makes a deletion wait and then release this idea, or refuses an agent that is gone. The idea lock makes
 * a move, a delete and a second claim wait, so the project and the assignee read here are the ones the write meets.
 */
async function giveIdea(
  {
    ideaUuid, companyUuid, assigneeType, assigneeUuid, assignedByUuid, assignedByType, instanceUuid,
    cwdSource, cwdHost, runtimeCwd, viewer,
  }: IdeaClaimParams,
  statusFor: (held: HeldIdea) => string,
  missing: () => Error,
): Promise<IdeaResponse> {
  const idea = await prisma.$transaction(async (tx) => {
    if (assigneeType === "agent") await lockLiveAgent(tx, companyUuid, assigneeUuid);
    const [held] = await tx.$queryRaw<HeldIdea[]>`
      SELECT "projectUuid", "status", "assigneeUuid" FROM "Idea"
      WHERE "uuid" = ${ideaUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
    if (!held) throw missing();
    const status = statusFor(held);

    // An instance pins the idea to that (agent, host, cwd): stored as assigneeType "agent_instance".
    // Assigning again without one puts a pinned idea back on the plain agent.
    const resolved = await resolveAssigneeFields(companyUuid, assigneeType, assigneeUuid, instanceUuid, tx);
    const provenance = normalizeAssignmentProvenance(assignedByType, assignedByUuid);
    // The assignee must have editor access to the project the idea is in now (private project isolation).
    await assertAssigneeProjectAccess(companyUuid, resolved.accessActor, held.projectUuid, tx);

    return tx.idea.update({
      where: { uuid: ideaUuid },
      data: {
        status,
        assigneeType: resolved.assigneeType,
        assigneeUuid: resolved.assigneeUuid,
        cwdSource: runtimeCwd && cwdSource?.trim() ? cwdSource : null,
        cwdHost: runtimeCwd ? cwdHost : null,
        runtimeCwd: runtimeCwd ?? null,
        assignedAt: new Date(),
        ...provenance,
      },
      include: {
        project: { select: { uuid: true, name: true } },
      },
    });
  });

  eventBus.emitChange({ companyUuid: idea.companyUuid, projectUuid: idea.project!.uuid, entityType: "idea", entityUuid: idea.uuid, action: "updated" });

  return formatIdeaResponse(idea, viewer ?? null);
}

// Claim Idea (self-claim: only works when no assignee)
export async function claimIdea(params: IdeaClaimParams): Promise<IdeaResponse> {
  return giveIdea(params, (held) => {
    if (held.assigneeUuid) throw new AlreadyClaimedError("Idea");
    if (normalizeIdeaStatus(held.status) === "elaborated") throw new Error("Cannot claim an elaborated Idea");
    return "elaborating";
  }, () => new AlreadyClaimedError("Idea")); // An idea that this company does not have reads as not claimable.
}

// Assign Idea (reassign: works regardless of current assignee or lifecycle)
export async function assignIdea(params: IdeaClaimParams): Promise<IdeaResponse> {
  // If currently open, move to elaborating; otherwise keep current status
  return giveIdea(params, (held) => (held.status === "open" ? "elaborating" : held.status), () => new Error("Idea not found"));
}

// Release Idea. Terminal lifecycle and elaboration state are preserved.
export async function releaseIdea(uuid: string): Promise<IdeaResponse> {
  const existing = await prisma.idea.findUnique({ where: { uuid } });
  if (!existing) throw new Error("Idea not found");
  const normalizedReleaseStatus = normalizeIdeaStatus(existing.status);
  const isElaborated = normalizedReleaseStatus === "elaborated";

  const idea = await prisma.idea.update({
    where: { uuid },
    data: {
      ...(!isElaborated && {
        status: "open",
        elaborationDepth: null,
        elaborationStatus: null,
      }),
      assigneeType: null,
      assigneeUuid: null,
      cwdSource: null,
      cwdHost: null,
      runtimeCwd: null,
      assignedAt: null,
      assignedByType: null,
      assignedByUuid: null,
    },
    include: {
      project: { select: { uuid: true, name: true } },
    },
  });

  eventBus.emitChange({ companyUuid: idea.companyUuid, projectUuid: idea.project!.uuid, entityType: "idea", entityUuid: idea.uuid, action: "updated" });

  return formatIdeaResponse(idea, null);
}

// Delete Idea
export async function deleteIdea(uuid: string) {
  // Resolve companyUuid up front so the orphan updateMany is tenant-scoped
  // (defensive — parentUuid is a unique idea UUID, but we keep every write
  // companyUuid-scoped per the multi-tenancy guideline).
  const target = await prisma.idea.findUnique({
    where: { uuid },
    select: { companyUuid: true },
  });
  // One transaction: orphan children + unlink Quick Tasks + delete the Idea.
  const idea = await prisma.$transaction(async (tx) => {
    // Orphan direct children to top-level BEFORE deleting the parent (weak
    // lineage: a parent does not own its children). Doing this first also means
    // the Restrict referential action on the self-relation never fires, since no
    // child references the parent by delete time.
    if (target) {
      // Ideas by uuid before tasks, as a starting task locks them.
      await tx.$queryRaw`SELECT "uuid" FROM "Idea"
        WHERE "companyUuid" = ${target.companyUuid} AND ("uuid" = ${uuid} OR "parentUuid" = ${uuid})
        ORDER BY "uuid" FOR UPDATE`;
      await tx.$queryRaw`SELECT "uuid" FROM "Task"
        WHERE "companyUuid" = ${target.companyUuid} AND "ideaUuid" = ${uuid}
        ORDER BY "uuid" FOR UPDATE`;
      await tx.idea.updateMany({
        where: { companyUuid: target.companyUuid, parentUuid: uuid },
        data: { parentUuid: null },
      });
      // Directly linked Quick Tasks survive as plain (unlinked) Quick Tasks
      // (link-quick-task-to-idea D7) — Task.ideaUuid is a scalar, no FK cascade.
      await tx.task.updateMany({
        where: { companyUuid: target.companyUuid, ideaUuid: uuid },
        data: { ideaUuid: null },
      });
    }
    return tx.idea.delete({ where: { uuid } });
  });
  eventBus.emitChange({ companyUuid: idea.companyUuid, projectUuid: idea.projectUuid, entityType: "idea", entityUuid: idea.uuid, action: "deleted" });
  return idea;
}

// Detach lineage ahead of a project-level delete. Project → Idea cascades, but
// the IdeaLineage self-relation is Restrict (emulated by Prisma under
// relationMode = "prisma"), so cascading into a parent idea that still has
// children fails with P2014. Orphan every child whose parent lives in one of
// the projects being deleted — wherever the child itself lives — mirroring
// deleteIdea's weak-lineage semantics. Must run inside the caller's delete
// transaction, after its permission checks, so a rejected/failed delete rolls
// this back too.
export async function detachIdeaLineageForProjects(
  tx: Pick<typeof prisma, "idea">,
  companyUuid: string,
  projectUuids: string[],
): Promise<number> {
  if (projectUuids.length === 0) return 0;
  const { count } = await tx.idea.updateMany({
    where: { companyUuid, parentUuid: { not: null }, parent: { projectUuid: { in: projectUuids } } },
    data: { parentUuid: null },
  });
  return count;
}

// Move Idea to a different project — performs the full AI-DLC cascade migration.
//
// One Prisma $transaction updates the entire pipeline tail in lock-step:
//   - Idea row.
//   - All Proposals where inputType="idea" AND inputUuids contains ideaUuid
//     (no status filter — sweeps draft/pending/approved/rejected/revised, see D1).
//   - All Documents where proposalUuid in {migrated proposals}.
//   - All Tasks      where proposalUuid in {migrated proposals}.
//   - All Activities targeting any of {idea, migrated proposals, migrated tasks,
//     migrated documents}, OR-joined inside one updateMany (D3).
//
// Tables intentionally NOT touched (spec "Comments and task dependencies are
// NOT independently rewritten" + "Notifications and AgentSession are NOT
// modified"): Comment, TaskDependency, AcceptanceCriterion, SessionTaskCheckin,
// AgentSession, Notification, Task.assignee*. Their FKs already follow the
// migrated entity rows; rewriting them would be redundant or actively wrong.
//
// Every where clause carries `companyUuid` so a same-uuid row in another
// company cannot be touched (cross-company isolation scenario).
// Every distinct LIVE assignee in `rows` that lacks Editor on the target project,
// each with the moved entities it holds (deduplicated by `type:uuid`, first-seen
// order). A dangling assignee (deleted user / agent / agent instance) is treated
// as unassigned and skipped — fix-idea-move-dangling-assignee D1/D2. Agents are
// judged by their owner's effective access via canActorAccessProject. A pinned
// assignee whose instance the viewer may not see is grouped under its agent.
export async function collectBlockedAssignees(
  companyUuid: string,
  rows: MoveAssigneeRow[],
  targetProjectUuid: string,
  viewer: AuthContext | null,
  client: ProjectAccessClient & AssigneeLookupClient = prisma,
): Promise<BlockedAssignee[]> {
  const groups = new Map<string, { assigneeType: string; assigneeUuid: string; entities: BlockedAssigneeEntity[] }>();
  const instances = await loadAssigneeInstances(companyUuid, viewer, rows, client);
  for (const r of rows) {
    if (!r.assigneeType || !r.assigneeUuid) continue;
    const shown = assigneeForViewer({ type: r.assigneeType, uuid: r.assigneeUuid }, instances);
    if (!shown) continue;
    const key = `${shown.type}:${shown.uuid}`;
    let group = groups.get(key);
    if (!group) {
      group = { assigneeType: shown.type, assigneeUuid: shown.uuid, entities: [] };
      groups.set(key, group);
    }
    group.entities.push({ type: r.entityType, uuid: r.uuid, title: r.title });
  }

  const blocked: BlockedAssignee[] = [];
  for (const group of groups.values()) {
    const live = await resolveLiveAssignee(
      companyUuid, { type: group.assigneeType, uuid: group.assigneeUuid }, client,
    );
    if (!live) continue;
    const allowed = await canActorAccessProject(
      companyUuid, { type: live.type, uuid: live.uuid }, targetProjectUuid, "editor", client,
    );
    if (!allowed) blocked.push({ ...group, name: live.name });
  }
  return blocked;
}

function pluralize(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

// "Assignee does not have access to this project: Bob (2 tasks), Leo (1 idea)".
// Keeps the ASSIGNEE_ACCESS_DENIED_MESSAGE prefix for existing string matching.
export function formatBlockedAssigneesMessage(blocked: BlockedAssignee[]): string {
  const parts = blocked.map((b) => {
    const ideas = b.entities.filter((e) => e.type === "idea").length;
    const tasks = b.entities.length - ideas;
    const counts = [
      ...(ideas ? [pluralize(ideas, "idea")] : []),
      ...(tasks ? [pluralize(tasks, "task")] : []),
    ].join(" + ");
    return `${b.name ?? b.assigneeUuid} (${counts})`;
  });
  return `${ASSIGNEE_ACCESS_DENIED_MESSAGE}: ${parts.join(", ")}`;
}

function ideaAssigneeRows(ideas: DescendantRow[]): MoveAssigneeRow[] {
  return ideas.map((i) => ({
    entityType: "idea" as const,
    uuid: i.uuid,
    title: i.title ?? "",
    assigneeType: i.assigneeType,
    assigneeUuid: i.assigneeUuid,
  }));
}

function taskAssigneeRows(
  tasks: { uuid: string; title?: string; assigneeType?: string | null; assigneeUuid?: string | null }[],
): MoveAssigneeRow[] {
  return tasks.map((t) => ({
    entityType: "task" as const,
    uuid: t.uuid,
    title: t.title ?? "",
    assigneeType: t.assigneeType,
    assigneeUuid: t.assigneeUuid,
  }));
}

// Tasks that follow a moved Idea subtree: tasks of the moved proposals plus
// Quick Tasks linked directly to a moved Idea (task.ideaUuid). Linked tasks are
// scoped to the source project (the link invariant keeps them there anyway).
function movedTaskWhere(
  companyUuid: string,
  fromProjectUuid: string,
  proposalUuids: string[],
  movedIdeaUuids: string[],
) {
  const linked = { projectUuid: fromProjectUuid, ideaUuid: { in: movedIdeaUuids } };
  return proposalUuids.length > 0
    ? { companyUuid, OR: [{ proposalUuid: { in: proposalUuids } }, linked] }
    : { companyUuid, ...linked };
}

export async function moveIdea(
  companyUuid: string,
  ideaUuid: string,
  targetProjectUuid: string,
  actorUuid: string,
  actorType: string = "user",
  // Without it, pinned assignees are returned as plain agents.
  viewer: AuthContext | null = null,
): Promise<MoveIdeaResponse> {
  // Validate idea exists and belongs to same company
  const idea = await prisma.idea.findFirst({
    where: { uuid: ideaUuid, companyUuid },
    include: { project: { select: { uuid: true, name: true } } },
  });
  if (!idea) throw new ApiError("NOT_FOUND", "Idea not found", 404);

  // Validate target project exists and belongs to same company
  const targetProject = await prisma.project.findFirst({
    where: { uuid: targetProjectUuid, companyUuid },
    select: { uuid: true, name: true },
  });
  if (!targetProject) throw new ApiError("NOT_FOUND", "Target project not found", 404);

  if (idea.projectUuid === targetProjectUuid) {
    throw new ApiError("BAD_REQUEST", "Idea is already in the target project", 400);
  }

  const fromProjectUuid = idea.projectUuid;

  // Lineage: the move carries the whole subtree. Resolve the moved root's
  // transitive descendants up front (single-idea BFS, scoped to companyUuid),
  // so every idea in {root, ...descendants} migrates together and no
  // cross-project parentUuid edge is left behind. (add-idea-lineage follow-up.)
  //
  // KNOWN TOCTOU (accepted, pre-existing shape): this resolution runs before the
  // $transaction below — same pattern as the proposal resolution. A child
  // reparented under `ideaUuid` concurrently, between this read and the
  // updateMany, would be left behind with a now-cross-project parentUuid.
  // Tightening this means resolving descendants inside the transaction; tracked
  // as a follow-up, not fixed here to keep the change scoped.
  const descendants = await getDescendants(ideaUuid, companyUuid);
  const descendantUuids = descendants.map((d) => d.uuid);
  const movedIdeaUuids = [ideaUuid, ...descendantUuids];

  // Transaction: cascade-update the moved Idea subtree + their linked Proposals
  // + those Proposals' Documents/Tasks + the Activity stream that targets any of
  // those rows. Counts are returned so REST/MCP/UI can render a summary.
  let publishFixedIdeas = () => {};
  const { moved, updated, publishMoved } = await prisma.$transaction(async (tx) => {
    // Before every other lock: a start, linking an existing task and a project delete take theirs first too.
    await lockProjects(tx, companyUuid, [fromProjectUuid, targetProjectUuid]);
    if (!await tx.project.findFirst({ where: { uuid: targetProjectUuid, companyUuid }, select: { uuid: true } })) {
      throw new ApiError("NOT_FOUND", "Target project not found", 404);
    }
    // `array_contains` needs every value to match, so each moved idea has a clause. Only proposals in the source project
    // follow: the mover may not be able to see another project that cites the idea.
    const proposals = await tx.proposal.findMany({
      where: {
        companyUuid,
        projectUuid: fromProjectUuid,
        inputType: "idea",
        OR: movedIdeaUuids.map((u) => ({ inputUuids: { array_contains: [u] } })),
      },
      select: { uuid: true },
    });
    // Locked after the projects, as approval and revocation do. Wait for any other
    // writer to finish before taking the snapshot of the rows that follow the proposal.
    const lockedProposals = proposals.length > 0
      ? await tx.$queryRaw<{ uuid: string; inputUuids: unknown }[]>`SELECT "uuid", "inputUuids" FROM "Proposal"
          WHERE "companyUuid" = ${companyUuid} AND "projectUuid" = ${fromProjectUuid}
            AND "uuid" = ANY(${proposals.map((p) => p.uuid)}::text[])
          ORDER BY "uuid" FOR UPDATE`
      : [];
    const proposalUuids = lockedProposals.map((p) => p.uuid);
    // An input that is in the target already can get its first started task from this move.
    const affectedIdeaUuids = [...new Set([...movedIdeaUuids, ...lockedProposals.flatMap(inputUuidsOf)])];

    // Ideas before tasks, as every path locks them. Moved ideas keep their assignees (root and descendants), so the
    // lock reads them: a claim and an assignment of an idea take this lock too, so one that came first is seen here,
    // and a later one meets the new project.
    const lockedIdeas = await tx.$queryRaw<DescendantRow[]>`SELECT "uuid", "title", "assigneeType", "assigneeUuid" FROM "Idea"
      WHERE "companyUuid" = ${companyUuid} AND "projectUuid" IN (${fromProjectUuid}, ${targetProjectUuid})
        AND "uuid" = ANY(${affectedIdeaUuids}::text[])
      ORDER BY "uuid" FOR UPDATE`;
    // The proposals and all their input ideas are locked, as an approval that makes sets active locks them.
    await assertSetsStayWithIdea(tx, companyUuid, fromProjectUuid, lockedProposals, movedIdeaUuids, actorType);
    // Listed as the preview lists them: the root, then its descendants.
    const lockedByUuid = new Map(lockedIdeas.map((locked) => [locked.uuid, locked]));
    const ideaRows = ideaAssigneeRows(movedIdeaUuids.flatMap((uuid) => lockedByUuid.get(uuid) ?? []));
    // A claim of a task takes no project or idea lock, so without this it could change an assignee after the check below.
    await tx.$queryRaw`SELECT "uuid" FROM "Task"
      WHERE "companyUuid" = ${companyUuid} AND ("proposalUuid" = ANY(${proposalUuids}::text[])
        OR ("projectUuid" = ${fromProjectUuid} AND "ideaUuid" = ANY(${movedIdeaUuids}::text[])))
      ORDER BY "uuid" FOR UPDATE`;

    // Tasks are read even without a proposal: an idea can have quick tasks of its own.
    const [documentRows, taskRows] = await Promise.all([
      proposalUuids.length > 0
        ? tx.document.findMany({
          where: { companyUuid, proposalUuid: { in: proposalUuids } },
          select: { uuid: true },
        })
        : Promise.resolve([] as { uuid: string }[]),
      tx.task.findMany({
        where: movedTaskWhere(companyUuid, fromProjectUuid, proposalUuids, movedIdeaUuids),
        select: { uuid: true, title: true, assigneeType: true, assigneeUuid: true },
      }),
    ]);
    const documentUuids = documentRows.map((d) => d.uuid);
    const taskUuids = taskRows.map((t) => t.uuid);

    // Moved ideas and tasks keep their assignees: every LIVE one must be able to
    // edit the target project (dangling ones are skipped). Checked once, on the
    // tx snapshot, before any write; throwing rolls the whole move back.
    const blockedAssignees = await collectBlockedAssignees(
      companyUuid, [...ideaRows, ...taskAssigneeRows(taskRows)], targetProjectUuid, viewer, tx,
    );
    if (blockedAssignees.length > 0) {
      throw new AssigneeAccessError(formatBlockedAssigneesMessage(blockedAssignees), { blockedAssignees });
    }

    // The whole subtree moves; only the root can have a parent that stays, so only it is detached below.
    const ideaUpdate = await tx.idea.updateMany({
      where: { companyUuid, projectUuid: fromProjectUuid, uuid: { in: movedIdeaUuids } },
      data: { projectUuid: targetProjectUuid },
    });
    if (ideaUpdate.count !== movedIdeaUuids.length) {
      throw new ApiError("CONFLICT", "The idea or its descendants changed projects. Refresh and try again.", 409);
    }
    const ideaCount = ideaUpdate.count;
    if (idea.parentUuid) {
      await tx.idea.update({
        where: { uuid: ideaUuid },
        data: { parentUuid: null },
      });
    }

    // Short-circuit when no proposals are linked: skip the proposal/document
    // updateMany calls (and the task one when no tasks were resolved) that
    // would all return count 0 anyway. Activity
    // still runs because idea-targeting activity rows can exist independent of
    // any proposal (e.g. created/assigned/released events).
    let proposalCount = 0;
    let documentCount = 0;
    let taskCount = 0;

    if (proposalUuids.length > 0) {
      // Proposals — walk the uuid PK from step 1's result instead of rescanning
      // the JSON inputUuids column. `array_overlaps` cannot use a btree index
      // and forces a seq scan, while `uuid IN (...)` hits Proposal_uuid_key.
      const proposalUpdate = await tx.proposal.updateMany({
        where: { companyUuid, uuid: { in: proposalUuids } },
        data: { projectUuid: targetProjectUuid },
      });
      proposalCount = proposalUpdate.count;

      // Documents linked to migrated proposals.
      const documentUpdate = await tx.document.updateMany({
        where: { companyUuid, proposalUuid: { in: proposalUuids } },
        data: { projectUuid: targetProjectUuid },
      });
      documentCount = documentUpdate.count;

      // A design link copies its project; the document set is re-read after the update so a late document is included.
      const movedDocs = await tx.document.findMany({ where: { companyUuid, proposalUuid: { in: proposalUuids } }, select: { uuid: true } });
      await tx.designLink.updateMany({
        where: { companyUuid, OR: [{ proposalUuid: { in: proposalUuids } }, { documentUuid: { in: movedDocs.map((d) => d.uuid) } }] },
        data: { projectUuid: targetProjectUuid },
      });
    }

    if (taskUuids.length > 0) {
      // Proposal tasks + linked Quick Tasks resolved above — walk the uuid PK
      // (assignee fields untouched).
      const taskUpdate = await tx.task.updateMany({
        where: { companyUuid, uuid: { in: taskUuids } },
        data: { projectUuid: targetProjectUuid },
      });
      taskCount = taskUpdate.count;
    }

    // Activity rows whose (targetType, targetUuid) hits any migrated entity.
    // OR-clause (D3) keeps it in one updateMany call so partial failures can't
    // leave the activity feed split across two projects. Empty IN clauses on
    // proposal/task/document branches are harmless — Prisma compiles them to
    // a no-match predicate.
    const activityUpdate = await tx.activity.updateMany({
      where: {
        companyUuid,
        OR: [
          { targetType: "idea", targetUuid: { in: movedIdeaUuids } },
          { targetType: "proposal", targetUuid: { in: proposalUuids } },
          { targetType: "task", targetUuid: { in: taskUuids } },
          { targetType: "document", targetUuid: { in: documentUuids } },
        ],
      },
      data: { projectUuid: targetProjectUuid },
    });

    publishFixedIdeas = await fixIdeasWithStartedWork(tx, { companyUuid, projectUuid: targetProjectUuid }, affectedIdeaUuids);

    const moved = {
      ideas: ideaCount,
      proposals: proposalCount,
      documents: documentCount,
      tasks: taskCount,
      activities: activityUpdate.count,
    };

    // The record of the move (it lives on the new project's stream) is written here and the idea for the answer is
    // read here, under the project locks. The new project can be deleted as soon as this transaction ends: its
    // delete then takes the record along, and nothing after the commit reads or writes a row of that project.
    const { publish: publishMoved } = await activityService.createActivityInTx(tx, {
      companyUuid,
      projectUuid: targetProjectUuid,
      targetType: "idea",
      targetUuid: ideaUuid,
      actorType,
      actorUuid,
      action: "moved",
      value: {
        fromProjectUuid,
        fromProjectName: idea.project!.name,
        toProjectUuid: targetProjectUuid,
        toProjectName: targetProject.name,
        moved,
      },
    });
    const updated = await tx.idea.findFirstOrThrow({
      where: { uuid: ideaUuid, companyUuid },
      include: { project: { select: { uuid: true, name: true } } },
    });
    return { moved, updated, publishMoved };
  });

  // After the commit, as listeners read through the global client. None of these needs the new project to exist.
  publishMoved();
  // Emit changes for both projects (the source loses the idea; the target gains it).
  eventBus.emitChange({ companyUuid, projectUuid: fromProjectUuid, entityType: "idea", entityUuid: ideaUuid, action: "updated" });
  eventBus.emitChange({ companyUuid, projectUuid: targetProjectUuid, entityType: "idea", entityUuid: ideaUuid, action: "updated" });
  publishFixedIdeas();

  // Return the idea as the move left it + cascade counts.
  const formatted = await formatIdeaResponse(updated, viewer);
  return { ...formatted, moved };
}

// Non-mutating preview that mirrors moveIdea's SELECT logic but only counts.
// Used by REST GET /api/ideas/[uuid]/move/preview to drive the UI confirmation
// dialog. The MCP surface does NOT expose a preview tool — agents call the
// real move and inspect the returned `moved` counts (see spec §D4).
//
// No transaction: a small drift between preview-time and move-time counts is
// acceptable; the move's own returned counts are authoritative for the toast.
export async function moveIdeaPreview(
  companyUuid: string,
  ideaUuid: string,
  targetProjectUuid: string,
  viewer: AuthContext,
): Promise<MoveIdeaPreviewResult> {
  // Validate idea exists and belongs to same company
  const idea = await prisma.idea.findFirst({
    where: { uuid: ideaUuid, companyUuid },
    select: { uuid: true, projectUuid: true, title: true, assigneeType: true, assigneeUuid: true },
  });
  if (!idea) throw new ApiError("NOT_FOUND", "Idea not found", 404);

  // Validate target project exists and belongs to same company
  const targetProject = await prisma.project.findFirst({
    where: { uuid: targetProjectUuid, companyUuid },
    select: { uuid: true },
  });
  if (!targetProject) throw new ApiError("NOT_FOUND", "Target project not found", 404);

  if (idea.projectUuid === targetProjectUuid) {
    throw new ApiError("BAD_REQUEST", "Idea is already in the target project", 400);
  }

  // Mirror moveIdea's lineage cascade: the preview counts the whole moved
  // subtree (root + transitive descendants), not just the root idea.
  const descendants = await getDescendants(ideaUuid, companyUuid);
  const movedIdeaUuids = [ideaUuid, ...descendants.map((d) => d.uuid)];

  // Same SELECT pipeline as moveIdea — proposals → documents/tasks → activity.
  // The single JSON-column scan is the proposal.findMany; everything downstream
  // walks primary-key indexes. proposalUuids.length doubles as the proposal
  // count, removing the redundant prisma.proposal.count call.
  // Same source-project scope as moveIdea (proposals elsewhere don't move).
  const proposals = await prisma.proposal.findMany({
    where: {
      companyUuid,
      projectUuid: idea.projectUuid,
      inputType: "idea",
      OR: movedIdeaUuids.map((u) => ({ inputUuids: { array_contains: [u] } })),
    },
    select: { uuid: true },
  });
  const proposalUuids = proposals.map((p) => p.uuid);

  // Tasks include Quick Tasks linked to a moved Idea (same rule as moveIdea).
  const [documentRows, taskRows] = await Promise.all([
    proposalUuids.length > 0
      ? prisma.document.findMany({
        where: { companyUuid, proposalUuid: { in: proposalUuids } },
        select: { uuid: true },
      })
      : Promise.resolve([] as { uuid: string }[]),
    prisma.task.findMany({
      where: movedTaskWhere(companyUuid, idea.projectUuid, proposalUuids, movedIdeaUuids),
      select: { uuid: true, title: true, assigneeType: true, assigneeUuid: true },
    }),
  ]);
  const documentUuids = documentRows.map((d) => d.uuid);
  const taskUuids = taskRows.map((t) => t.uuid);
  const documentCount = documentUuids.length;
  const taskCount = taskUuids.length;

  // Same blocked-assignee rule as moveIdea (dangling assignees skipped).
  const blockedAssignees = await collectBlockedAssignees(
    companyUuid,
    [...ideaAssigneeRows([idea, ...descendants]), ...taskAssigneeRows(taskRows)],
    targetProjectUuid,
    viewer,
  );

  const activityCount = await prisma.activity.count({
    where: {
      companyUuid,
      OR: [
        { targetType: "idea", targetUuid: { in: movedIdeaUuids } },
        { targetType: "proposal", targetUuid: { in: proposalUuids } },
        { targetType: "task", targetUuid: { in: taskUuids } },
        { targetType: "document", targetUuid: { in: documentUuids } },
      ],
    },
  });

  return {
    moved: {
      ideas: movedIdeaUuids.length,
      proposals: proposalUuids.length,
      documents: documentCount,
      tasks: taskCount,
      activities: activityCount,
    },
    blockedAssignees,
  };
}

// ===== Derived Status =====

/**
 * Compute the derived status for a single idea based on its native status
 * and related Proposal/Task chain.
 */
export interface DerivedStatusContext {
  ideaStatus: string;
  elaborationStatus?: string | null;
  hasPendingProposal: boolean;
  hasApprovedProposal: boolean;
  /** Tasks of the latest approved proposal (only consulted when hasApprovedProposal). */
  taskStatuses: string[];
  /** Tasks linked directly to the idea via Task.ideaUuid (Quick Tasks). Default []. */
  linkedTaskStatuses?: string[];
}

export type BadgeHint =
  | "open"              // New idea, not started
  | "researching"       // AI elaborating
  | "answer_questions"  // Elaboration: human needs to answer questions
  | "planning"          // AI drafting proposal
  | "review_proposal"   // Proposal: awaiting human approval
  | "building"          // Tasks in development
  | "verify_work"       // Tasks: work done, human needs to verify
  | "done"              // All tasks complete
  | null;

export interface DerivedStatusResult {
  derivedStatus: DerivedIdeaStatus;
  badgeHint: BadgeHint;
}

/** Child-completion rollup for a theme (container) idea — powers the x/y ring. */
export interface ChildProgress {
  done: number;
  total: number;
}

/**
 * Roll a theme (container) idea's derived status up from its direct children.
 * A theme has no proposal/task of its own, so its own status would otherwise be
 * stuck at whatever elaboration produced (typically "elaborated" → in_progress
 * "planning"). Instead its progress reflects the children: done when every child
 * is done, in_progress once any child has started, else todo. Callers apply this
 * ONLY when the theme has ≥1 child; a childless theme keeps its own base status.
 */
export function rollupThemeDerivedStatus(
  childDerivedStatuses: DerivedIdeaStatus[],
): DerivedStatusResult & { childProgress: ChildProgress } {
  const total = childDerivedStatuses.length;
  const done = childDerivedStatuses.filter((s) => s === "done").length;
  const childProgress: ChildProgress = { done, total };
  if (total === 0) {
    // Caller keeps the theme's own base status; ring shows 0/0.
    return { derivedStatus: "todo", badgeHint: "open", childProgress };
  }
  if (done === total) return { derivedStatus: "done", badgeHint: "done", childProgress };
  const anyStarted = childDerivedStatuses.some((s) => s !== "todo");
  if (anyStarted) return { derivedStatus: "in_progress", badgeHint: "building", childProgress };
  return { derivedStatus: "todo", badgeHint: "open", childProgress };
}

export function computeDerivedStatus(ctx: DerivedStatusContext): DerivedStatusResult {
  const normalized = normalizeIdeaStatus(ctx.ideaStatus);

  // Directly linked tasks (design D4): the union of approved-proposal tasks and
  // linked tasks drives the status regardless of the native idea status. With
  // no linked tasks the original switch below applies unchanged.
  const linked = ctx.linkedTaskStatuses ?? [];
  if (linked.length > 0) {
    if (normalized === "elaborating" && ctx.elaborationStatus === "pending_answers")
      return { derivedStatus: "human_conduct_required", badgeHint: "answer_questions" };
    if (ctx.hasPendingProposal)
      return { derivedStatus: "human_conduct_required", badgeHint: "review_proposal" };
    const all = [...(ctx.hasApprovedProposal ? ctx.taskStatuses : []), ...linked];
    if (all.some((s) => s === "to_verify"))
      return { derivedStatus: "human_conduct_required", badgeHint: "verify_work" };
    if (all.every((s) => s === "done" || s === "closed"))
      return { derivedStatus: "done", badgeHint: "done" };
    return { derivedStatus: "in_progress", badgeHint: "building" };
  }

  switch (normalized) {
    case "open":
      return { derivedStatus: "todo", badgeHint: "open" };
    case "elaborating":
      // Only pending_answers means human needs to act; otherwise agent is working
      if (ctx.elaborationStatus === "pending_answers")
        return { derivedStatus: "human_conduct_required", badgeHint: "answer_questions" };
      return { derivedStatus: "in_progress", badgeHint: "researching" };
    case "elaborated": {
      if (ctx.hasPendingProposal)
        return { derivedStatus: "human_conduct_required", badgeHint: "review_proposal" };
      if (ctx.hasApprovedProposal) {
        if (ctx.taskStatuses.some((s) => s === "to_verify"))
          return { derivedStatus: "human_conduct_required", badgeHint: "verify_work" };
        const allDone = ctx.taskStatuses.length > 0
          && ctx.taskStatuses.every((s) => s === "done" || s === "closed");
        if (allDone) return { derivedStatus: "done", badgeHint: "done" };
        return { derivedStatus: "in_progress", badgeHint: "building" };
      }
      return { derivedStatus: "in_progress", badgeHint: "planning" };
    }
    default:
      return { derivedStatus: "todo", badgeHint: "open" };
  }
}

/**
 * Derived status of one idea from its shared task context (loadIdeaTaskContexts).
 * A missing context means "no proposals, no tasks".
 */
export function computeIdeaDerivedStatus(
  idea: { status: string; elaborationStatus?: string | null },
  ctx: IdeaTaskContext | undefined,
): DerivedStatusResult {
  const c = ctx ?? emptyIdeaTaskContext();
  return computeDerivedStatus({
    ideaStatus: idea.status,
    elaborationStatus: idea.elaborationStatus,
    hasPendingProposal: c.hasPendingProposal,
    hasApprovedProposal: c.hasApprovedProposal,
    taskStatuses: c.proposalTaskStatuses,
    linkedTaskStatuses: c.linkedTaskStatuses,
  });
}

/**
 * Get a single idea with its derived status computed from proposal + task states.
 * Returns the full IdeaResponse plus derivedStatus and badgeHint.
 */
export async function getIdeaWithDerivedStatus(
  companyUuid: string,
  ideaUuid: string,
  viewer: AuthContext,
): Promise<(IdeaResponse & DerivedStatusResult & { childProgress?: ChildProgress | null }) | null> {
  const idea = await getIdea(companyUuid, ideaUuid, viewer);
  if (!idea) return null;

  const contexts = idea.project?.uuid
    ? await loadIdeaTaskContexts(prisma, companyUuid, [{ uuid: ideaUuid, projectUuid: idea.project.uuid }])
    : new Map<string, IdeaTaskContext>();
  const result = computeIdeaDerivedStatus(idea, contexts.get(ideaUuid));

  // A theme with children rolls its status up from them (getIdea already
  // resolved each direct child's derivedStatus). Attach childProgress for the
  // x/y ring. A childless theme keeps its own base status.
  if (idea.isContainer && (idea.children?.length ?? 0) > 0) {
    const rolled = rollupThemeDerivedStatus(
      (idea.children ?? []).map((c) => c.derivedStatus),
    );
    return { ...idea, ...rolled };
  }

  return { ...idea, ...result };
}

export interface IdeaWithDerivedStatus {
  uuid: string;
  title: string;
  status: string;
  derivedStatus: DerivedIdeaStatus;
  badgeHint: BadgeHint;
  createdAt: Date;
  updatedAt: Date;
  projectUuid: string;
  proposalCount: number;
  taskCount: number;
  // Lineage: stored parent edge + count of direct children (rollup). The forest
  // is built client-side from parentUuid; childCount drives the "+N derived" chip.
  parentUuid: string | null;
  childCount: number;
  // Container idea flag (default false) — drives the container badge on tracker rows.
  isContainer: boolean;
  // Theme rollup: child-completion progress (done/total over DIRECT children).
  // Present (total > 0) only on a theme with children; null otherwise. Powers the
  // x/y progress ring and the theme's rolled-up derivedStatus.
  childProgress?: ChildProgress | null;
  // Count of ReferenceArtifacts (external evidence) attached to THIS idea only —
  // idea-scoped, no descendant rollup (V2 q5). Batched via a single groupBy over
  // the visible idea set (no N+1). 0 when none. Drives the tracker's collapsible
  // references panel (hidden entirely when 0).
  referenceCount: number;
}

/**
 * Get all ideas in a project with their derived statuses.
 * Batched (ideas, child/reference counts, then the shared idea-task loader) — no N+1.
 */
export async function getIdeasWithDerivedStatus(
  companyUuid: string,
  projectUuid: string,
): Promise<IdeaWithDerivedStatus[]> {
  // Query 1: All ideas in the project
  const ideas = await prisma.idea.findMany({
    where: { companyUuid, projectUuid },
    select: {
      uuid: true,
      title: true,
      status: true,
      elaborationStatus: true,
      parentUuid: true,
      isContainer: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { createdAt: "desc" },
  });

  // Query 1b: Direct-child counts per parent — a single groupBy (no N+1). Only
  // counts direct children (weak-semantic rollup; not the recursive subtree).
  const childCountRows = (await prisma.idea.groupBy({
    by: ["parentUuid"],
    where: { companyUuid, projectUuid, parentUuid: { not: null } },
    _count: { _all: true },
  })) ?? [];
  const childCountByParent = new Map<string, number>();
  for (const row of childCountRows) {
    if (row.parentUuid) childCountByParent.set(row.parentUuid, row._count._all);
  }

  // Query 1c: ReferenceArtifact counts per idea — one batched groupBy over the
  // visible idea set (no N+1, mirrors the reportCount/childCount batching). Idea-
  // scoped only: no descendant rollup (V2 q5). Short-circuited when the project
  // has no ideas so we never issue an `in: []` groupBy.
  const referenceCountByIdea = new Map<string, number>();
  if (ideas.length > 0) {
    const referenceCountRows = (await prisma.referenceArtifact.groupBy({
      by: ["targetUuid"],
      where: {
        companyUuid,
        targetType: "idea",
        targetUuid: { in: ideas.map((i) => i.uuid) },
      },
      _count: { _all: true },
    })) ?? [];
    for (const row of referenceCountRows) {
      referenceCountByIdea.set(row.targetUuid, row._count._all);
    }
  }

  // Query 2+: shared batched loader — latest approved / pending proposals plus
  // the union of approved-proposal tasks and directly linked tasks per idea.
  const contexts = await loadIdeaTaskContexts(
    prisma,
    companyUuid,
    ideas.map((idea) => ({ uuid: idea.uuid, projectUuid })),
  );

  // Pass 1: compute each idea's OWN derived status from its proposal/task chain.
  const base: IdeaWithDerivedStatus[] = ideas.map((idea) => {
    const ctx = contexts.get(idea.uuid);
    const { derivedStatus, badgeHint } = computeIdeaDerivedStatus(idea, ctx);

    return {
      uuid: idea.uuid,
      title: idea.title,
      status: idea.status,
      derivedStatus,
      badgeHint,
      createdAt: idea.createdAt,
      updatedAt: idea.updatedAt,
      projectUuid,
      proposalCount: ctx?.proposalCount ?? 0,
      taskCount: ideaTaskStatuses(ctx).length,
      parentUuid: idea.parentUuid ?? null,
      childCount: childCountByParent.get(idea.uuid) ?? 0,
      isContainer: idea.isContainer,
      childProgress: null,
      referenceCount: referenceCountByIdea.get(idea.uuid) ?? 0,
    };
  });

  // Pass 2: resolve container statuses from leaves to roots. Keep the immutable
  // pass-1 values separate so malformed cycles have a deterministic fallback.
  const byUuid = new Map(base.map((item) => [item.uuid, item]));
  const baseStatusByUuid = new Map(base.map((item) => [item.uuid, item.derivedStatus]));
  const baseBadgeByUuid = new Map(base.map((item) => [item.uuid, item.badgeHint]));
  const childUuidsByParent = new Map<string, string[]>();
  for (const item of base) {
    if (!item.parentUuid || !byUuid.has(item.parentUuid)) continue;
    const arr = childUuidsByParent.get(item.parentUuid) ?? [];
    arr.push(item.uuid);
    childUuidsByParent.set(item.parentUuid, arr);
  }

  // Each Idea has at most one parent, so iterative parent-chain walks identify
  // every strongly connected component without recursion. Marking the complete
  // component (rather than whichever DFS back-edge is encountered first) makes
  // the fallback independent of database result order.
  const cyclicUuids = new Set<string>();
  const scannedUuids = new Set<string>();
  for (const item of base) {
    if (scannedUuids.has(item.uuid)) continue;
    const path: string[] = [];
    const pathIndex = new Map<string, number>();
    let currentUuid: string | null = item.uuid;

    while (currentUuid && byUuid.has(currentUuid) && !scannedUuids.has(currentUuid)) {
      const cycleStart = pathIndex.get(currentUuid);
      if (cycleStart !== undefined) {
        for (const cycleUuid of path.slice(cycleStart)) cyclicUuids.add(cycleUuid);
        break;
      }
      pathIndex.set(currentUuid, path.length);
      path.push(currentUuid);
      currentUuid = byUuid.get(currentUuid)?.parentUuid ?? null;
    }
    for (const pathUuid of path) scannedUuids.add(pathUuid);
  }

  // Non-containers, childless containers, and every cycle member already have
  // their final value. Resolve the remaining acyclic containers only after all
  // of their direct children are final, propagating each completion upward once.
  const resolvedByUuid = new Map<string, DerivedStatusResult>();
  for (const item of base) {
    const childUuids = childUuidsByParent.get(item.uuid) ?? [];
    if (!item.isContainer || childUuids.length === 0 || cyclicUuids.has(item.uuid)) {
      resolvedByUuid.set(item.uuid, {
        derivedStatus: baseStatusByUuid.get(item.uuid)!,
        badgeHint: baseBadgeByUuid.get(item.uuid)!,
      });
    }
  }

  const pendingChildren = new Map<string, number>();
  const ready: string[] = [];
  for (const item of base) {
    if (resolvedByUuid.has(item.uuid)) continue;
    const unresolvedCount = (childUuidsByParent.get(item.uuid) ?? [])
      .filter((childUuid) => !resolvedByUuid.has(childUuid)).length;
    pendingChildren.set(item.uuid, unresolvedCount);
    if (unresolvedCount === 0) ready.push(item.uuid);
  }

  for (let cursor = 0; cursor < ready.length; cursor += 1) {
    const uuid = ready[cursor];
    const childStatuses = (childUuidsByParent.get(uuid) ?? []).map(
      (childUuid) => resolvedByUuid.get(childUuid)!.derivedStatus,
    );
    const rolled = rollupThemeDerivedStatus(childStatuses);
    resolvedByUuid.set(uuid, rolled);

    const parentUuid = byUuid.get(uuid)?.parentUuid;
    if (!parentUuid || !pendingChildren.has(parentUuid)) continue;
    const remaining = pendingChildren.get(parentUuid)! - 1;
    pendingChildren.set(parentUuid, remaining);
    if (remaining === 0) ready.push(parentUuid);
  }

  for (const item of base) {
    const resolved = resolvedByUuid.get(item.uuid);
    if (resolved) {
      item.derivedStatus = resolved.derivedStatus;
      item.badgeHint = resolved.badgeHint;
    }

    const childUuids = childUuidsByParent.get(item.uuid) ?? [];
    if (!item.isContainer || childUuids.length === 0) continue;
    const childStatuses = childUuids.map(
      (childUuid) =>
        resolvedByUuid.get(childUuid)?.derivedStatus ?? baseStatusByUuid.get(childUuid)!,
    );
    // Cycle members retain their own base status/badge, but their progress ring
    // still reports deterministic direct-child completion.
    item.childProgress = rollupThemeDerivedStatus(childStatuses).childProgress;
  }

  return base;
}

// ===== Tracker Grouping =====

/** Serialized idea for the tracker API/SSR response */
export interface TrackerIdeaItem {
  uuid: string;
  title: string;
  status: string;
  derivedStatus: DerivedIdeaStatus;
  badgeHint: BadgeHint;
  createdAt: string;
  // Lineage (single-parent forest). parentUuid lets the client build the tree
  // view; childCount drives the "+N derived" rollup chip. Direct children only.
  parentUuid: string | null;
  childCount: number;
  // Container idea flag (default false) — drives the container badge on the card.
  isContainer: boolean;
  // Theme rollup: child-completion (done/total) for the x/y ring. Null unless a
  // theme with ≥1 child.
  childProgress?: ChildProgress | null;
  // Count of ReferenceArtifacts attached to this idea (idea-scoped, no rollup).
  // Drives the tracker row's collapsible references panel; the panel is hidden
  // entirely when 0. Always present (0 when none).
  referenceCount: number;
  // Every task is done, but a pull request on its shared branch still has to be merged.
  awaitsMerge: boolean;
}

export interface TrackerGroupsResult {
  groups: Record<string, TrackerIdeaItem[]>;
  counts: Record<string, number>;
}

/** Those of these ideas that show "PR not merged yet" next to "Done". A theme has no pull request of its own. */
export async function doneIdeasAwaitingMerge(
  companyUuid: string,
  ideas: { uuid: string; derivedStatus: DerivedIdeaStatus; isContainer: boolean }[],
): Promise<Set<string>> {
  const done = ideas.filter(({ derivedStatus, isContainer }) => derivedStatus === "done" && !isContainer);
  return done.length ? ideasAwaitingMerge(prisma, companyUuid, done.map(({ uuid }) => uuid)) : new Set();
}

/** The 4 tracker columns (closed is excluded from the board view) */
const TRACKER_STATUSES: DerivedIdeaStatus[] = [
  "todo",
  "in_progress",
  "human_conduct_required",
  "done",
];

/**
 * Get ideas grouped by derived status for the tracker board.
 * Business logic lives here — routes/server components just call this.
 */
export async function getTrackerGroups(
  companyUuid: string,
  projectUuid: string,
): Promise<TrackerGroupsResult> {
  const ideas = await getIdeasWithDerivedStatus(companyUuid, projectUuid);
  const awaitingMerge = await doneIdeasAwaitingMerge(companyUuid, ideas);

  const groups: Record<string, TrackerIdeaItem[]> = {};
  const counts: Record<string, number> = {};

  for (const status of TRACKER_STATUSES) {
    groups[status] = [];
    counts[status] = 0;
  }

  for (const idea of ideas) {
    const ds = idea.derivedStatus;
    const formatted: TrackerIdeaItem = {
      uuid: idea.uuid,
      title: idea.title,
      status: idea.status,
      derivedStatus: ds,
      badgeHint: idea.badgeHint,
      createdAt: idea.createdAt.toISOString(),
      parentUuid: idea.parentUuid,
      childCount: idea.childCount,
      isContainer: idea.isContainer,
      childProgress: idea.childProgress ?? null,
      referenceCount: idea.referenceCount ?? 0,
      awaitsMerge: awaitingMerge.has(idea.uuid),
    };

    if (groups[ds]) {
      groups[ds].push(formatted);
      counts[ds]++;
    }
  }

  return { groups, counts };
}
