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
import { getTaskByUuid, listAcceptanceCriteriaStatus, type TaskBlocker } from "@/services/task.service";
import { denyUnlessEntityAccess } from "@/lib/project-access-action";
import {
  cancelStopWake, dismissStop, requestStopWake, undoDismissStop, type StopRefusal, type StopResult, type WakeResult,
} from "@/services/pending-wake.service";
import {
  approveProposalAction,
  rejectProposalAction,
} from "@/app/(dashboard)/projects/[uuid]/proposals/[proposalUuid]/actions";
import {
  verifyTaskAction,
  updateTaskStatusAction,
} from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { createCommentAction } from "@/app/(dashboard)/projects/comment-actions";
import {
  toApprovalScope,
  toAcceptanceScope,
  type ApprovalScopeData,
  type AcceptanceScopeData,
} from "@/lib/approval-scope";

export type PendingActionResult =
  | { success: true; warning?: "noteFailed"; needsAssignee?: true; openItemsPreserved?: true }
  | { success: false; code?: "stale"; error?: string; blockers?: TaskBlocker[] };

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
): Promise<PendingActionResult> {
  const guard = await guardProposal(proposalUuid, expectedVersion);
  if (!guard.ok) return guard.result;
  return normalize(await approveProposalAction(proposalUuid, note?.trim() || undefined));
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
  // updateTaskStatusAction has no to_verify check of its own, so this guard is
  // the only "still waiting" protection on reopen (D6).
  const guard = await guardTask(taskUuid, expectedVersion);
  if (!guard.ok) return guard.result;
  const result = await updateTaskStatusAction(taskUuid, "in_progress");
  if (!result.success) return normalize(result);
  const needsAssignee = "needsAssignee" in result && result.needsAssignee;
  const reopened = {
    success: true as const,
    ...(needsAssignee && { needsAssignee: true as const }),
    ...("openItemsPreserved" in result && result.openItemsPreserved && { openItemsPreserved: true as const }),
  };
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
export type WakeActionResult = { success: true; wake: Wake } | { success: false; code?: "stale"; error?: string };

const REFUSAL: Record<Exclude<StopRefusal, "stale">, string> = {
  forbidden: "You need edit access to the project",
  unsupported: "This item can't be woken or dismissed",
  unavailable: "This agent can't be woken from here",
};

const refused = (reason: StopRefusal) =>
  reason === "stale" ? { success: false, code: "stale" } as const : { success: false, error: REFUSAL[reason] } as const;

/** Runs an action on the viewer's own stop. The service refuses every other item. */
async function onStop<T extends StopResult | WakeResult>(
  action: (auth: UserAuthContext, itemKey: string, version: string) => Promise<T>, itemKey: string, expectedVersion: string,
): Promise<T | { ok: false; reason: "unauthorized" | "stale" }> {
  const auth = await getServerAuthContext();
  if (auth?.type !== "user") return { ok: false, reason: "unauthorized" };
  if (typeof itemKey !== "string" || typeof expectedVersion !== "string") return { ok: false, reason: "stale" };
  return action(auth, itemKey, expectedVersion);
}

async function stopAction(
  action: (auth: UserAuthContext, itemKey: string, version: string) => Promise<StopResult>, itemKey: string, expectedVersion: string,
): Promise<PendingActionResult> {
  const result = await onStop(action, itemKey, expectedVersion);
  if (result.ok) return { success: true };
  return result.reason === "unauthorized" ? { success: false, error: "Unauthorized" } : refused(result.reason);
}

/** Wakes the agent now, or keeps the wake until it can be sent. `wake` says which. */
export async function wakeFromPending(itemKey: string, expectedVersion: string): Promise<WakeActionResult> {
  const result = await onStop(requestStopWake, itemKey, expectedVersion);
  if (result.ok) return { success: true, wake: result.wake };
  return result.reason === "unauthorized" ? { success: false, error: "Unauthorized" } : refused(result.reason);
}

export async function cancelWakeFromPending(itemKey: string, expectedVersion: string): Promise<PendingActionResult> {
  return stopAction(cancelStopWake, itemKey, expectedVersion);
}

export async function dismissFromPending(itemKey: string, expectedVersion: string): Promise<PendingActionResult> {
  return stopAction(dismissStop, itemKey, expectedVersion);
}

export async function undoDismissFromPending(itemKey: string, expectedVersion: string): Promise<PendingActionResult> {
  return stopAction(undoDismissStop, itemKey, expectedVersion);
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
