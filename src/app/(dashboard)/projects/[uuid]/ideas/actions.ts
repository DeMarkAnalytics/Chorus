"use server";

import { revalidatePath } from "next/cache";
import { getServerAuthContext } from "@/lib/auth-server";
import { listIdeas, createIdea, updateIdea, deleteIdea, type LoadedIdea } from "@/services/idea.service";
import { checkIdeasAvailability } from "@/services/proposal.service";
import { batchCommentCounts } from "@/services/comment.service";
import { FEATURE_BRANCH_NAME_FIXED } from "@/services/idea-branches/feature-branch-name";
import { FEATURE_BRANCH_FIXED } from "@/services/idea-feature-branch.service";
import { actionErrorText } from "@/lib/action-error";
import { ApiError } from "@/lib/api-handler";
import { EditConflictError } from "@/services/edit-conflict-error";
import logger from "@/lib/logger";
import { denyUnlessEntityAccess, denyUnlessProjectAccess } from "@/lib/project-access-action";
import { INVALID_ARGS } from "@/lib/action-args";

interface Attachment {
  type: string;
  name: string;
  url: string;
  content?: string; // For text-based files like .md
}

interface CreateIdeaInput {
  projectUuid: string;
  title: string;
  content?: string;
  attachments?: Attachment[];
  isContainer?: boolean;
}

export async function createIdeaAction(input: CreateIdeaInput) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessProjectAccess(auth, input?.projectUuid, "editor");
  if (denied) return denied;

  try {
    const idea = await createIdea({
      companyUuid: auth.companyUuid,
      projectUuid: input.projectUuid,
      title: input.title,
      content: input.content || null,
      attachments: input.attachments || null,
      createdByUuid: auth.actorUuid,
      isContainer: input.isContainer,
    });

    revalidatePath(`/projects/${input.projectUuid}/ideas`);
    return { success: true, ideaUuid: idea.uuid };
  } catch (error) {
    logger.error({ err: error }, "Failed to create idea");
    return { success: false, error: "Failed to create idea" };
  }
}

// The edit form sends only what the user changed.
interface UpdateIdeaInput {
  ideaUuid: string;
  projectUuid: string;
  /** Leave title and content out to change only a flag: sending them logs an edit and overwrites a newer one. */
  title?: string;
  content?: string | null;
  isContainer?: boolean;
  /** null clears the mark and who set it. */
  includesUi?: boolean | null;
  /** null follows the theme or the project again. */
  useFeatureBranch?: boolean | null;
  /** null goes back to the suggested name. */
  featureBranchName?: string | null;
  /** What the form loaded. A changed title or text is refused when the idea no longer stores it. */
  loaded?: LoadedIdea;
}

export async function updateIdeaAction(input: UpdateIdeaInput) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "idea", input?.ideaUuid, "editor");
  if (denied) return denied;
  for (const flag of [input.includesUi, input.useFeatureBranch]) {
    if (flag !== undefined && flag !== null && typeof flag !== "boolean") return INVALID_ARGS;
  }
  if (input.featureBranchName != null && typeof input.featureBranchName !== "string") return INVALID_ARGS;

  try {
    const idea = await updateIdea(
      input.ideaUuid,
      auth.companyUuid,
      {
        title: input.title,
        content: input.content,
        ...(input.isContainer !== undefined ? { isContainer: input.isContainer } : {}),
        ...(input.includesUi !== undefined ? { includesUi: input.includesUi } : {}),
        ...(input.useFeatureBranch !== undefined ? { useFeatureBranch: input.useFeatureBranch } : {}),
        ...(input.featureBranchName !== undefined ? { featureBranchName: input.featureBranchName } : {}),
      },
      { actorType: auth.type, actorUuid: auth.actorUuid, auth },
      input.loaded,
    );

    revalidatePath(`/projects/${input.projectUuid}/ideas`);
    return { success: true, idea };
  } catch (error) {
    if (error instanceof EditConflictError) {
      return { success: false, error: error.message, reason: "changedSinceLoaded" as const };
    }
    if ((input.useFeatureBranch !== undefined || input.featureBranchName !== undefined) && error instanceof ApiError && error.status === 409) {
      const { reason } = (error.details ?? {}) as { reason?: unknown };
      return {
        success: false,
        error: error.message,
        reason: reason === FEATURE_BRANCH_FIXED ? "featureBranchFixed" as const
          : reason === FEATURE_BRANCH_NAME_FIXED ? "featureBranchNameFixed" as const : "changedDuringSave" as const,
      };
    }
    return { success: false, error: actionErrorText(error, "Failed to update idea") };
  }
}

export async function deleteIdeaAction(ideaUuid: string, projectUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "idea", ideaUuid, "editor");
  if (denied) return denied;

  try {
    await deleteIdea(ideaUuid);
    revalidatePath(`/projects/${projectUuid}/ideas`);
    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to delete idea");
    return { success: false, error: "Failed to delete idea" };
  }
}

/**
 * Fetch enriched ideas data for client-side refetch (SSE-driven updates).
 * Mirrors the data enrichment performed by the Dashboard tracker's server load.
 */
export async function fetchIdeasAction(projectUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false as const, error: "Unauthorized" };
  }
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return denied;

  try {
    const { ideas: allIdeas } = await listIdeas({
      companyUuid: auth.companyUuid,
      projectUuid,
      skip: 0,
      take: 1000,
      viewer: auth,
    });

    const allIdeaUuids = allIdeas.map((idea) => idea.uuid);

    const [availabilityCheck, commentCounts] = await Promise.all([
      allIdeaUuids.length > 0
        ? checkIdeasAvailability(auth, allIdeaUuids)
        : Promise.resolve({ usedIdeas: [] as { uuid: string; proposalUuid: string }[] }),
      allIdeaUuids.length > 0
        ? batchCommentCounts(auth.companyUuid, "idea", allIdeaUuids)
        : Promise.resolve({} as Record<string, number>),
    ]);

    const usedIdeaUuids = availabilityCheck.usedIdeas.map((u) => u.uuid);
    const ideaProposalMap: Record<string, string> = {};
    for (const u of availabilityCheck.usedIdeas) {
      ideaProposalMap[u.uuid] = u.proposalUuid;
    }

    const ideas = allIdeas.map((idea) => ({
      ...idea,
      commentCount: commentCounts[idea.uuid] || 0,
    }));

    return { success: true as const, data: { ideas, usedIdeaUuids, ideaProposalMap } };
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch ideas");
    return { success: false as const, error: "Failed to fetch ideas" };
  }
}
