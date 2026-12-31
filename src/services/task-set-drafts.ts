// The ordered sets of a proposal's task drafts: storing them, checking them, and turning them into TaskSet rows at approval.
import { randomUUID } from "crypto";
import { ApiError } from "@/lib/api-handler";
import type { ExtendedTransactionClient } from "@/lib/prisma";
import { validationFailureMessage } from "@/services/design-plugins/design-gate.service";
import { branchOfIdea } from "@/services/idea-branches/idea-branch";
import { keepBranchForSets } from "@/services/task-set-branch-choice";
import { directIdeaUuidOfProposal } from "@/services/lineage.service";
import type { TaskDraft, ValidationIssue } from "@/services/proposal.service";
import { MAX_SET_REASON, MAX_SET_TITLE, MAX_TASK_DRAFTS_PER_SET, MAX_TASK_SETS, type TaskSetDraft } from "@/types/task-set";

export interface TaskSetInput {
  title: string;
  reason?: string | null;
  taskDraftUuids: string[];
}

type SetDb = Pick<ExtendedTransactionClient, "proposal" | "idea" | "$queryRaw">;
type SetProposal = { uuid: string; companyUuid: string; inputType: string; inputUuids: unknown };

/** The stored sets. The column is null until sets are stored. */
export const storedTaskSets = (value: unknown): TaskSetDraft[] => (Array.isArray(value) ? value : []);

export function newTaskSets(inputs: TaskSetInput[]): TaskSetDraft[] {
  const refuse = (message: string) => new ApiError("VALIDATION_ERROR", message, 422);
  if (inputs.length > MAX_TASK_SETS) throw refuse(`A proposal can have up to ${MAX_TASK_SETS} sets`);
  return inputs.map((input, index) => {
    const title = input.title.trim();
    const reason = input.reason?.trim() || null;
    if (!title) throw refuse(`Set ${index + 1} needs a title`);
    if (title.length > MAX_SET_TITLE) throw refuse(`The title of set ${index + 1} can have up to ${MAX_SET_TITLE} characters`);
    if (reason && reason.length > MAX_SET_REASON) throw refuse(`The reason of set ${index + 1} can have up to ${MAX_SET_REASON} characters`);
    if (input.taskDraftUuids.length > MAX_TASK_DRAFTS_PER_SET) {
      throw refuse(`taskDraftUuids in set ${index + 1} can have up to ${MAX_TASK_DRAFTS_PER_SET} entries`);
    }
    return { uuid: randomUUID(), title, reason, taskDraftUuids: [...new Set(input.taskDraftUuids)] };
  });
}

export const withoutTaskDraft = (sets: TaskSetDraft[], draftUuid: string): TaskSetDraft[] =>
  sets.map((set) => ({ ...set, taskDraftUuids: set.taskDraftUuids.filter((uuid) => uuid !== draftUuid) }));

