// src/services/pending-actions.service.ts
// Pending Actions read model (openspec change add-pending-actions-view, D1–D5b).
//
// Derives "what is waiting on me" from the source resources on every call —
// there is no wait-item table, so an item exists exactly while its source row
// is still in its waiting state (D1):
//   proposal_pending    Proposal.status = pending
//   task_to_verify      Task.status = to_verify
//   elaboration_pending latest Idea QuestionRound (targetType idea) is pending_answers
//   questions_pending   a task / proposal / document QuestionRound is
//                       pending_answers and names the viewer as an addressee
//                       (fork addition; an open round on a task or proposal
//                       blocks its submission)
//   approval_requested  an open ApprovalRequest names the viewer as an addressee, or
//                       nobody who is active with project access and the viewer is a workspace admin;
//                       its item is not closed, deleted or a deployment
//   pull_request_ready  a recorded pull request can be merged and the viewer is
//                       the idea's person, until "Not now": pull-request-pending.service.ts
//   exec_interrupted    DaemonExecution.status = interrupted, target not terminal
//   exec_failed_turn    latest DaemonSessionTurn of a session carries wakeError,
//                       session idea not terminal
//                       (terminal: task done/closed; proposal past draft/pending;
//                       idea closed or derivedStatus done; documents never)
//                       or the conversation's own task/proposal is; when both
//                       leave before that: pending-stops.ts
//   agent_offline       agent has connection history, none effectively online,
//                       and unfinished assigned work (agent OR agent_instance)
// A stop that a person dismissed or woke is left out: pending-stop-decisions.ts
//   swarm_plan_pending  SwarmRun.status = pending_confirmation (an agent-proposed
//                       plan card; add-swarm-run-single-agent §4). Handlers: the
//                       root Idea's requesters plus the main agent's owner.
//
// Handlers (D2): human-wait items go to the source Idea's requesters (creator
// when the uuid is a User — Idea has no createdByType — and the assigner when
// assignedByType = user); a Task with neither proposal nor idea falls back to
// its creator / assigner users. Execution items go to the agent owner. Every
// item is further limited to projects the viewer can access.
//
// Query budget: a fixed number of batched queries regardless of item count
// (plus one memoised access lookup per distinct project for action gating).

import { documentHref, ideaHref, taskHref, proposalHref, itemHrefs } from "@/lib/item-hrefs";
import { parseSessionAnchor } from "@/lib/session-anchor";
import { SWARM_ENABLED } from "@/lib/swarm-enabled";
import { prisma } from "@/lib/prisma";
import { groupBy } from "@/lib/group-by";
import { Prisma, type PendingStopDecision } from "@/generated/prisma/client";
import type { AuthContext } from "@/types/auth";
import {
  accessibleProjectUuids,
  getProjectAccess,
  levelAtLeast,
} from "@/services/project-access.service";
import { connectionAvailability } from "@/services/daemon-connection.service";
import { loadIdeaTaskContexts } from "@/services/idea-task-context.service";
import { computeIdeaDerivedStatus } from "@/services/idea.service";
import { ACTIVE_APPROVAL_ADMIN, loadApprovalRecipients } from "./approval-recipients";
import { approvalTargetKey, loadApprovalTargets } from "@/services/approval-request-target";
import { decisionId, isHidden, loadDecisions, loadWakeFacts, runStoppedAt, type WakeFacts } from "@/services/pending-stop-decisions";
import {
  SAME_STOP_WINDOW_MS, WAKE_NOT_STARTED, conversationTarget, interruptedRunOf, isGivenAway, runContinuesRun, runContinuesTurn,
  runErrorText, runWakeTarget, turnStoppedAt, turnWakeTarget, wakeErrorText, type AgentRun, type Assignment, type WakeTarget,
} from "@/services/pending-stops";
import { listReadyPullRequests, PULL_REQUEST_KEY } from "@/services/pull-request-pending.service";
import { findWaitingTasks } from "@/services/task-set.service";
import { proposalsWithDesigns } from "@/services/design-plugins/proposal-designs";
import {
  ideaRequesterUuids, isFinishedGateTarget, latestPendingIdeaRounds, proposalRequesterUuids,
  RESOLVED_TASK_STATUSES, stringArray, submissionTimes, taskVerificationRequesters, type HandlerLookups,
} from "@/services/human-gate-rules";
import { addressesUser } from "@/types/question-round";
import type { ApprovalLink, ApprovalOption, ApprovalRequestView, ApprovalTargetType } from "@/types/approval-request";

/** A `swarm:<workerUuid>:<attempt>` worker attempt session (shared anchor parser). */
function isSwarmAttemptSession(sessionId: string | null | undefined): boolean {
  return !!sessionId && parseSessionAnchor(sessionId).kind === "swarm";
}

// ===== Module Contract (D3) =====

export type PendingItemType =
  | "proposal_pending"
  | "task_to_verify"
  | "elaboration_pending"
  | "questions_pending"
  | "approval_requested"
  | "pull_request_ready"
  | "exec_interrupted"
  | "exec_failed_turn"
  | "agent_offline"
  | "swarm_plan_pending";

export type PendingCategory = "human_wait" | "execution";

export type PendingActionKind =
  | "approve_proposal"
  | "reject_proposal"
  | "verify_task"
  | "reopen_task"
  | "answer_elaboration"
  | "answer_request"
  | "wake"
  | "cancel_wake"
  | "open_session"
  | "open"
  | "dismiss"
  | "confirm_swarm_plan"
  | "cancel_swarm_plan";

export interface PendingImpact {
  tasks?: number;
  documents?: number;
  unblockedTasks?: number;
  stalledItems?: number;
  ideaCanProceed?: boolean;
  workers?: number;
}

export interface PendingItem {
  key: string;
  type: PendingItemType;
  category: PendingCategory;
  projectUuid: string;
  projectName: string;
  entity: { type: "proposal" | "task" | "idea" | "document" | "agent"; uuid: string; title: string; href: string };
  reason: string;
  reasonParams?: Record<string, string | number>;
  waitingSince: string;
  version: string;
  actor?: { type: "user" | "agent"; uuid: string; name: string };
  evidence: Array<{ label: string; href: string }>;
  impact: PendingImpact;
  actions: PendingActionKind[];
  /** Set on `approval_requested` items only. */
  request?: Pick<ApprovalRequestView, "uuid" | "question" | "details" | "options" | "recommendedOptionId" | "links">;
  /** Set on `pull_request_ready` items only. */
  pullRequest?: { number: number; repository: string; url: string | null };
  /** Set on `exec_interrupted` and `exec_failed_turn` items only. */
  wake?: PendingWake;
  /** `proposal_pending` only: a design is linked, or was linked at submission, so the approve window checks the designs. */
  hasDesigns?: boolean;
  /** swarm_plan_pending only: the run to confirm / cancel. */
  swarmRun?: { uuid: string; planVersion: number; mode: string; goal: string };
}

export interface PendingWake {
  /** `waiting` for an agent that is offline, `failed`, or null when no wake is under way. */
  state: "waiting" | "failed" | null;
  wakeAt: string | null;
  /** While the agent is at its plan limit. A wake is then sent after this time. */
  limitResetsAt: string | null;
  /** i18n key: why the last wake didn't work. */
  error: string | null;
  /** i18n key: why the agent can't be woken from here. */
  unavailableReason: string | null;
}

export interface PendingCounts {
  total: number;
  byType: Record<PendingItemType, number>;
  byProject: Record<string, number>;
}

export const PENDING_ITEM_TYPES: readonly PendingItemType[] = [
  "proposal_pending",
  "task_to_verify",
  "elaboration_pending",
  "questions_pending",
  "approval_requested",
  "pull_request_ready",
  "exec_interrupted",
  "exec_failed_turn",
  "agent_offline",
  ...(SWARM_ENABLED ? ["swarm_plan_pending" as const] : []),
];

export const PENDING_TYPE_GROUPS: Record<"approvals" | "elaboration" | "execution", PendingItemType[]> = {
  approvals: ["proposal_pending", "task_to_verify", "approval_requested", "pull_request_ready", ...(SWARM_ENABLED ? ["swarm_plan_pending" as const] : [])],
  elaboration: ["elaboration_pending", "questions_pending"],
  execution: ["exec_interrupted", "exec_failed_turn", "agent_offline"],
};

const CATEGORY: Record<PendingItemType, PendingCategory> = {
  proposal_pending: "human_wait",
  task_to_verify: "human_wait",
  elaboration_pending: "human_wait",
  questions_pending: "human_wait",
  approval_requested: "human_wait",
  pull_request_ready: "human_wait",
  exec_interrupted: "execution",
  exec_failed_turn: "execution",
  agent_offline: "execution",
  swarm_plan_pending: "human_wait",
};

