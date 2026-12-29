// Keeping an idea's own feature branch on while its tasks are in sets. A set waits only while the idea uses its own branch,
// and only a person lets a waiting set start, so an agent must not be able to switch the branch off before work starts.
import { ApiError } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import { featureBranchChoiceData, getIdeaFeatureBranch } from "@/services/idea-feature-branch.service";
import { directIdeaUuidOfProposal } from "@/services/lineage.service";

type Db = Pick<typeof prisma, "idea" | "proposal" | "taskSet" | "$queryRaw">;

/** `details.reason` of the refusal while the idea's tasks are in sets. */
export const FEATURE_BRANCH_KEPT_FOR_SETS = "feature_branch_kept_for_sets";
/** `details.reason` of the refusal of a move that takes a proposal with sets away from its idea. */
export const TASK_SETS_LEAVE_IDEA = "task_sets_leave_idea";

/**
 * Whether a proposal of this idea has active sets, in the idea's own project: in another project no set waits, as
 * `loadSets` of the set service decides. Revoking the proposal deletes the sets.
 */
async function ideaHasActiveSets(db: Db, companyUuid: string, ideaUuid: string): Promise<boolean> {
  const idea = await db.idea.findFirst({ where: { uuid: ideaUuid, companyUuid }, select: { projectUuid: true } });
  if (!idea) return false;
  const proposals = await db.proposal.findMany({
    where: {
      companyUuid, projectUuid: idea.projectUuid, inputType: "idea", inputUuids: { array_contains: [ideaUuid] },
      taskSets: { some: { status: "active" } },
    },
    select: { inputType: true, inputUuids: true },
  });
  return proposals.some((proposal) => directIdeaUuidOfProposal(proposal) === ideaUuid);
}

/**
 * Throws 409 when anybody but a person changes the idea's feature branch choice, or turns the idea into a theme, while a
 * proposal of the idea has active sets: a theme without started work uses no branch. The stored values always pass.
 * In the transaction that writes, call it under the idea's row lock: the approval that makes sets active takes that lock too.
 */
export async function assertBranchKeptForSets(
  { companyUuid, uuid, ...stored }: { companyUuid: string; uuid: string; useFeatureBranch: boolean | null; isContainer: boolean },
  change: { useFeatureBranch?: boolean | null; isContainer?: boolean },
  actorType: string | undefined,
  db: Db = prisma,
): Promise<void> {
  if (actorType === "user") return;
  const changesChoice = change.useFeatureBranch !== undefined && change.useFeatureBranch !== stored.useFeatureBranch;
  const becomesTheme = change.isContainer === true && !stored.isContainer;
  if (!changesChoice && !becomesTheme) return;
  if (!await ideaHasActiveSets(db, companyUuid, uuid)) return;
  throw new ApiError(
    "CONFLICT",
    "The tasks of this idea are in sets, and a set waits only while the idea uses its own feature branch. Ask a person to change this",
    409,
    { reason: FEATURE_BRANCH_KEPT_FOR_SETS },
  );
}

/**
 * Throws 409 when anybody but a person moves ideas in a way that takes a proposal with active sets out of the project of
 * its own idea, the first input: a set waits only while the two are in one project. `proposals` are the proposals of
 * `fromProjectUuid` that follow the move, which a move of any of their input ideas takes along. A proposal whose own idea
 * moves too, or is not in that project now, loses nothing. Call it in the move's transaction, after the proposals and their
 * ideas are locked.
 */
export async function assertSetsStayWithIdea(
  db: Pick<Db, "idea" | "taskSet">,
  companyUuid: string,
  fromProjectUuid: string,
  proposals: { uuid: string; inputUuids: unknown }[],
  movedIdeaUuids: string[],
  actorType: string | undefined,
): Promise<void> {
  if (actorType === "user") return;
  const ownIdeas = proposals.flatMap(({ uuid, inputUuids }) => {
    const ideaUuid = directIdeaUuidOfProposal({ inputType: "idea", inputUuids });
    return ideaUuid !== null && !movedIdeaUuids.includes(ideaUuid) ? [{ uuid, ideaUuid }] : [];
  });
  if (!ownIdeas.length) return;
  const staying = await db.idea.findMany({
    where: { companyUuid, projectUuid: fromProjectUuid, uuid: { in: ownIdeas.map(({ ideaUuid }) => ideaUuid) } },
    select: { uuid: true },
  });
  const leaving = ownIdeas.filter(({ ideaUuid }) => staying.some((idea) => idea.uuid === ideaUuid));
  if (!leaving.length) return;
  if (!await db.taskSet.count({ where: { companyUuid, proposalUuid: { in: leaving.map(({ uuid }) => uuid) }, status: "active" } })) return;
  throw new ApiError(
    "CONFLICT",
    "This move would take a proposal with sets of tasks out of the project of its idea, and its sets would stop waiting. Ask a person to move this idea",
    409,
    { reason: TASK_SETS_LEAVE_IDEA },
  );
}

/**
 * When sets become active and the proposal's idea uses its own branch without a choice of its own: saves the choice, with the
 * approver as the one who set it. After that another parent, a theme's default or a move of the idea no longer changes it.
 * Nothing is saved for a stored choice, for an idea in another project than the proposal (no set waits there, and the approver
 * was checked for the proposal's project only) and for a theme (its choice is the default of its child ideas).
 * Call it in the transaction that makes the sets active, holding the idea's row lock.
 */
export async function keepBranchForSets(
  db: Db,
  proposal: { companyUuid: string; projectUuid: string; inputType: string; inputUuids: unknown },
  approverType: string | undefined,
): Promise<void> {
  const { companyUuid, projectUuid } = proposal;
  const ideaUuid = directIdeaUuidOfProposal(proposal);
  const where = { uuid: ideaUuid ?? "", companyUuid, projectUuid, isContainer: false, useFeatureBranch: null };
  if (!ideaUuid || !await db.idea.findFirst({ where, select: { uuid: true } })) return;
  if (!(await getIdeaFeatureBranch(companyUuid, ideaUuid, db))?.enabled) return;
  await db.idea.updateMany({ where, data: featureBranchChoiceData(true, approverType) });
}
