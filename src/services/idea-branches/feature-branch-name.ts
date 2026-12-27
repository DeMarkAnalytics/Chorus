// The name of an idea's feature branch: suggested from its title, or set by a person or an agent. Fixed once work has started or a branch was recorded while its name was in use.
// Whether the idea uses one is `featureBranch.enabled` of idea-feature-branch.service.
import { ApiError } from "@/lib/api-handler";
import type { ExtendedTransactionClient } from "@/lib/prisma";
import type { IdeaFeatureBranch } from "@/services/idea-feature-branch.service";
import { ideaBranchNameProblem, MAX_BRANCH_LENGTH, suggestBranchName } from "./branch-name";

export interface FeatureBranchName {
  name: string;
  source: "suggested" | "person" | "agent";
  /** Work has started, or a branch was recorded while its name was in use: the name no longer changes. */
  fixed: boolean;
}

export const featureBranchNameFields = {
  featureBranchName: true, featureBranchNameSetByType: true, featureBranchNameFixed: true,
} as const;
type NameFields = { featureBranchName: string | null; featureBranchNameSetByType: string | null; featureBranchNameFixed: boolean };

/** Null when the idea does not use one feature branch. */
export function featureBranchNameOf(
  idea: NameFields & { uuid: string; title: string },
  featureBranch: IdeaFeatureBranch | null,
): FeatureBranchName | null {
  if (!featureBranch?.enabled) return null;
  const setBy = idea.featureBranchNameSetByType;
  return {
    name: idea.featureBranchName ?? suggestBranchName(idea.uuid, idea.title),
    source: setBy === null ? "suggested" : setBy === "user" ? "person" : "agent",
    fixed: idea.featureBranchNameFixed,
  };
}

/** `details.reason` of the refusal after work has started or a branch was recorded while its name was in use. */
export const FEATURE_BRANCH_NAME_FIXED = "feature_branch_name_fixed";

const PROBLEMS = {
  characters: "A branch name may contain only letters, digits, . _ - and /",
  invalid: `This is not a valid git branch name of at most ${MAX_BRANCH_LENGTH} characters`,
  reserved: "main, master, trunk, develop, idea, release/… and chorus-task/… can't be an idea's branch",
};

/** What to store for a name. null goes back to the suggestion. */
export const featureBranchNameData = (featureBranchName: string | null, actorType: string | undefined) => ({
  featureBranchName,
  featureBranchNameSetByType: featureBranchName === null ? null : actorType === "user" ? "user" : "agent",
});

/** Throws 422 for a bad name, and 409 when the name is fixed or an agent would change a person's name. The stored name always passes. */
export function assertFeatureBranchNameEditable(
  idea: NameFields & { featureBranchAtStart: boolean | null }, name: string | null | undefined, actorType: string | undefined,
): void {
  if (name === undefined || idea.featureBranchName === name) return;
  const problem = name === null ? null : ideaBranchNameProblem(name);
  if (problem) throw new ApiError("VALIDATION_ERROR", `featureBranchName: ${PROBLEMS[problem]}`, 422);
  if (idea.featureBranchNameFixed) {
    const why = idea.featureBranchAtStart === null ? "A branch was recorded for this idea" : "Work on this idea has started";
    throw new ApiError("CONFLICT", `${why}, so its branch name can't be changed`, 409, { reason: FEATURE_BRANCH_NAME_FIXED });
  }
  if (actorType !== "user" && idea.featureBranchNameSetByType === "user") {
    throw new ApiError("CONFLICT", "A person set the branch name of this idea. Ask a person to change it", 409);
  }
}

/**
 * Stores the name in use, so that it no longer follows the title. With `recordedBranch`, only when that is the name in use.
 * Call inside the transaction, holding the idea's lock. Returns whether this call fixed it.
 */
export async function fixFeatureBranchName(
  tx: Pick<ExtendedTransactionClient, "idea" | "$executeRaw">, ideaUuid: string, recordedBranch?: string,
): Promise<boolean> {
  const idea = await tx.idea.findFirst({ where: { uuid: ideaUuid }, select: { title: true, ...featureBranchNameFields } });
  if (!idea || idea.featureBranchNameFixed) return false;
  const name = idea.featureBranchName ?? suggestBranchName(ideaUuid, idea.title);
  if (recordedBranch !== undefined && recordedBranch !== name) return false;
  // Raw, so that `updatedAt` stays: a start is not an edit of the idea.
  await tx.$executeRaw`UPDATE "Idea" SET "featureBranchName" = ${name}, "featureBranchNameFixed" = true WHERE "uuid" = ${ideaUuid}`;
  return true;
}
