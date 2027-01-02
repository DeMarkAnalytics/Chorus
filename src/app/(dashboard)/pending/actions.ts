"use server";

// Inline actions for the global Pending page (openspec add-pending-actions-view D6).
//
// Every mutating action takes the `expectedVersion` the viewer saw (the source
// row's `updatedAt` ISO string from PendingItem.version). It re-reads the row and
// refuses with `code: "stale"` — changing nothing — when the row is gone, has
// left its waiting status, or was updated since. Otherwise it delegates to the
// EXISTING detail-page action so editor-role checks, the acceptance-criteria
// gate, activity logging, notifications and wakes stay identical.

import { getServerAuthContext } from "@/lib/auth-server";
import type { UserAuthContext } from "@/types/auth";
import { getProposalByUuid, type DocumentDraft, type TaskDraft } from "@/services/proposal.service";
import type { DesignCheck, DesignCheckSummary, ShownDesigns } from "@/services/design-plugins/design-check.service";
import { getTaskByUuid, listAcceptanceCriteriaStatus, type TaskBlocker } from "@/services/task.service";
import { denyUnlessEntityAccess } from "@/lib/project-access-action";
import {
  cancelStopWake, dismissStop, requestStopWake, undoDismissStop, type StopRefusal, type StopResult, type WakeResult,
} from "@/services/pending-wake.service";
import { hidePullRequest, PULL_REQUEST_KEY, showPullRequestAgain } from "@/services/pull-request-pending.service";
import {
  approveProposalAction,
  rejectProposalAction,
} from "@/app/(dashboard)/projects/[uuid]/proposals/[proposalUuid]/actions";
import {
  sendTaskBackFromPendingAction,
  verifyTaskAction,
} from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { createCommentAction } from "@/app/(dashboard)/projects/comment-actions";
import { cancelRun, confirmPlan, getRun, SwarmError } from "@/services/swarm-run.service";
import { SWARM_ENABLED } from "@/lib/swarm-enabled";
import {
  toApprovalScope,
  toAcceptanceScope,
  type ApprovalScopeData,
  type AcceptanceScopeData,
} from "@/lib/approval-scope";

export type PendingActionResult =
  | { success: true; warning?: "noteFailed"; needsAssignee?: true; openItemsPreserved?: true }
  | {
    success: false; code?: "stale"; error?: string; blockers?: TaskBlocker[]; swarmCode?: string;
    /** An approval refused because of its designs: what the design check finds now. */
    designCheck?: DesignCheck | DesignCheckSummary;
  };

const STALE: PendingActionResult = { success: false, code: "stale" };

type GuardResult = { ok: true } | { ok: false; result: PendingActionResult };

async function guardProposal(proposalUuid: string, expectedVersion: string): Promise<GuardResult> {
  const auth = await getServerAuthContext();
  if (!auth) return { ok: false, result: { success: false, error: "Unauthorized" } };
  // Hidden entities are refused before the version compare (no stale oracle).
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "viewer");
  if (denied) return { ok: false, result: denied };
  const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
  if (!proposal || proposal.status !== "pending" || proposal.updatedAt.toISOString() !== expectedVersion) {
    return { ok: false, result: STALE };
  }
  return { ok: true };
}

async function guardTask(taskUuid: string, expectedVersion: string): Promise<GuardResult> {
  const auth = await getServerAuthContext();
  if (!auth) return { ok: false, result: { success: false, error: "Unauthorized" } };
  // Hidden entities are refused before the version compare (no stale oracle).
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "viewer");
  if (denied) return { ok: false, result: denied };
  const task = await getTaskByUuid(auth.companyUuid, taskUuid);
  if (!task || task.status !== "to_verify" || task.updatedAt.toISOString() !== expectedVersion) {
    return { ok: false, result: STALE };
  }
  return { ok: true };
}

function normalize(result: { success: boolean; error?: string; blockers?: TaskBlocker[] }): PendingActionResult {
  if (result.success) return { success: true };
  return { success: false, error: result.error, ...(result.blockers && { blockers: result.blockers }) };
}

