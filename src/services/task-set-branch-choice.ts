// Keeping an idea's own feature branch on while its tasks are in sets. A set waits only while the idea uses its own branch,
// and only a person lets a waiting set start, so an agent must not be able to switch the branch off before work starts.
import { ApiError } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import { featureBranchChoiceData, getIdeaFeatureBranch } from "@/services/idea-feature-branch.service";
import { directIdeaUuidOfProposal } from "@/services/lineage.service";

type Db = Pick<typeof prisma, "idea" | "proposal" | "$queryRaw">;

/** `details.reason` of the refusal while the idea's tasks are in sets. */
export const FEATURE_BRANCH_KEPT_FOR_SETS = "feature_branch_kept_for_sets";

/** Whether a proposal of this idea has active sets. Revoking the proposal deletes them. */
async function ideaHasActiveSets(db: Db, companyUuid: string, ideaUuid: string): Promise<boolean> {
  const proposals = await db.proposal.findMany({
    where: { companyUuid, inputType: "idea", inputUuids: { array_contains: [ideaUuid] }, taskSets: { some: { status: "active" } } },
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
 * When sets become active and the idea uses its own branch without a choice of its own: saves the choice, with the approver
 * as the one who set it. After that another parent, a theme's default or a move to another project no longer changes it.
 * A stored choice stays as it is. Call it in the transaction that makes the sets active, holding the idea's row lock.
 */
export async function keepBranchForSets(db: Db, companyUuid: string, ideaUuid: string, approverType: string | undefined): Promise<void> {
  const branch = await getIdeaFeatureBranch(companyUuid, ideaUuid, db);
  if (!branch?.enabled || branch.choice !== null) return;
  await db.idea.updateMany({ where: { uuid: ideaUuid, companyUuid, useFeatureBranch: null }, data: featureBranchChoiceData(true, approverType) });
}