/** The checks that need only the drafts. Call it for a proposal that has sets. */
function groupingIssues(sets: TaskSetDraft[], taskDrafts: TaskDraft[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const error = (id: string, message: string, rest: Pick<ValidationIssue, "field" | "params"> = {}) =>
    issues.push({ id, level: "error", message, ...rest });
  if (sets.length === 1) error("E-SET-COUNT", "A proposal needs at least two sets, or none");

  const drafts = new Set(taskDrafts.map(({ uuid }) => uuid));
  const positions = new Map<string, number[]>();
  sets.forEach((set, index) => {
    const position = index + 1;
    const about = { field: set.title, params: { position: String(position) } };
    if (index > 0 && !set.reason) error("E-SET-REASON", `Set ${position} "${set.title}" needs a reason why it can't share the earlier pull request`, about);
    if (!set.taskDraftUuids.length) error("E-SET-EMPTY", `Set ${position} "${set.title}" has no tasks`, about);
    for (const uuid of set.taskDraftUuids) {
      if (drafts.has(uuid)) positions.set(uuid, [...(positions.get(uuid) ?? []), position]);
      else error("E-SET-TASK", `Set ${position} "${set.title}" names unknown draft UUID "${uuid}" (not in this proposal)`, { field: set.title, params: { problem: "unknown", position: String(position) } });
    }
  });

  let hasLink = false;
  for (const draft of taskDrafts) {
    const own = positions.get(draft.uuid) ?? [];
    if (own.length !== 1) {
      error("E-SET-TASK", `Task draft "${draft.title}" is in ${own.length ? "more than one set" : "no set"}`, {
        field: draft.title, params: { problem: own.length ? "several" : "none", position: "" },
      });
      continue;
    }
    for (const dependency of draft.dependsOnDraftUuids ?? []) {
      const others = positions.get(dependency) ?? [];
      if (others.length !== 1) continue;
      if (others[0] < own[0]) hasLink = true;
      if (others[0] <= own[0]) continue;
      const other = taskDrafts.find(({ uuid }) => uuid === dependency)!;
      error("E-SET-ORDER", `Task draft "${draft.title}" in set ${own[0]} depends on "${other.title}" in set ${others[0]}, which is a later set`, {
        field: draft.title, params: { position: String(own[0]), other: other.title, otherPosition: String(others[0]) },
      });
    }
  }
  if (sets.length > 1 && !hasLink) {
    issues.push({ id: "W-SET-NO-DEP", level: "warning", message: "No task in a later set depends on a task in an earlier set. Check that the tasks need separate pull requests" });
  }
  return issues;
}

/** Whether another proposal of the same idea has sets, among proposals with one of these statuses. */
export async function otherProposalHasSets(db: SetDb, proposal: SetProposal, statuses: string[]): Promise<boolean> {
  const ideaUuid = directIdeaUuidOfProposal(proposal);
  if (!ideaUuid) return false;
  const others = await db.proposal.findMany({
    where: {
      companyUuid: proposal.companyUuid, uuid: { not: proposal.uuid }, status: { in: statuses },
      inputType: "idea", inputUuids: { array_contains: [ideaUuid] },
    },
    select: { status: true, inputType: true, inputUuids: true, taskSetDrafts: true, taskSets: { where: { status: "active" }, select: { uuid: true }, take: 1 } },
  });
  return others.some((other) => directIdeaUuidOfProposal(other) === ideaUuid
    && (other.status === "approved" ? other.taskSets.length : storedTaskSets(other.taskSetDrafts).length) > 0);
}

// Names no proposal: the reader may not have access to the other one.
const otherSetsIssue: ValidationIssue = {
  id: "E-SET-OTHER", level: "error", message: "Another proposal of this idea already has sets. Only one proposal of an idea can have sets",
};

/** Every issue with a draft's sets. A proposal without sets has none and needs no query. */
export async function taskSetIssues(db: SetDb, proposal: SetProposal & { projectUuid: string; taskSetDrafts: unknown }, taskDrafts: TaskDraft[]): Promise<ValidationIssue[]> {
  const sets = storedTaskSets(proposal.taskSetDrafts);
  if (!sets.length) return [];
  const issues = groupingIssues(sets, taskDrafts);
  if (await otherProposalHasSets(db, proposal, ["pending", "approved"])) issues.push(otherSetsIssue);
  const ideaUuid = directIdeaUuidOfProposal(proposal);
  // The rule of `loadSets`: an idea in another project than the proposal counts as one without its own branch.
  if (!(ideaUuid && await branchOfIdea(db, proposal.companyUuid, ideaUuid, proposal.projectUuid))) {
    issues.push({ id: "W-SET-OFF", level: "warning", message: "The idea doesn't use its own feature branch, so the sets have no effect" });
  }
  return issues;
}

/** An approval refused because of the proposal's sets. `issues` lets a page translate the reasons. */
export class TaskSetCheckError extends ApiError {
  constructor(public readonly issues: ValidationIssue[]) {
    super("TASK_SET_CHECK_FAILED", validationFailureMessage(issues), 409, { issues });
    this.name = "TaskSetCheckError";
  }
}

/**
 * Approval: creates the sets and returns the set of each task draft. Call it before the tasks are created, holding the proposal lock.
 * It locks the idea, so of two proposals approved at the same moment the second one sees the sets of the first.
 */
export async function createTaskSets(
  tx: ExtendedTransactionClient,
  proposal: SetProposal & { projectUuid: string; taskSetDrafts: unknown },
  taskDrafts: TaskDraft[],
  approverType: string | undefined,
): Promise<Map<string, string>> {
  const sets = storedTaskSets(proposal.taskSetDrafts);
  if (!sets.length) return new Map();
  const { uuid: proposalUuid, companyUuid } = proposal;
  // By company, not by project: the idea may have moved, and the lock must still be the same for both proposals.
  await tx.$queryRaw`SELECT "uuid" FROM "Idea" WHERE "companyUuid" = ${companyUuid} AND "uuid" = ${directIdeaUuidOfProposal(proposal)} FOR UPDATE`;
  const errors = groupingIssues(sets, taskDrafts).filter(({ level }) => level === "error");
  // Only approved ones: two pending proposals with sets must not refuse each other.
  if (await otherProposalHasSets(tx, proposal, ["approved"])) errors.push(otherSetsIssue);
  if (errors.length) throw new TaskSetCheckError(errors);
  const rows = sets.map(({ title, reason, taskDraftUuids }, index) => ({ uuid: randomUUID(), title, reason, position: index + 1, taskDraftUuids }));
  await tx.taskSet.createMany({ data: rows.map(({ uuid, title, reason, position }) => ({ uuid, companyUuid, proposalUuid, title, reason, position })) });
  // The idea's row is locked above. From here on only a person switches the idea's own branch off.
  await keepBranchForSets(tx, proposal, approverType);
  return new Map(rows.flatMap(({ uuid, taskDraftUuids }) => taskDraftUuids.map((draftUuid) => [draftUuid, uuid] as const)));
}

/**
 * Revoking: deletes the proposal's sets and takes its tasks out of them. Call it while holding the locks of the idea and of
 * its tasks. A set that an agent asked for goes too, so its open approval request is withdrawn: an answer would change nothing.
 * The idea's lock keeps an answer to that request out meanwhile, which locks the request before the tasks.
 * Returns whether a request was withdrawn.
 */
export async function deleteTaskSets(tx: ExtendedTransactionClient, companyUuid: string, proposalUuid: string): Promise<boolean> {
  const asked = await tx.taskSet.findMany({
    where: { companyUuid, proposalUuid, status: "proposed", approvalRequestUuid: { not: null } }, select: { approvalRequestUuid: true },
  });
  // The request before its set: an answer and the deletion of an agent lock them in this order too.
  const withdrawn = asked.length ? await tx.approvalRequest.updateMany({
    where: { companyUuid, uuid: { in: asked.map((set) => set.approvalRequestUuid!) }, status: "open" }, data: { status: "withdrawn", withdrawnAt: new Date() },
  }) : { count: 0 };
  // Raw, so that a closed task keeps its `updatedAt`.
  await tx.$queryRaw`WITH gone AS (DELETE FROM "TaskSet" WHERE "proposalUuid" = ${proposalUuid} AND "companyUuid" = ${companyUuid} RETURNING "uuid")
    UPDATE "Task" SET "taskSetUuid" = NULL WHERE "companyUuid" = ${companyUuid} AND "taskSetUuid" IN (SELECT "uuid" FROM gone)`;
  return withdrawn.count > 0;
}