export async function approveProposalFromPending(
  proposalUuid: string,
  expectedVersion: string,
  note?: string,
  designs?: ShownDesigns,
): Promise<PendingActionResult> {
  const guard = await guardProposal(proposalUuid, expectedVersion);
  if (!guard.ok) return guard.result;
  const result = await approveProposalAction(proposalUuid, note?.trim() || undefined, ...(designs === undefined ? [] : [designs]));
  // The proposal was rejected and submitted again, or decided, while its designs were checked.
  if ("conflict" in result) return STALE;
  if ("designCheck" in result) return { success: false, error: result.error, designCheck: result.designCheck };
  return normalize(result);
}

export async function rejectProposalFromPending(
  proposalUuid: string,
  expectedVersion: string,
  note?: string,
): Promise<PendingActionResult> {
  const guard = await guardProposal(proposalUuid, expectedVersion);
  if (!guard.ok) return guard.result;
  return normalize(await rejectProposalAction(proposalUuid, note?.trim() || undefined));
}

export async function verifyTaskFromPending(
  taskUuid: string,
  expectedVersion: string,
): Promise<PendingActionResult> {
  const guard = await guardTask(taskUuid, expectedVersion);
  if (!guard.ok) return guard.result;
  return normalize(await verifyTaskAction(taskUuid));
}

export async function reopenTaskFromPending(
  taskUuid: string,
  expectedVersion: string,
  note?: string,
): Promise<PendingActionResult> {
  const guard = await guardTask(taskUuid, expectedVersion);
  if (!guard.ok) return guard.result;
  const result = await sendTaskBackFromPendingAction(taskUuid, expectedVersion);
  if (!result.success) return "code" in result && result.code === "stale" ? STALE : normalize(result);
  const reopened: Extract<PendingActionResult, { success: true }> = { success: true };
  if ("needsAssignee" in result && result.needsAssignee) reopened.needsAssignee = true;
  if ("openItemsPreserved" in result && result.openItemsPreserved) reopened.openItemsPreserved = true;
  const trimmed = note?.trim();
  if (trimmed) {
    // Posted after the status change succeeds, through the regular comment path.
    const comment = await createCommentAction("task", taskUuid, trimmed);
    if (!comment.success) return { ...reopened, warning: "noteFailed" };
  }
  return reopened;
}

// ===== Stopped agents: wake and dismiss =====

type Wake = Extract<WakeResult, { ok: true }>["wake"];
/** Why a stop action did nothing. The page has the text for each. */
export type StopRefusalCode = StopRefusal | "unauthorized";
export type StopActionResult = { success: true } | { success: false; code: StopRefusalCode };
export type WakeActionResult = { success: true; wake: Wake } | { success: false; code: StopRefusalCode };

/** Runs an action on the viewer's own stop. The service refuses every other item. */
async function onStop<T extends StopResult | WakeResult>(
  action: (auth: UserAuthContext, itemKey: string, version: string) => Promise<T>, itemKey: string, expectedVersion: string,
): Promise<T | { ok: false; reason: StopRefusalCode }> {
  const auth = await getServerAuthContext();
  if (auth?.type !== "user") return { ok: false, reason: "unauthorized" };
  if (typeof itemKey !== "string" || typeof expectedVersion !== "string") return { ok: false, reason: "stale" };
  return action(auth, itemKey, expectedVersion);
}

async function stopAction(
  action: (auth: UserAuthContext, itemKey: string, version: string) => Promise<StopResult>, itemKey: string, expectedVersion: string,
): Promise<StopActionResult> {
  const result = await onStop(action, itemKey, expectedVersion);
  return result.ok ? { success: true } : { success: false, code: result.reason };
}

/** Wakes the agent now, or keeps the wake until it can be sent. `wake` says which. */
export async function wakeFromPending(itemKey: string, expectedVersion: string): Promise<WakeActionResult> {
  const result = await onStop(requestStopWake, itemKey, expectedVersion);
  return result.ok ? { success: true, wake: result.wake } : { success: false, code: result.reason };
}

export async function cancelWakeFromPending(itemKey: string, expectedVersion: string): Promise<StopActionResult> {
  return stopAction(cancelStopWake, itemKey, expectedVersion);
}

