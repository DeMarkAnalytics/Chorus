import { computeIdeaDerivedStatus } from "@/services/idea.service";
import type { IdeaTaskContext } from "@/services/idea-task-context.service";

export const RESOLVED_TASK_STATUSES = new Set(["done", "closed"]);
/** A Proposal still being worked on; anything else (approved/rejected/closed/revised) is terminal. */
const OPEN_PROPOSAL_STATUSES = new Set(["draft", "pending"]);

export function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

interface RequesterRow {
  createdByUuid: string;
  assignedByType: string | null;
  assignedByUuid: string | null;
}

export interface HandlerLookups {
  ideaByUuid: Map<string, RequesterRow>;
  docCreatorByUuid: Map<string, string>;
  isUserUuid: (uuid: string | null | undefined) => boolean;
}

/** An Idea's requesters: its creator when that uuid is a User, plus a user assigner. */
export function ideaRequesterUuids(ideaUuid: string, lookups: HandlerLookups): string[] {
  const idea = lookups.ideaByUuid.get(ideaUuid);
  if (!idea) return [];
  const out: string[] = [];
  if (lookups.isUserUuid(idea.createdByUuid)) out.push(idea.createdByUuid);
  if (idea.assignedByType === "user" && idea.assignedByUuid) out.push(idea.assignedByUuid);
  return out;
}

/** A Proposal's handlers: its input Ideas' requesters, or its input Documents' user creators. */
export function proposalRequesterUuids(p: { inputType: string; inputUuids: unknown }, lookups: HandlerLookups): Set<string> {
  const out = new Set<string>();
  for (const input of stringArray(p.inputUuids)) {
    if (p.inputType === "idea") for (const u of ideaRequesterUuids(input, lookups)) out.add(u);
    else if (p.inputType === "document") {
      const creator = lookups.docCreatorByUuid.get(input);
      if (creator && lookups.isUserUuid(creator)) out.add(creator);
    }
  }
  return out;
}

export function latestPendingIdeaRounds<T extends { ideaUuid: string; roundNumber: number; status: string }>(allRounds: T[]) {
  // Latest round per idea; only the pending latest round makes an item.
  const roundsByIdea = new Map<string, typeof allRounds>();
  for (const r of allRounds) {
    const list = roundsByIdea.get(r.ideaUuid) ?? [];
    list.push(r);
    roundsByIdea.set(r.ideaUuid, list);
  }
  return [...roundsByIdea.values()]
    .map((list) => ({
      latest: list.reduce((a, b) => (b.roundNumber > a.roundNumber ? b : a)),
      unanswered: list.filter((r) => r.status === "pending_answers").length,
    }))
    .filter(({ latest }) => latest.status === "pending_answers");
}

export function submissionTimes(
  activities: { targetType: string; targetUuid: string; action: string; value: unknown; createdAt: Date }[],
): Map<string, Date> {
  // waitingSince for proposals/tasks (activities are createdAt desc → first hit wins).
  const submittedAt = new Map<string, Date>();
  for (const a of activities) {
    const k = `${a.targetType}:${a.targetUuid}`;
    if (submittedAt.has(k)) continue;
    if (a.targetType === "task" && a.action === "status_changed") {
      const status = (a.value as { status?: unknown } | null)?.status;
      if (status !== "to_verify") continue;
    }
    submittedAt.set(k, a.createdAt);
  }
  return submittedAt;
}

type ProposalInput = { status: string; inputType: string; inputUuids: unknown };

/** A design task can be verified only after its proposal has been approved. */
export function awaitsDesignApproval(isDesign: boolean, proposalStatus: string | undefined): boolean {
  return isDesign && proposalStatus !== "approved";
}

export function taskVerificationRequesters(
  t: RequesterRow & { proposalUuid: string | null; ideaUuid: string | null; isDesign: boolean },
  taskProposalByUuid: ReadonlyMap<string, ProposalInput>,
  lookups: HandlerLookups,
): Set<string> | null {
  if (t.proposalUuid && awaitsDesignApproval(t.isDesign, taskProposalByUuid.get(t.proposalUuid)?.status)) return null;
  return taskRequesterUuids(t, taskProposalByUuid, lookups);
}

/** People behind a task's source, or behind the task itself when it has no source. */
export function taskRequesterUuids(
  t: RequesterRow & { proposalUuid: string | null; ideaUuid: string | null },
  taskProposalByUuid: ReadonlyMap<string, ProposalInput>,
  lookups: HandlerLookups,
): Set<string> {
  let handlers: Set<string>;
  if (t.proposalUuid) {
    const source = taskProposalByUuid.get(t.proposalUuid);
    handlers = source ? proposalRequesterUuids(source, lookups) : new Set();
  } else if (t.ideaUuid) {
    handlers = new Set(ideaRequesterUuids(t.ideaUuid, lookups));
  } else {
    handlers = new Set<string>();
    if (lookups.isUserUuid(t.createdByUuid)) handlers.add(t.createdByUuid);
    if (t.assignedByType === "user" && t.assignedByUuid) handlers.add(t.assignedByUuid);
  }
  return handlers;
}

export function isFinishedGateTarget(
  type: string,
  status: string | undefined,
  idea: { status: string; elaborationStatus?: string | null } | undefined,
  context: IdeaTaskContext | undefined,
): boolean {
  if (type === "task") return !!status && RESOLVED_TASK_STATUSES.has(status);
  if (type === "proposal") return !!status && !OPEN_PROPOSAL_STATUSES.has(status);
  if (type === "idea" && idea) {
    if (idea.status === "closed") return true;
    return computeIdeaDerivedStatus(idea, context).derivedStatus === "done";
  }
  return false;
}