export function isPendingItemType(value: string): value is PendingItemType {
  return (PENDING_ITEM_TYPES as readonly string[]).includes(value);
}

/**
 * Parse a `type=` query value: comma-separated item types and/or group aliases
 * (approvals / elaboration / execution). Returns undefined for "no filter" and
 * null when any token is unknown.
 */
export function parsePendingTypes(raw: string | null | undefined): PendingItemType[] | undefined | null {
  if (!raw || raw.trim() === "" || raw === "all") return undefined;
  const out = new Set<PendingItemType>();
  for (const token of raw.split(",").map((t) => t.trim()).filter(Boolean)) {
    if (token in PENDING_TYPE_GROUPS) {
      for (const t of PENDING_TYPE_GROUPS[token as keyof typeof PENDING_TYPE_GROUPS]) out.add(t);
    } else if (isPendingItemType(token)) {
      out.add(token);
    } else {
      return null;
    }
  }
  return [...out];
}

export interface BuildPendingOptions {
  projectUuids?: string[];
  types?: PendingItemType[];
  /** Injected clock for deterministic liveness checks. */
  now?: number;
}

// ===== Helpers =====

const UNFINISHED_TASK_STATUSES = ["assigned", "in_progress"];
/** Question round targets that surface as `questions_pending` (Idea rounds are elaboration_pending). */
const QUESTION_ITEM_TARGETS = ["task", "proposal", "document"] as const;
type QuestionItemTarget = (typeof QUESTION_ITEM_TARGETS)[number];

const AGENT_HREF = "/settings";

const RUN_SELECT = {
  uuid: true, agentUuid: true, connectionUuid: true, entityType: true, entityUuid: true, sessionId: true,
  directIdeaUuid: true, status: true, startedAt: true, updatedAt: true,
} as const;
const FAILED_TURN_SELECT = {
  executionUuid: true, admissionConnectionUuid: true, wakeTargetConnectionUuid: true,
  wakeError: true, endedAt: true, createdAt: true,
} as const;
const SESSION_SELECT = { agentUuid: true, sessionId: true, directIdeaUuid: true, originConnectionUuid: true } as const;