const isPullRequest = (itemKey: unknown) => typeof itemKey === "string" && itemKey.startsWith(PULL_REQUEST_KEY);

/** Hides a stopped agent, or a pull request that can be merged ("Not now"). */
export async function dismissFromPending(itemKey: string, expectedVersion: string): Promise<StopActionResult> {
  return stopAction(isPullRequest(itemKey) ? hidePullRequest : dismissStop, itemKey, expectedVersion);
}

export async function undoDismissFromPending(itemKey: string, expectedVersion: string): Promise<StopActionResult> {
  return stopAction(isPullRequest(itemKey) ? showPullRequestAgain : undoDismissStop, itemKey, expectedVersion);
}

// ===== Swarm plan cards (add-swarm-run-single-agent §4) =====
//
// `expectedVersion` is the plan version the viewer saw (PendingItem.version). Confirm
// goes through the same `confirmPlan` path as the plan-card dialog — start-time
// re-check (operator write access, actionable target, planVersion) and the
// idempotency key — so a stale card or a double click never starts twice.

const SWARM_STALE_CODES = new Set(["stale_plan_version", "invalid_transition", "not_found"]);

function swarmFailure(error: unknown): PendingActionResult {
  if (error instanceof SwarmError) {
    if (SWARM_STALE_CODES.has(error.swarmCode)) return STALE;
    // The code only: the client shows its translated label (the message is English).
    return { success: false, swarmCode: error.swarmCode };
  }
  throw error;
}

async function guardSwarmRun(runUuid: string, expectedVersion: string) {
  if (!SWARM_ENABLED) return { ok: false as const, result: STALE };
  const auth = await getServerAuthContext();
  if (!auth) return { ok: false as const, result: { success: false, swarmCode: "unauthorized" } as PendingActionResult };
  try {
    const run = await getRun(auth, runUuid);
    if (run.status !== "pending_confirmation" || String(run.planVersion) !== expectedVersion) {
      return { ok: false as const, result: STALE };
    }
    return { ok: true as const, auth, planVersion: run.planVersion };
  } catch (error) {
    return { ok: false as const, result: swarmFailure(error) };
  }
}

export async function confirmSwarmPlanFromPending(
  runUuid: string,
  expectedVersion: string,
  idempotencyKey: string,
): Promise<PendingActionResult> {
  const guard = await guardSwarmRun(runUuid, expectedVersion);
  if (!guard.ok) return guard.result;
  try {
    // A target that stopped being actionable cancels the run and throws
    // target_not_actionable — surfaced verbatim below.
    await confirmPlan(guard.auth, runUuid, { planVersion: guard.planVersion, idempotencyKey });
    return { success: true };
  } catch (error) {
    return swarmFailure(error);
  }
}

export async function cancelSwarmPlanFromPending(
  runUuid: string,
  expectedVersion: string,
): Promise<PendingActionResult> {
  const guard = await guardSwarmRun(runUuid, expectedVersion);
  if (!guard.ok) return guard.result;
  try {
    await cancelRun(guard.auth, runUuid, { reason: "cancelled_from_pending" });
    return { success: true };
  } catch (error) {
    return swarmFailure(error);
  }
}

// ===== Scope loaders for the confirm dialog (D7) — read-only, viewer access =====

export async function getProposalScopeAction(
  proposalUuid: string,
): Promise<{ success: true; data: ApprovalScopeData } | { success: false; error: string }> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "viewer");
  if (denied) return denied;
  const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
  if (!proposal) return { success: false, error: "Proposal not found" };
  return {
    success: true,
    data: toApprovalScope(
      proposal.documentDrafts as DocumentDraft[] | null,
      proposal.taskDrafts as TaskDraft[] | null,
      proposal.updatedAt,
    ),
  };
}

export async function getTaskAcceptanceScopeAction(
  taskUuid: string,
): Promise<{ success: true; data: AcceptanceScopeData } | { success: false; error: string }> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "viewer");
  if (denied) return denied;
  const task = await getTaskByUuid(auth.companyUuid, taskUuid);
  if (!task) return { success: false, error: "Task not found" };
  const rows = await listAcceptanceCriteriaStatus(taskUuid);
  return { success: true, data: toAcceptanceScope(rows) };
}