function jsonLength(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function impactWeight(impact: PendingImpact): number {
  return (impact.tasks ?? 0)
    + (impact.documents ?? 0)
    + (impact.unblockedTasks ?? 0)
    + (impact.stalledItems ?? 0)
    + (impact.ideaCanProceed ? 1 : 0)
    + (impact.workers ?? 0);
}

/** Oldest first; ties broken by total impact desc, then key for determinism. */
export function sortPendingItems(items: PendingItem[]): PendingItem[] {
  return [...items].sort((a, b) => {
    const t = Date.parse(a.waitingSince) - Date.parse(b.waitingSince);
    if (t !== 0) return t;
    const i = impactWeight(b.impact) - impactWeight(a.impact);
    if (i !== 0) return i;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
}

/** A wake that waits for its agent leaves the person nothing to do, so it is listed but not counted. */
export const isWaitingForAgent = (item: PendingItem): boolean => item.wake?.state === "waiting";

export function countPendingItems(listed: PendingItem[]): PendingCounts {
  const items = listed.filter((item) => !isWaitingForAgent(item));
  const byType = Object.fromEntries(PENDING_ITEM_TYPES.map((t) => [t, 0])) as Record<PendingItemType, number>;
  const byProject: Record<string, number> = {};
  for (const item of items) {
    byType[item.type] += 1;
    byProject[item.projectUuid] = (byProject[item.projectUuid] ?? 0) + 1;
  }
  return { total: items.length, byType, byProject };
}

interface IdeaRow extends Assignment {
  uuid: string;
  projectUuid: string;
  title: string;
  createdByUuid: string;
  assignedByType: string | null;
  assignedByUuid: string | null;
  status: string;
  elaborationStatus: string | null;
}

// ===== Handler resolution (D2) — shared with the proposal_submitted notification =====

/**
 * The USER handlers of one Proposal — exactly the audience that sees its
 * `proposal_pending` item (never agents, never a broader project audience).
 * Used by the notification listener for `proposal_submitted`. Three small
 * batched queries at most, all scoped by companyUuid.
 */
export async function resolveProposalHandlerUserUuids(companyUuid: string, proposalUuid: string): Promise<string[]> {
  const proposal = await prisma.proposal.findFirst({
    where: { companyUuid, uuid: proposalUuid },
    select: { inputType: true, inputUuids: true },
  });
  if (!proposal) return [];
  const inputs = stringArray(proposal.inputUuids);
  if (inputs.length === 0 || (proposal.inputType !== "idea" && proposal.inputType !== "document")) return [];
  const [ideas, documents] = await Promise.all([
    proposal.inputType === "idea"
      ? prisma.idea.findMany({
          where: { companyUuid, uuid: { in: inputs } },
          select: { uuid: true, createdByUuid: true, assignedByType: true, assignedByUuid: true },
        })
      : Promise.resolve([]),
    proposal.inputType === "document"
      ? prisma.document.findMany({
          where: { companyUuid, uuid: { in: inputs } },
          select: { uuid: true, createdByUuid: true },
        })
      : Promise.resolve([]),
  ]);
  const candidates = new Set<string>();
  for (const i of ideas) {
    candidates.add(i.createdByUuid);
    if (i.assignedByType === "user" && i.assignedByUuid) candidates.add(i.assignedByUuid);
  }
  for (const d of documents) candidates.add(d.createdByUuid);
  if (candidates.size === 0) return [];
  const users = await prisma.user.findMany({
    where: { companyUuid, uuid: { in: [...candidates] } },
    select: { uuid: true },
  });
  const userSet = new Set(users.map((u) => u.uuid));
  const handlers = proposalRequesterUuids(proposal, {
    ideaByUuid: new Map(ideas.map((i) => [i.uuid, i])),
    docCreatorByUuid: new Map(documents.map((d) => [d.uuid, d.createdByUuid])),
    isUserUuid: (uuid) => !!uuid && userSet.has(uuid),
  });
  // Assigner uuids come from assignedByType="user"; still require a real user row.
  return [...handlers].filter((u) => userSet.has(u));
}

// ===== Main entry =====

export async function buildPendingItems(auth: AuthContext, options: BuildPendingOptions = {}): Promise<PendingItem[]> {
  return (await buildList(auth, options)).items;
}

/** One stop with what was decided about it, for the actions on it. */
export interface PendingStop {
  item: PendingItem;
  /** When the agent stopped. A wake that never started moves `item.version`, but not this. */
  stoppedAt: Date;
  agentUuid: string;
  decision: PendingStopDecision | undefined;
  canEdit: boolean;
  /** Not set for an offline agent, which has nothing to wake. */
  target?: WakeTarget;
  facts?: WakeFacts;
}

const STOP_TYPES: readonly PendingItemType[] = PENDING_TYPE_GROUPS.execution;

/** The viewer's own stop, also when a decision hides it. Null when it no longer applies or is another kind of item. */
export async function findPendingStop(auth: AuthContext, itemKey: string, now = new Date()): Promise<PendingStop | null> {
  const type = STOP_TYPES.find((stopType) => itemKey.startsWith(`${stopType}:`));
  if (!type) return null;
  const { stops } = await buildList(auth, { types: [type], now: now.getTime(), stopKey: itemKey });
  return stops.get(itemKey) ?? null;
}

async function openRequestsFor(companyUuid: string, viewer: string, projectSet: ReadonlySet<string>) {
  // Read the admin flag from the database for daily summaries, which run without a session.
  const admin = await prisma.user.findFirst({
    where: { companyUuid, uuid: viewer, ...ACTIVE_APPROVAL_ADMIN },
    select: { uuid: true },
  });
  const candidates = await prisma.approvalRequest.findMany({
    where: {
      companyUuid, status: "open",
      ...(!admin && { addressees: { array_contains: [{ type: "user", uuid: viewer }] } }),
    },
    select: { uuid: true, targetType: true, targetUuid: true, addressees: true },
  });
  const targets = await loadApprovalTargets(companyUuid, candidates);
  const available = candidates.flatMap((request) => {
    const target = targets.get(approvalTargetKey(request));
    return target && !target.unavailable && projectSet.has(target.projectUuid) ? [{ request, target }] : [];
  });
  const recipients = await loadApprovalRecipients(companyUuid, available.map(({ request, target }) => ({
    uuid: request.uuid, addressees: request.addressees, projectUuid: target.projectUuid,
  })));
  const visibleUuids = available
    .filter(({ request }) => recipients.get(request.uuid)?.some((recipient) => recipient.uuid === viewer))
    .map(({ request }) => request.uuid);
  if (!visibleUuids.length) return [];

  // Load the question text and links only for approvals that will appear in this inbox.
  const requests = await prisma.approvalRequest.findMany({
    where: { companyUuid, status: "open", uuid: { in: visibleUuids } },
    select: {
      uuid: true, targetType: true, targetUuid: true, question: true, details: true, options: true,
      recommendedOptionId: true, links: true, createdByUuid: true, createdAt: true, updatedAt: true,
    },
  });
  return requests.flatMap((request) => {
    const target = targets.get(approvalTargetKey(request));
    return target ? [{ request, target }] : [];
  });
}

type PendingList = { items: PendingItem[]; stops: Map<string, PendingStop> };

async function buildList(
  auth: AuthContext,
  /** With `stopKey`, only that stop, whatever was decided about it. */
  options: BuildPendingOptions & { stopKey?: string },
): Promise<PendingList> {
  const none: PendingList = { items: [], stops: new Map() };
  // The pending list is a per-human inbox: handlers are always users.
  if (auth.type !== "user") return none;
  const companyUuid = auth.companyUuid;
  const viewer = auth.actorUuid;
  const now = options.now ?? Date.now();
  const want = new Set<PendingItemType>(options.types ?? PENDING_ITEM_TYPES);
  if (want.size === 0) return none;

  let projects = await accessibleProjectUuids(auth);
  if (options.projectUuids) {
    const filter = new Set(options.projectUuids);
    projects = projects.filter((p) => filter.has(p));
  }
  if (projects.length === 0) return none;
  const projectSet = new Set(projects);
  const inProjects = { in: projects };
  const wantExec = want.has("exec_interrupted") || want.has("exec_failed_turn") || want.has("agent_offline");
  const wantSwarm = want.has("swarm_plan_pending");

  // ---- Phase 1: waiting source rows ----
  const [proposals, tasks, pendingRounds, ownedAgents, allQuestionRounds, approvalRequests, readyPullRequests, swarmRuns] = await Promise.all([
    want.has("proposal_pending")
      ? prisma.proposal.findMany({
          where: { companyUuid, projectUuid: inProjects, status: "pending" },
          select: {
            uuid: true, projectUuid: true, title: true, inputType: true, inputUuids: true,
            documentDrafts: true, taskDrafts: true, createdByUuid: true, createdByType: true, updatedAt: true,
            submittedDesigns: true,
          },
        })
      : Promise.resolve([]),
    want.has("task_to_verify")
      ? prisma.task.findMany({
          where: { companyUuid, projectUuid: inProjects, status: "to_verify" },
          select: {
            uuid: true, projectUuid: true, title: true, proposalUuid: true, ideaUuid: true, isDesign: true,
            createdByUuid: true, assignedByType: true, assignedByUuid: true,
            assigneeType: true, assigneeUuid: true, updatedAt: true,
          },
        })
      : Promise.resolve([]),
    want.has("elaboration_pending")
      ? prisma.questionRound
          .findMany({
            where: { companyUuid, targetType: "idea", status: "pending_answers" },
            select: { targetUuid: true },
          })
          .then((rows) => rows.map((r) => ({ ideaUuid: r.targetUuid })))
      : Promise.resolve([]),
    wantExec || wantSwarm
      ? prisma.agent.findMany({
          where: { companyUuid, ownerUuid: viewer },
          select: { uuid: true, name: true },
        })
      : Promise.resolve([]),
    want.has("questions_pending")
      ? prisma.questionRound.findMany({
          where: {
            companyUuid,
            targetType: { in: [...QUESTION_ITEM_TARGETS] },
            status: "pending_answers",
            // jsonb containment (@>): only rounds that name the viewer, so the scan is
            // bounded by the viewer's own open rounds rather than the company's.
            addressees: { array_contains: [{ type: "user", uuid: viewer }] },
          },
          select: {
            uuid: true, targetType: true, targetUuid: true, roundNumber: true, addressees: true,
            createdByType: true, createdByUuid: true, createdAt: true, updatedAt: true,
          },
        })
      : Promise.resolve([]),
    want.has("approval_requested")
      ? openRequestsFor(companyUuid, viewer, projectSet)
      : Promise.resolve([]),
    want.has("pull_request_ready")
      ? listReadyPullRequests(companyUuid, viewer, projects)
      : Promise.resolve([]),
    wantSwarm
      ? prisma.swarmRun.findMany({
          where: { companyUuid, projectUuid: inProjects, status: "pending_confirmation" },
          select: {
            uuid: true, projectUuid: true, targetType: true, targetUuid: true, rootIdeaUuid: true,
            mainAgentUuid: true, mode: true, goal: true, planVersion: true, createdAt: true, updatedAt: true,
            workers: { select: { uuid: true } },
          },
        })
      : Promise.resolve([]),
  ]);
  // The DB filter already matched the viewer; re-check the JSON shape defensively.
  const questionRounds = allQuestionRounds.filter((r) => addressesUser(r.addressees, viewer));
  const questionTargetUuids = (type: QuestionItemTarget) =>
    [...new Set(questionRounds.filter((r) => r.targetType === type).map((r) => r.targetUuid))];
  const [qTaskUuids, qProposalUuids, qDocumentUuids] = QUESTION_ITEM_TARGETS.map(questionTargetUuids);

  const ownedAgentUuids = ownedAgents.map((a) => a.uuid);
  const hasAgents = ownedAgentUuids.length > 0;
  const taskProposalUuids = [...new Set(tasks.map((t) => t.proposalUuid).filter((u): u is string => !!u))];
  const pendingRoundIdeaUuids = [...new Set(pendingRounds.map((r) => r.ideaUuid))];
  const documentInputUuids = [...new Set(proposals.filter((p) => p.inputType === "document").flatMap((p) => stringArray(p.inputUuids)))];

  // ---- Phase 2: handler inputs + execution sources ----
  const [taskProposals, allRounds, storedRuns, failedSessions, connections, instances, qTasks, qProposals, qDocuments] = await Promise.all([
    taskProposalUuids.length > 0
      ? prisma.proposal.findMany({
          where: { companyUuid, uuid: { in: taskProposalUuids } },
          select: { uuid: true, status: true, inputType: true, inputUuids: true },
        })
      : Promise.resolve([]),
    pendingRoundIdeaUuids.length > 0
      ? prisma.questionRound
          .findMany({
            where: { companyUuid, targetType: "idea", targetUuid: { in: pendingRoundIdeaUuids } },
            select: {
              uuid: true, targetUuid: true, roundNumber: true, status: true,
              createdByType: true, createdByUuid: true, createdAt: true, updatedAt: true,
            },
          })
          .then((rows) => rows.map(({ targetUuid, ...r }) => ({ ...r, ideaUuid: targetUuid })))
      : Promise.resolve([]),
    // Failed turns need these too: a stop whose run is interrupted must not come back as a failed turn.
    hasAgents && (want.has("exec_interrupted") || want.has("exec_failed_turn"))
      ? prisma.daemonExecution.findMany({
          where: { companyUuid, agentUuid: { in: ownedAgentUuids }, status: "interrupted" },
          select: { ...RUN_SELECT, interruptedReason: true },
        })
      : Promise.resolve([]),
    hasAgents && want.has("exec_failed_turn")
      ? prisma.daemonSession.findMany({
          where: {
            companyUuid,
            agentUuid: { in: ownedAgentUuids },
            turns: { some: { wakeError: { not: Prisma.DbNull } } },
          },
          select: {
            ...SESSION_SELECT, uuid: true, title: true,
            turns: {
              // A merged turn never ran, nor did the turn of a wake that wasn't started.
              where: {
                status: { not: "merged" },
                OR: [{ interruptedReason: null }, { interruptedReason: { not: WAKE_NOT_STARTED } }],
              },
              orderBy: { seq: "desc" },
              take: 1,
              select: { ...FAILED_TURN_SELECT, uuid: true, seq: true },
            },
          },
        })
      : Promise.resolve([]),
    hasAgents && want.has("agent_offline")
      ? prisma.daemonConnection.findMany({
          where: { companyUuid, agentUuid: { in: ownedAgentUuids } },
          select: { agentUuid: true, status: true, lastSeenAt: true },
        })
      : Promise.resolve([]),
    hasAgents && want.has("agent_offline")
      ? prisma.agentInstance.findMany({
          where: { companyUuid, agentUuid: { in: ownedAgentUuids } },
          select: { uuid: true, agentUuid: true },
        })
      : Promise.resolve([]),
    qTaskUuids.length > 0
      ? prisma.task.findMany({
          where: { companyUuid, uuid: { in: qTaskUuids } },
          select: { uuid: true, projectUuid: true, title: true },
        })
      : Promise.resolve([]),
    qProposalUuids.length > 0
      ? prisma.proposal.findMany({
          where: { companyUuid, uuid: { in: qProposalUuids } },
          select: { uuid: true, projectUuid: true, title: true },
        })
      : Promise.resolve([]),
    qDocumentUuids.length > 0
      ? prisma.document.findMany({
          where: { companyUuid, uuid: { in: qDocumentUuids } },
          select: { uuid: true, projectUuid: true, title: true },
        })
      : Promise.resolve([]),
  ]);

  const offlineAgents = new Map<string, Date>();
  for (const [agentUuid, agentConnections] of groupBy(connections, (connection) => connection.agentUuid)) {
    const { offlineSince } = connectionAvailability(agentConnections, now);
    if (offlineSince) offlineAgents.set(agentUuid, offlineSince);
  }
  const offlineAgentUuids = [...offlineAgents.keys()];
  const offlineSet = new Set(offlineAgentUuids);
  const instanceToAgent = new Map(instances.filter((i) => offlineSet.has(i.agentUuid)).map((i) => [i.uuid, i.agentUuid]));
  const stalledAssigneeMatch = [
    ...(offlineAgentUuids.length > 0 ? [{ assigneeType: "agent", assigneeUuid: { in: offlineAgentUuids } }] : []),
    ...(instanceToAgent.size > 0 ? [{ assigneeType: "agent_instance", assigneeUuid: { in: [...instanceToAgent.keys()] } }] : []),
  ];

  const latestPendingRounds = latestPendingIdeaRounds(allRounds);

  // Swarm attempts are left out: the sweeper retries them, so nobody waits for them.
  const newestTurns = failedSessions
    .filter((s) => !isSwarmAttemptSession(s.sessionId))
    .filter((s) => s.turns[0] && s.turns[0].wakeError !== null && s.turns[0].wakeError !== undefined)
    .map((session) => ({ ...session.turns[0], session }));

  const decisions = await loadDecisions(companyUuid, [
    ...storedRuns.map((run) => `exec_interrupted:${run.uuid}`),
    ...newestTurns.map((turn) => `exec_failed_turn:${turn.uuid}`),
    ...offlineAgentUuids.map((uuid) => `agent_offline:${uuid}`),
  ]);
  const decisionOn = (key: string, version: Date) => decisions.get(decisionId(key, version.toISOString()));
  const listed = (key: string, version: Date) => options.stopKey
    ? key === options.stopKey
    : !isHidden(decisionOn(key, version), false, new Date(now));

  // The rules read `updatedAt` as the time of the stop. A wake that never started has changed it.
  const interruptedRuns = storedRuns.filter((run) => !isSwarmAttemptSession(run.sessionId)).map((run) => ({
    ...run, version: run.updatedAt,
    updatedAt: runStoppedAt(run, decisionOn(`exec_interrupted:${run.uuid}`, run.updatedAt)),
  }));
  // Turn sessions: keep only those whose LATEST turn carries a wakeError, and
  // whose run isn't interrupted: that run stands for the stop, listed or not.
  const failedTurns = newestTurns
    .filter((turn) => !interruptedRunOf(turn, interruptedRuns))
    .filter((turn) => listed(`exec_failed_turn:${turn.uuid}`, turnStoppedAt(turn)));
  const executions = want.has("exec_interrupted")
    ? interruptedRuns.filter((run) => listed(`exec_interrupted:${run.uuid}`, run.version)) : [];

  // Entities referenced by executions.
  const execTaskUuids = new Set<string>();
  const execProposalUuids = new Set<string>();
  const execDocumentUuids = new Set<string>();
  const ideaUuids = new Set<string>();
  for (const e of executions) {
    if (e.entityType === "task") execTaskUuids.add(e.entityUuid);
    else if (e.entityType === "proposal") execProposalUuids.add(e.entityUuid);
    else if (e.entityType === "document") execDocumentUuids.add(e.entityUuid);
    else if (e.entityType === "idea") ideaUuids.add(e.entityUuid);
    if (e.directIdeaUuid) ideaUuids.add(e.directIdeaUuid);
  }
  for (const { session } of failedTurns) {
    if (session.directIdeaUuid) ideaUuids.add(session.directIdeaUuid);
    const target = conversationTarget(session);
    if (target?.entityType === "task") execTaskUuids.add(target.entityUuid);
    else if (target?.entityType === "proposal") execProposalUuids.add(target.entityUuid);
    else if (target?.entityType === "idea") ideaUuids.add(target.entityUuid);
  }
  for (const p of proposals) if (p.inputType === "idea") for (const u of stringArray(p.inputUuids)) ideaUuids.add(u);
  for (const p of taskProposals) if (p.inputType === "idea") for (const u of stringArray(p.inputUuids)) ideaUuids.add(u);
  const taskProposalDocUuids = taskProposals.filter((p) => p.inputType === "document").flatMap((p) => stringArray(p.inputUuids));
  for (const t of tasks) if (!t.proposalUuid && t.ideaUuid) ideaUuids.add(t.ideaUuid);
  for (const { latest } of latestPendingRounds) ideaUuids.add(latest.ideaUuid);
  for (const r of swarmRuns) ideaUuids.add(r.rootIdeaUuid);
  const docUuids = [...new Set([...documentInputUuids, ...taskProposalDocUuids, ...execDocumentUuids])];
  const dependencyRoots = [...new Set([...tasks.map((t) => t.uuid), ...execTaskUuids])];
  const proposalTaskUuids = tasks.map((t) => t.uuid);
  const assignees = [...tasks.map((t) => ({ type: t.assigneeType, uuid: t.assigneeUuid })), ...readyPullRequests.map((pr) => pr.assignee)];
  const instanceAssignees = [...new Set(assignees.flatMap(({ type, uuid }) => (type === "agent_instance" && uuid) || []))];

  // ---- Phase 3: referenced entities, impact, waitingSince ----
  const [ideas, documents, execTasks, execProposals, dependents, activities, criteria, stalledTasks, stalledIdeas, assigneeInstances, designProposals] = await Promise.all([
    ideaUuids.size > 0
      ? prisma.idea.findMany({
          where: { companyUuid, uuid: { in: [...ideaUuids] } },
          select: {
            uuid: true, projectUuid: true, title: true, createdByUuid: true, assignedByType: true, assignedByUuid: true,
            status: true, elaborationStatus: true, assigneeType: true, assigneeUuid: true, assignedAt: true,
          },
        })
      : Promise.resolve([] as IdeaRow[]),
    docUuids.length > 0
      ? prisma.document.findMany({
          where: { companyUuid, uuid: { in: docUuids } },
          select: { uuid: true, projectUuid: true, title: true, createdByUuid: true },
        })
      : Promise.resolve([]),
    execTaskUuids.size > 0
      ? prisma.task.findMany({
          where: { companyUuid, uuid: { in: [...execTaskUuids] } },
          select: {
            uuid: true, projectUuid: true, title: true, status: true,
            assigneeType: true, assigneeUuid: true, assignedAt: true,
          },
        })
      : Promise.resolve([]),
    execProposalUuids.size > 0
      ? prisma.proposal.findMany({
          where: { companyUuid, uuid: { in: [...execProposalUuids] } },
          select: { uuid: true, projectUuid: true, title: true, status: true },
        })
      : Promise.resolve([]),
    dependencyRoots.length > 0
      ? prisma.taskDependency.findMany({
          where: { dependsOnUuid: { in: dependencyRoots }, task: { companyUuid } },
          select: { taskUuid: true, dependsOnUuid: true, task: { select: { uuid: true, status: true, projectUuid: true, taskSetUuid: true } } },
        })
      : Promise.resolve([]),
    proposals.length > 0 || tasks.length > 0
      ? prisma.activity.findMany({
          where: {
            companyUuid,
            OR: [
              ...(proposals.length > 0
                ? [{ targetType: "proposal", targetUuid: { in: proposals.map((p) => p.uuid) }, action: "submitted" }]
                : []),
              ...(tasks.length > 0
                ? [{ targetType: "task", targetUuid: { in: proposalTaskUuids }, action: { in: ["submitted", "status_changed"] } }]
                : []),
            ],
          },
          orderBy: { createdAt: "desc" },
          select: { targetType: true, targetUuid: true, action: true, value: true, createdAt: true },
        })
      : Promise.resolve([]),
    tasks.length > 0
      ? prisma.acceptanceCriterion.findMany({
          where: { taskUuid: { in: proposalTaskUuids } },
          select: { taskUuid: true, required: true, status: true, devStatus: true },
        })
      : Promise.resolve([]),
    stalledAssigneeMatch.length > 0
      ? prisma.task.findMany({
          where: { companyUuid, projectUuid: inProjects, status: { in: UNFINISHED_TASK_STATUSES }, OR: stalledAssigneeMatch },
          select: { uuid: true, projectUuid: true, assigneeType: true, assigneeUuid: true },
        })
      : Promise.resolve([]),
    stalledAssigneeMatch.length > 0
      ? prisma.idea.findMany({
          where: { companyUuid, projectUuid: inProjects, status: { not: "closed" }, OR: stalledAssigneeMatch },
          select: { uuid: true, projectUuid: true, status: true, elaborationStatus: true, assigneeType: true, assigneeUuid: true },
        })
      : Promise.resolve([]),
    instanceAssignees.length > 0
      ? prisma.agentInstance.findMany({
          where: { companyUuid, uuid: { in: instanceAssignees } },
          select: { uuid: true, agentUuid: true },
        })
      : Promise.resolve([]),
    // Which waiting proposals have a design: only for those the approve window asks for the design check.
    proposals.length > 0 ? proposalsWithDesigns(companyUuid, proposals) : Promise.resolve(new Set<string>()),
  ]);

  const ideaByUuid = new Map(ideas.map((i) => [i.uuid, i]));
  const instanceAgentOf = new Map(assigneeInstances.map((i) => [i.uuid, i.agentUuid]));

  // Dependents not yet finished, per root.
  const dependentsByRoot = new Map<string, string[]>();
  for (const d of dependents) {
    if (RESOLVED_TASK_STATUSES.has(d.task.status)) continue;
    const list = dependentsByRoot.get(d.dependsOnUuid) ?? [];
    list.push(d.taskUuid);
    dependentsByRoot.set(d.dependsOnUuid, list);
  }
  const toVerifyDependents = [...new Set(tasks.flatMap((t) => dependentsByRoot.get(t.uuid) ?? []))];

  // Who might be a user: idea creators, document creators, quick-task creators, actors.
  const maybeUserUuids = new Set<string>();
  for (const i of ideas) maybeUserUuids.add(i.createdByUuid);
  for (const d of documents) maybeUserUuids.add(d.createdByUuid);
  for (const t of tasks) if (!t.proposalUuid && !t.ideaUuid) maybeUserUuids.add(t.createdByUuid);
  const actorAgentUuids = new Set<string>();
  const noteActor = (type: string | null | undefined, uuid: string | null | undefined) => {
    if (!type || !uuid) return;
    if (type === "user") maybeUserUuids.add(uuid);
    else if (type === "agent") actorAgentUuids.add(uuid);
    else if (type === "agent_instance") {
      const agent = instanceAgentOf.get(uuid);
      if (agent) actorAgentUuids.add(agent);
    }
  };
  for (const p of proposals) noteActor(p.createdByType, p.createdByUuid);
  for (const t of tasks) noteActor(t.assigneeType, t.assigneeUuid);
  for (const { latest } of latestPendingRounds) noteActor(latest.createdByType, latest.createdByUuid);
  for (const r of questionRounds) noteActor(r.createdByType, r.createdByUuid);
  for (const { request } of approvalRequests) noteActor("agent", request.createdByUuid);
  for (const { assignee } of readyPullRequests) noteActor(assignee.type, assignee.uuid);
  for (const r of swarmRuns) actorAgentUuids.add(r.mainAgentUuid);
  for (const a of ownedAgents) actorAgentUuids.delete(a.uuid); // names already known

  // Stalled ideas need derived status ≠ done; so do the ideas execution items
  // ran on (an exec item on a delivered Idea is no longer actionable). One
  // batched context load covers both.
  const execTargetIdeaUuids = new Set<string>();
  for (const e of executions) if (e.entityType === "idea") execTargetIdeaUuids.add(e.entityUuid);
  for (const { session } of failedTurns) {
    if (session.directIdeaUuid) execTargetIdeaUuids.add(session.directIdeaUuid);
    const target = conversationTarget(session);
    if (target?.entityType === "idea") execTargetIdeaUuids.add(target.entityUuid);
  }
  const stopItemInstances = [...execTasks, ...ideas]
    .filter((i) => executions.length + failedTurns.length > 0 && i.assigneeType === "agent_instance" && i.assigneeUuid)
    .map((i) => i.assigneeUuid!);
  const contextInputByUuid = new Map<string, { uuid: string; projectUuid: string }>();
  for (const i of stalledIdeas) contextInputByUuid.set(i.uuid, { uuid: i.uuid, projectUuid: i.projectUuid });
  for (const i of ideas) {
    if (execTargetIdeaUuids.has(i.uuid) && i.status !== "closed") contextInputByUuid.set(i.uuid, { uuid: i.uuid, projectUuid: i.projectUuid });
  }
  const stalledIdeaContextsInput = [...contextInputByUuid.values()];

  // ---- Phase 4: identity + dependency closure + idea contexts ----
  const [users, actorAgents, dependentDeps, waitingDependents, ideaContexts, stopInstances] = await Promise.all([
    maybeUserUuids.size > 0
      ? prisma.user.findMany({
          where: { companyUuid, uuid: { in: [...maybeUserUuids] } },
          select: { uuid: true, name: true, email: true },
        })
      : Promise.resolve([]),
    actorAgentUuids.size > 0
      ? prisma.agent.findMany({
          where: { companyUuid, uuid: { in: [...actorAgentUuids] } },
          select: { uuid: true, name: true },
        })
      : Promise.resolve([]),
    toVerifyDependents.length > 0
      ? prisma.taskDependency.findMany({
          where: { taskUuid: { in: toVerifyDependents } },
          select: { taskUuid: true, dependsOnUuid: true, dependsOn: { select: { status: true } } },
        })
      : Promise.resolve([]),
    findWaitingTasks(prisma, companyUuid, dependents.map((d) => d.task)),
    stalledIdeaContextsInput.length > 0
      ? loadIdeaTaskContexts(prisma, companyUuid, stalledIdeaContextsInput)
      : Promise.resolve(new Map()),
    stopItemInstances.length > 0
      ? prisma.agentInstance.findMany({
          where: { companyUuid, uuid: { in: stopItemInstances } },
          select: { uuid: true, agentUuid: true },
        })
      : Promise.resolve([]),
  ]);

  const userName = new Map(users.map((u) => [u.uuid, u.name || u.email || ""]));
  const agentName = new Map<string, string>([
    ...ownedAgents.map((a) => [a.uuid, a.name] as [string, string]),
    ...actorAgents.map((a) => [a.uuid, a.name] as [string, string]),
  ]);
  const isUserUuid = (uuid: string | null | undefined) => !!uuid && userName.has(uuid);

  const actorOf = (type: string | null | undefined, uuid: string | null | undefined): PendingItem["actor"] => {
    if (!type || !uuid) return undefined;
    if (type === "user") return isUserUuid(uuid) ? { type: "user", uuid, name: userName.get(uuid)! } : undefined;
    const agentUuid = type === "agent_instance" ? instanceAgentOf.get(uuid) : type === "agent" ? uuid : undefined;
    if (!agentUuid) return undefined;
    return { type: "agent", uuid: agentUuid, name: agentName.get(agentUuid) ?? "" };
  };

  // D2 requesters.
  const handlerLookups: HandlerLookups = {
    ideaByUuid,
    docCreatorByUuid: new Map(documents.map((d) => [d.uuid, d.createdByUuid])),
    isUserUuid,
  };
  const ideaRequesters = (ideaUuid: string) => ideaRequesterUuids(ideaUuid, handlerLookups);
  const proposalRequesters = (p: { inputType: string; inputUuids: unknown }) => proposalRequesterUuids(p, handlerLookups);

  const submittedAt = submissionTimes(activities);

  // Task unblock impact: dependents whose every OTHER dependency is resolved and whose set doesn't wait.
  const depsOfDependent = new Map<string, Array<{ dependsOnUuid: string; status: string }>>();
  for (const d of dependentDeps) {
    const list = depsOfDependent.get(d.taskUuid) ?? [];
    list.push({ dependsOnUuid: d.dependsOnUuid, status: d.dependsOn.status });
    depsOfDependent.set(d.taskUuid, list);
  }
  const unblockedCount = (taskUuid: string) =>
    (dependentsByRoot.get(taskUuid) ?? []).filter((dep) => !waitingDependents.has(dep) &&
      (depsOfDependent.get(dep) ?? []).every((d) => d.dependsOnUuid === taskUuid || RESOLVED_TASK_STATUSES.has(d.status)),
    ).length;

  // AC summary per task.
  const acByTask = new Map<string, { total: number; passed: number; devPassed: number; requiredUnmet: number }>();
  for (const c of criteria) {
    const s = acByTask.get(c.taskUuid) ?? { total: 0, passed: 0, devPassed: 0, requiredUnmet: 0 };
    s.total += 1;
    if (c.status === "passed") s.passed += 1;
    if (c.devStatus === "passed") s.devPassed += 1;
    if (c.required && c.status !== "passed") s.requiredUnmet += 1;
    acByTask.set(c.taskUuid, s);
  }

  // ---- Build items ----
  type Draft = Omit<PendingItem, "projectName" | "actions" | "category"> & { mutating: PendingActionKind[]; passive: PendingActionKind[];
    stop?: { stoppedAt: Date; agentUuid: string; target?: WakeTarget };
  };
  const drafts: Draft[] = [];

  for (const p of proposals) {
    if (!proposalRequesters(p).has(viewer)) continue;
    const href = proposalHref(p.projectUuid, p.uuid);
    drafts.push({
      key: `proposal_pending:${p.uuid}`,
      type: "proposal_pending",
      projectUuid: p.projectUuid,
      entity: { type: "proposal", uuid: p.uuid, title: p.title, href },
      reason: "pending.reason.proposalPending",
      waitingSince: (submittedAt.get(`proposal:${p.uuid}`) ?? p.updatedAt).toISOString(),
      version: p.updatedAt.toISOString(),
      actor: actorOf(p.createdByType, p.createdByUuid),
      evidence: [
        { label: "pending.evidence.drafts", href },
        ...(p.inputType === "idea"
          ? stringArray(p.inputUuids)
              .map((u) => ideaByUuid.get(u))
              .filter((i): i is IdeaRow => !!i && projectSet.has(i.projectUuid))
              .map((i) => ({ label: "pending.evidence.sourceIdea", href: ideaHref(i.projectUuid, i.uuid) }))
          : []),
      ],
      impact: { tasks: jsonLength(p.taskDrafts), documents: jsonLength(p.documentDrafts) },
      hasDesigns: designProposals.has(p.uuid),
      mutating: ["approve_proposal", "reject_proposal"],
      passive: ["open"],
    });
  }

  const taskProposalByUuid = new Map(taskProposals.map((p) => [p.uuid, p]));
  for (const t of tasks) {
    const handlers = taskVerificationRequesters(t, taskProposalByUuid, handlerLookups);
    if (!handlers?.has(viewer)) continue;
    const href = taskHref(t.projectUuid, t.uuid);
    const ac = acByTask.get(t.uuid) ?? { total: 0, passed: 0, devPassed: 0, requiredUnmet: 0 };
    drafts.push({
      key: `task_to_verify:${t.uuid}`,
      type: "task_to_verify",
      projectUuid: t.projectUuid,
      entity: { type: "task", uuid: t.uuid, title: t.title, href },
      reason: "pending.reason.taskToVerify",
      reasonParams: { acTotal: ac.total, acPassed: ac.passed, acDevPassed: ac.devPassed, acRequiredUnmet: ac.requiredUnmet },
      waitingSince: (submittedAt.get(`task:${t.uuid}`) ?? t.updatedAt).toISOString(),
      version: t.updatedAt.toISOString(),
      actor: actorOf(t.assigneeType, t.assigneeUuid),
      evidence: [
        { label: "pending.evidence.acceptanceCriteria", href },
        ...(t.proposalUuid ? [{ label: "pending.evidence.proposal", href: proposalHref(t.projectUuid, t.proposalUuid) }] : []),
      ],
      impact: { unblockedTasks: unblockedCount(t.uuid) },
      mutating: ["verify_task", "reopen_task"],
      passive: ["open"],
    });
  }

  for (const { latest, unanswered } of latestPendingRounds) {
    const idea = ideaByUuid.get(latest.ideaUuid);
    if (!idea || !projectSet.has(idea.projectUuid)) continue;
    if (!ideaRequesters(idea.uuid).includes(viewer)) continue;
    const href = ideaHref(idea.projectUuid, idea.uuid);
    drafts.push({
      key: `elaboration_pending:${idea.uuid}`,
      type: "elaboration_pending",
      projectUuid: idea.projectUuid,
      entity: { type: "idea", uuid: idea.uuid, title: idea.title, href },
      reason: "pending.reason.elaborationPending",
      reasonParams: { roundNumber: latest.roundNumber },
      waitingSince: latest.createdAt.toISOString(),
      version: latest.updatedAt.toISOString(),
      actor: actorOf(latest.createdByType, latest.createdByUuid),
      evidence: [{ label: "pending.evidence.elaboration", href }],
      impact: { ideaCanProceed: unanswered === 1 },
      mutating: ["answer_elaboration"],
      passive: ["open"],
    });
  }

  // Question rounds on tasks / proposals / documents addressed to the viewer.
  const questionTarget = new Map<string, { projectUuid: string; title: string; href: string }>();
  for (const t of qTasks) questionTarget.set(`task:${t.uuid}`, { projectUuid: t.projectUuid, title: t.title, href: taskHref(t.projectUuid, t.uuid) });
  for (const p of qProposals) questionTarget.set(`proposal:${p.uuid}`, { projectUuid: p.projectUuid, title: p.title, href: proposalHref(p.projectUuid, p.uuid) });
  for (const d of qDocuments) questionTarget.set(`document:${d.uuid}`, { projectUuid: d.projectUuid, title: d.title, href: documentHref(d.projectUuid, d.uuid) });
  for (const r of questionRounds) {
    const target = questionTarget.get(`${r.targetType}:${r.targetUuid}`);
    if (!target || !projectSet.has(target.projectUuid)) continue;
    const blocksSubmission = r.targetType === "task" || r.targetType === "proposal";
    drafts.push({
      key: `questions_pending:${r.uuid}`,
      type: "questions_pending",
      projectUuid: target.projectUuid,
      entity: { type: r.targetType as QuestionItemTarget, uuid: r.targetUuid, title: target.title, href: target.href },
      reason: "pending.reason.questionsPending",
      reasonParams: { roundNumber: r.roundNumber, targetType: r.targetType },
      waitingSince: r.createdAt.toISOString(),
      version: r.updatedAt.toISOString(),
      actor: actorOf(r.createdByType, r.createdByUuid),
      evidence: [{ label: "pending.evidence.questions", href: target.href }],
      impact: blocksSubmission ? { stalledItems: 1 } : {},
      mutating: [],
      passive: ["open"],
    });
  }

  for (const { request: r, target } of approvalRequests) {
    const type = r.targetType as ApprovalTargetType;
    const href = itemHrefs[type](target.projectUuid, r.targetUuid);
    drafts.push({
      key: `approval_requested:${r.uuid}`,
      type: "approval_requested",
      projectUuid: target.projectUuid,
      entity: { type, uuid: r.targetUuid, title: target.title, href },
      reason: "pending.reason.approvalRequested",
      reasonParams: { question: r.question },
      waitingSince: r.createdAt.toISOString(),
      version: r.updatedAt.toISOString(),
      actor: actorOf("agent", r.createdByUuid),
      evidence: [],
      impact: {},
      request: {
        uuid: r.uuid, question: r.question, details: r.details, recommendedOptionId: r.recommendedOptionId,
        options: (r.options ?? []) as unknown as ApprovalOption[],
        links: (r.links ?? []) as unknown as ApprovalLink[],
      },
      mutating: [],
      // Not `mutating`: an addressee may answer with view-only access.
      passive: ["answer_request", "open"],
    });
  }

  for (const pr of readyPullRequests) {
    const { branchUuid, sha, number, repository, host, url, projectUuid, target, taskCount, assignee } = pr;
    drafts.push({
      key: `${PULL_REQUEST_KEY}${branchUuid}`,
      type: "pull_request_ready",
      projectUuid,
      entity: { ...target, href: itemHrefs[target.type](projectUuid, target.uuid) },
      reason: pr.isApprovedOnHost ? "pending.reason.pullRequestApproved" : "pending.reason.pullRequestReviewed",
      reasonParams: { number, repo: repository, host },
      waitingSince: pr.since.toISOString(),
      version: sha,
      actor: actorOf(assignee.type, assignee.uuid),
      evidence: [],
      impact: taskCount ? { tasks: taskCount } : {},
      pullRequest: { number, repository, url },
      mutating: [],
      // Not `mutating`: hiding it changes only the person's own list.
      passive: ["open", "dismiss"],
    });
  }

  // Agent-proposed swarm plans (pending_confirmation). The item links to the root
  // Idea, whose drawer lists the run; confirm / cancel run through pending actions.
  const ownedAgentSet = new Set(ownedAgentUuids);
  for (const r of swarmRuns) {
    const idea = ideaByUuid.get(r.rootIdeaUuid);
    if (!idea || !projectSet.has(idea.projectUuid)) continue;
    if (!ownedAgentSet.has(r.mainAgentUuid) && !ideaRequesters(idea.uuid).includes(viewer)) continue;
    const href = ideaHref(idea.projectUuid, idea.uuid);
    const name = agentName.get(r.mainAgentUuid) ?? "";
    drafts.push({
      key: `swarm_plan_pending:${r.uuid}`,
      type: "swarm_plan_pending",
      projectUuid: r.projectUuid,
      entity: { type: "idea", uuid: idea.uuid, title: idea.title, href },
      reason: "pending.reason.swarmPlanPending",
      reasonParams: { agentName: name, mode: r.mode, workers: r.workers.length, goal: r.goal },
      waitingSince: r.createdAt.toISOString(),
      version: String(r.planVersion),
      actor: { type: "agent", uuid: r.mainAgentUuid, name },
      evidence: [{ label: "pending.evidence.swarmPlan", href }],
      impact: { workers: r.workers.length },
      mutating: ["confirm_swarm_plan", "cancel_swarm_plan"],
      passive: ["open"],
      swarmRun: { uuid: r.uuid, planVersion: r.planVersion, mode: r.mode, goal: r.goal },
    });
  }

  // Execution entity resolution (task / idea / proposal; document → its direct idea).
  const execEntity = new Map<string, { type: "task" | "idea" | "proposal"; uuid: string; projectUuid: string; title: string; href: string }>();
  for (const t of execTasks) execEntity.set(`task:${t.uuid}`, { type: "task", uuid: t.uuid, projectUuid: t.projectUuid, title: t.title, href: taskHref(t.projectUuid, t.uuid) });
  for (const p of execProposals) execEntity.set(`proposal:${p.uuid}`, { type: "proposal", uuid: p.uuid, projectUuid: p.projectUuid, title: p.title, href: proposalHref(p.projectUuid, p.uuid) });
  for (const i of ideas) execEntity.set(`idea:${i.uuid}`, { type: "idea", uuid: i.uuid, projectUuid: i.projectUuid, title: i.title, href: ideaHref(i.projectUuid, i.uuid) });

  // Reconcile with the target's business lifecycle: an interrupted execution or
  // failed turn stops being actionable once its target is finished. Task →
  // done/closed; Proposal → past draft/pending; Idea → closed or derivedStatus
  // done (status=elaborated alone is NOT terminal — delivery is still ahead).
  // Documents have no lifecycle, so their items stay until resumed.
  const execTaskStatus = new Map(execTasks.map((t) => [t.uuid, t.status]));
  const execProposalStatus = new Map(execProposals.map((p) => [p.uuid, p.status]));
  const ideaIsTerminal = (uuid: string) => isFinishedGateTarget("idea", undefined, ideaByUuid.get(uuid), ideaContexts.get(uuid));
  const execTargetIsTerminal = (entityType: string, entityUuid: string): boolean =>
    isFinishedGateTarget(entityType, entityType === "task" ? execTaskStatus.get(entityUuid) : execProposalStatus.get(entityUuid),
      ideaByUuid.get(entityUuid), ideaContexts.get(entityUuid));

  // Given to someone else after the stop. Only tasks and ideas have an assignee.
  const execTaskByUuid = new Map(execTasks.map((t) => [t.uuid, t]));
  const agentOfInstance = new Map(stopInstances.map((i) => [i.uuid, i.agentUuid]));
  const givenAway = (entityType: string, entityUuid: string, agentUuid: string, stop: Date): boolean => {
    const item = entityType === "task" ? execTaskByUuid.get(entityUuid)
      : entityType === "idea" ? ideaByUuid.get(entityUuid) : undefined;
    return isGivenAway(item, agentUuid, stop, agentOfInstance);
  };

  // Finished and given away items leave before the query for newer work, which reads back to the oldest stop.
  const stoppedRuns = executions.filter((e) =>
    !execTargetIsTerminal(e.entityType, e.entityUuid) && !givenAway(e.entityType, e.entityUuid, e.agentUuid, e.updatedAt));
  const stoppedTurns = failedTurns.filter((turn) => {
    const { session } = turn;
    // Ad-hoc sessions have no idea → no project to scope access by; skipped.
    if (!session.directIdeaUuid || !projectSet.has(ideaByUuid.get(session.directIdeaUuid)?.projectUuid ?? "")) return false;
    if (ideaIsTerminal(session.directIdeaUuid)) return false;
    const target = conversationTarget(session);
    return !target || (!execTargetIsTerminal(target.entityType, target.entityUuid)
      && !givenAway(target.entityType, target.entityUuid, session.agentUuid, turnStoppedAt(turn)));
  });
  const stops = [...stoppedRuns.map((e) => e.updatedAt), ...stoppedTurns.map(turnStoppedAt)];
  const ideaTurns = stoppedTurns.filter(({ session }) => conversationTarget(session)?.kind === "idea");
  const [laterRuns, continuedIdeaSessions, wokenTurns] = await Promise.all([
    stops.length > 0
      ? prisma.daemonExecution.findMany({
          where: {
            companyUuid,
            agentUuid: { in: ownedAgentUuids },
            updatedAt: { gt: new Date(Math.min(...stops.map((at) => at.getTime()))) },
            OR: [
              { entityUuid: { in: [
                ...stoppedRuns.map((e) => e.entityUuid),
                ...stoppedTurns.flatMap(({ session }) => conversationTarget(session)?.entityUuid ?? []),
              ] } },
              { directIdeaUuid: { in: ideaTurns.map(({ session }) => session.sessionId) } },
              { uuid: { in: stoppedTurns.flatMap((turn) => turn.executionUuid ?? []) } },
            ],
          },
          select: RUN_SELECT,
        })
      : Promise.resolve([] as AgentRun[]),
    ideaTurns.length > 0
      ? prisma.daemonSession.findMany({
          where: {
            companyUuid,
            OR: ideaTurns.map((failed) => {
              const { agentUuid, sessionId } = failed.session;
              const stop = turnStoppedAt(failed);
              // A wake that the agent hasn't taken up is no work yet: it would cancel a wake kept for this conversation.
              const newer = [
                { startedAt: { gt: stop } }, { status: "pending", trigger: { not: "resume" }, createdAt: { gt: stop } },
              ];
              return { agentUuid, directIdeaUuid: sessionId, turns: { some: { uuid: { not: failed.uuid }, OR: newer } } };
            }),
          },
          select: { agentUuid: true, directIdeaUuid: true },
        })
      : Promise.resolve([]),
    // The same holds for the run of such a wake, which is `running` from the moment the wake is sent.
    ideaTurns.length > 0
      ? prisma.daemonSessionTurn.findMany({
          where: {
            status: "pending", trigger: "resume", executionUuid: { not: null },
            session: { companyUuid, directIdeaUuid: { in: ideaTurns.map(({ session }) => session.sessionId) } },
          },
          select: { executionUuid: true },
        })
      : Promise.resolve([]),
  ]);
  const continuedIdeas = new Set(continuedIdeaSessions.map((s) => `${s.agentUuid}:${s.directIdeaUuid}`));
  const wokenRuns = new Set(wokenTurns.flatMap((turn) => turn.executionUuid ?? []));

  const openRuns: typeof executions = [];
  for (const e of stoppedRuns) {
    if (laterRuns.some((run) => runContinuesRun(run, e))) continue;
    const entity = execEntity.get(`${e.entityType}:${e.entityUuid}`)
      ?? (e.directIdeaUuid ? execEntity.get(`idea:${e.directIdeaUuid}`) : undefined);
    if (!entity || !projectSet.has(entity.projectUuid)) continue;
    const sessionIdea = e.directIdeaUuid ? ideaByUuid.get(e.directIdeaUuid) : undefined;
    const sessionHref = sessionIdea ? ideaHref(sessionIdea.projectUuid, sessionIdea.uuid) : undefined;
    openRuns.push(e);
    drafts.push({
      key: `exec_interrupted:${e.uuid}`,
      type: "exec_interrupted",
      projectUuid: entity.projectUuid,
      entity: { type: entity.type, uuid: entity.uuid, title: entity.title, href: entity.href },
      reason: "pending.reason.execInterrupted",
      reasonParams: { interruptedReason: e.interruptedReason ?? "unknown", agentName: agentName.get(e.agentUuid) ?? "" },
      waitingSince: e.updatedAt.toISOString(),
      version: e.version.toISOString(),
      actor: { type: "agent", uuid: e.agentUuid, name: agentName.get(e.agentUuid) ?? "" },
      evidence: [
        { label: "pending.evidence.execution", href: entity.href },
        ...(sessionHref ? [{ label: "pending.evidence.session", href: sessionHref }] : []),
      ],
      impact: { stalledItems: 1 + (entity.type === "task" ? (dependentsByRoot.get(entity.uuid)?.length ?? 0) : 0) },
      mutating: ["wake"],
      passive: [...(sessionHref ? ["open_session"] as const : []), "open", "dismiss"],
      stop: { stoppedAt: e.updatedAt, agentUuid: e.agentUuid, target: runWakeTarget(e) },
    });
  }

  for (const turn of stoppedTurns) {
    const { session } = turn;
    const idea = ideaByUuid.get(session.directIdeaUuid!)!;
    const href = ideaHref(idea.projectUuid, idea.uuid);
    const at = turnStoppedAt(turn);
    const target = conversationTarget(session);
    if (laterRuns.some((run) => runContinuesTurn(run, turn, wokenRuns))) continue;
    if (target?.kind === "idea" && continuedIdeas.has(`${session.agentUuid}:${target.entityUuid}`)) continue;
    const errorText = wakeErrorText(turn.wakeError);
    drafts.push({
      key: `exec_failed_turn:${turn.uuid}`,
      type: "exec_failed_turn",
      projectUuid: idea.projectUuid,
      entity: { type: "idea", uuid: idea.uuid, title: session.title || idea.title, href },
      reason: "pending.reason.execFailedTurn",
      reasonParams: {
        agentName: agentName.get(session.agentUuid) ?? "",
        ...(errorText ? { errorText } : {}),
      },
      waitingSince: at.toISOString(),
      version: at.toISOString(),
      actor: { type: "agent", uuid: session.agentUuid, name: agentName.get(session.agentUuid) ?? "" },
      evidence: [{ label: "pending.evidence.session", href }],
      impact: { stalledItems: 1 },
      mutating: ["wake"],
      passive: ["open_session", "open", "dismiss"],
      stop: { stoppedAt: at, agentUuid: session.agentUuid, target: turnWakeTarget(turn) },
    });
  }

  if (offlineAgentUuids.length > 0) {
    const agentOfAssignee = (type: string | null, uuid: string | null) =>
      type === "agent" ? uuid : type === "agent_instance" && uuid ? instanceToAgent.get(uuid) ?? null : null;
    const stalledByAgent = new Map<string, Map<string, number>>();
    const bump = (agentUuid: string | null | undefined, projectUuid: string) => {
      if (!agentUuid || !offlineSet.has(agentUuid)) return;
      const byProject = stalledByAgent.get(agentUuid) ?? new Map<string, number>();
      byProject.set(projectUuid, (byProject.get(projectUuid) ?? 0) + 1);
      stalledByAgent.set(agentUuid, byProject);
    };
    for (const t of stalledTasks) bump(agentOfAssignee(t.assigneeType, t.assigneeUuid), t.projectUuid);
    for (const i of stalledIdeas) {
      if (computeIdeaDerivedStatus(i, ideaContexts.get(i.uuid)).derivedStatus === "done") continue;
      bump(agentOfAssignee(i.assigneeType, i.assigneeUuid), i.projectUuid);
    }
    for (const [agentUuid, byProject] of stalledByAgent) {
      const stoppedAt = offlineAgents.get(agentUuid)!;
      if (!listed(`agent_offline:${agentUuid}`, stoppedAt)) continue;
      // One item per agent, anchored on the project holding most of its stalled work.
      let anchor = "";
      let best = -1;
      let total = 0;
      for (const [projectUuid, n] of byProject) {
        total += n;
        if (n > best) {
          best = n;
          anchor = projectUuid;
        }
      }
      const lastSeen = stoppedAt.toISOString();
      const name = agentName.get(agentUuid) ?? "";
      drafts.push({
        key: `agent_offline:${agentUuid}`,
        type: "agent_offline",
        projectUuid: anchor,
        entity: { type: "agent", uuid: agentUuid, title: name, href: AGENT_HREF },
        reason: "pending.reason.agentOffline",
        reasonParams: { agentName: name, stalledItems: total },
        waitingSince: lastSeen,
        version: lastSeen,
        actor: { type: "agent", uuid: agentUuid, name },
        evidence: [{ label: "pending.evidence.agent", href: AGENT_HREF }],
        impact: { stalledItems: total },
        mutating: [],
        passive: ["open", "dismiss"],
        stop: { stoppedAt, agentUuid },
      });
    }
  }

  if (drafts.length === 0) return none;

  // ---- Phase 5: project names, editor gating (D5b), error texts, wakes ----
  const itemProjects = [...new Set(drafts.map((d) => d.projectUuid))];
  const mutatingProjects = [...new Set(drafts.filter((d) => d.mutating.length > 0).map((d) => d.projectUuid))];
  const crashedRuns = openRuns.filter((run) => run.interruptedReason !== "user");
  const wakeTargets = new Map(drafts.flatMap(({ key, stop }) => stop?.target ? [[key, stop.target] as const] : []));
  const [projectRows, editorFlags, crashTurns, wakeFacts] = await Promise.all([
    prisma.project.findMany({
      where: { companyUuid, uuid: { in: itemProjects } },
      select: { uuid: true, name: true },
    }),
    Promise.all(
      mutatingProjects.map(async (p) => {
        const { project, level } = await getProjectAccess(auth, p);
        return [p, !!project && levelAtLeast(level, "editor")] as const;
      }),
    ),
    crashedRuns.length > 0
      ? prisma.daemonSessionTurn.findMany({
          where: {
            wakeError: { not: Prisma.DbNull },
            session: { companyUuid, agentUuid: { in: ownedAgentUuids } },
            OR: crashedRuns.map((run) => {
              const sameStop = {
                gte: new Date(run.updatedAt.getTime() - SAME_STOP_WINDOW_MS),
                lte: new Date(run.updatedAt.getTime() + SAME_STOP_WINDOW_MS),
              };
              return { AND: [
                { OR: [{ endedAt: sameStop }, { endedAt: null, createdAt: sameStop }] },
                { OR: [{ executionUuid: run.uuid }, { executionUuid: null, session: { agentUuid: run.agentUuid } }] },
              ] };
            }),
          },
          select: { ...FAILED_TURN_SELECT, session: { select: SESSION_SELECT } },
        })
      : Promise.resolve([]),
    loadWakeFacts(companyUuid, wakeTargets, new Date(now)),
  ]);
  const errorTextByKey = new Map<string, string>(crashedRuns.flatMap((run) => {
    const text = runErrorText(run, crashTurns, interruptedRuns);
    return text ? [[`exec_interrupted:${run.uuid}`, text]] : [];
  }));
  const projectName = new Map(projectRows.map((p) => [p.uuid, p.name]));
  const canEdit = new Map(editorFlags);

  const items: PendingItem[] = [];
  const found: PendingList["stops"] = new Map();
  for (const { mutating, passive, stop, ...rest } of drafts) {
    const decision = stop && decisions.get(decisionId(rest.key, rest.version));
    const facts = wakeFacts.get(rest.key);
    if (!options.stopKey && isHidden(decision, facts?.online ?? false, new Date(now))) continue;
    const wake = facts && wakeView(decision, facts);
    const wakeActions: PendingActionKind[] = wake?.state === "waiting" ? ["cancel_wake"] : wake?.unavailableReason ? [] : mutating;
    const editable = canEdit.get(rest.projectUuid) ?? false;
    const errorText = errorTextByKey.get(rest.key);
    const item: PendingItem = {
      ...rest,
      ...(errorText ? { reasonParams: { ...rest.reasonParams, errorText } } : {}),
      category: CATEGORY[rest.type],
      projectName: projectName.get(rest.projectUuid) ?? "",
      actions: [...(editable ? wakeActions : []), ...passive],
      ...(wake ? { wake } : {}),
    };
    items.push(item);
    if (stop) found.set(rest.key, { item, ...stop, decision, canEdit: editable, facts });
  }

  return { items: sortPendingItems(items), stops: found };
}

function wakeView(decision: PendingStopDecision | undefined, facts: WakeFacts): PendingWake {
  const state = decision?.wakeState === "waiting" || decision?.wakeState === "failed" ? decision.wakeState : null;
  return {
    state,
    wakeAt: state === "waiting" ? decision?.wakeAt?.toISOString() ?? null : null,
    limitResetsAt: facts.limitResetsAt?.toISOString() ?? null,
    error: state === "failed" ? decision?.lastError ?? null : null,
    unavailableReason: facts.unavailableReason,
  };
}

/** List + counts — the GET /api/pending payload. */
export async function getPendingActions(
  auth: AuthContext,
  options: BuildPendingOptions = {},
): Promise<{ items: PendingItem[]; counts: PendingCounts }> {
  const items = await buildPendingItems(auth, options);
  return { items, counts: countPendingItems(items) };
}
