"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { getServerAuthContext } from "@/lib/auth-server";
import {
  approveProposal,
  rejectProposal,
  closeProposal,
  revokeProposal,
  submitProposal,
  deleteProposal,
  getProposalByUuid,
  addDocumentDraft,
  addTaskDraft,
  updateDocumentDraft,
  updateTaskDraft,
  removeDocumentDraft,
  removeTaskDraft,
  addProposalRepository,
  removeProposalRepository,
  ProposalValidationError,
  type DocumentDraft,
  type TaskDraft,
  type TaskDraftUpdates,
  type ValidationIssue,
} from "@/services/proposal.service";
import { createActivity } from "@/services/activity.service";
import logger from "@/lib/logger";
import { ApiError } from "@/lib/api-handler";
import { areIds, INVALID_ARGS, isRecord } from "@/lib/action-args";
import { actionErrorText } from "@/lib/action-error";
import {
  gitHostNames, MAX_PROPOSAL_REPOSITORIES, storedRepositories, type ProposalRepository, type RepositoryRefusal,
} from "@/services/idea-branches/repositories";
import { storedTaskSets, TaskSetCheckError } from "@/services/task-set-drafts";
import { denyUnlessEntityAccess, denyUnlessProposalInputsAccess } from "@/lib/project-access-action";
import { OpenQuestionRoundError } from "@/services/question-round-gate";
import { DesignGateError, designGateErrors, readableRefusal } from "@/services/design-plugins/design-gate.service";
import { DesignChangedError, shownDesignsSchema, type ShownDesigns } from "@/services/design-plugins/design-check.service";

async function errorTexts(issues: ValidationIssue[]): Promise<string> {
  const t = await getTranslations("proposalValidation");
  return issues.map((issue) => t(issue.id, { title: issue.field ?? "", ...issue.params })).join(" · ");
}

/**
 * `designs` are the designs that the approve window showed, from the design check, and whether the approver
 * confirmed the changed ones. A refusal because of the designs returns the new check as `designCheck`.
 */
export async function approveProposalAction(proposalUuid: string, reviewNote?: string, designs?: ShownDesigns) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const shown = designs === undefined ? undefined : shownDesignsSchema.safeParse(designs);
  if (shown && !shown.success) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "editor");
  if (denied) return denied;

  try {
    // Validate proposal exists and belongs to this company
    const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
    if (!proposal) {
      return { success: false, error: "Proposal not found" };
    }

    // Only pending proposals can be approved
    if (proposal.status !== "pending") {
      return { success: false, error: "Proposal is not pending review" };
    }

    const updated = await approveProposal(proposalUuid, auth.companyUuid, auth.actorUuid, reviewNote || null, auth.type, auth, ...(shown ? [shown.data] : []));

    await createActivity({
      companyUuid: auth.companyUuid,
      projectUuid: updated.project.uuid,
      targetType: "proposal",
      targetUuid: proposalUuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      action: "approved",
      value: reviewNote || updated.designCheck ? {
        ...(reviewNote && { reviewNote }),
        ...(updated.designCheck && { designCheck: updated.designCheck }),
      } : undefined,
    });

    revalidatePath(`/projects/${updated.project.uuid}/proposals/${proposalUuid}`);
    revalidatePath(`/projects/${updated.project.uuid}/proposals`);

    return { success: true };
  } catch (caught) {
    const error = caught instanceof DesignGateError ? await readableRefusal(auth, proposalUuid, caught) : caught;
    if (error instanceof DesignGateError) {
      return { success: false, error: await errorTexts(error.issues), designCheckFailed: true };
    }
    if (error instanceof TaskSetCheckError) return { success: false, error: await errorTexts(error.issues) };
    if (error instanceof DesignChangedError) {
      const t = await getTranslations("proposalValidation");
      return { success: false, error: t("DESIGN_CHANGED"), designChanged: true, designCheck: error.check };
    }
    // Rejected and submitted again, or decided by someone else, while the designs were checked.
    if (error instanceof ApiError && error.code === "CONFLICT") return { success: false, error: error.message, conflict: true };
    logger.error({ err: error }, "Failed to approve proposal");
    return { success: false, error: "Failed to approve proposal" };
  }
}

export async function submitProposalAction(proposalUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "editor");
  if (denied) return denied;

  try {
    // Validate proposal exists and belongs to this company
    const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
    if (!proposal) {
      return { success: false, error: "Proposal not found" };
    }

    // Only draft proposals can be submitted for review
    if (proposal.status !== "draft") {
      return { success: false, error: "Proposal is not in draft status" };
    }

    // Submission re-validates stored inputs; one that became hidden since
    // creation blocks submission like a missing input.
    const hiddenInput = await denyUnlessProposalInputsAccess(auth, proposalUuid);
    if (hiddenInput) return hiddenInput;

    await submitProposal(proposalUuid, auth.companyUuid, { actorType: auth.type, actorUuid: auth.actorUuid });

    revalidatePath(`/projects/${proposal.projectUuid}/proposals/${proposalUuid}`);
    revalidatePath(`/projects/${proposal.projectUuid}/proposals`);

    return { success: true };
  } catch (error) {
    if (error instanceof OpenQuestionRoundError) return { success: false, error: error.message, openRoundNumber: error.roundNumber };
    const designErrors = error instanceof ProposalValidationError ? designGateErrors(error.issues) : [];
    if (designErrors.length) {
      // The texts name input ideas. Project access is cached per auth object, so the copy reads it again.
      return (await denyUnlessProposalInputsAccess({ ...auth }, proposalUuid)) ?? { success: false, error: await errorTexts(designErrors) };
    }
    logger.error({ err: error }, "Failed to submit proposal");
    return { success: false, error: "Failed to submit proposal" };
  }
}

export async function rejectProposalAction(proposalUuid: string, reviewNote?: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "editor");
  if (denied) return denied;

  try {
    // Validate proposal exists and belongs to this company
    const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
    if (!proposal) {
      return { success: false, error: "Proposal not found" };
    }

    // Only pending proposals can be rejected
    if (proposal.status !== "pending") {
      return { success: false, error: "Proposal is not pending review" };
    }

    const updated = await rejectProposal(proposalUuid, auth.actorUuid, reviewNote || "", auth);

    revalidatePath(`/projects/${updated.project.uuid}/proposals/${proposalUuid}`);
    revalidatePath(`/projects/${updated.project.uuid}/proposals`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to reject proposal");
    return { success: false, error: "Failed to reject proposal" };
  }
}

export async function closeProposalAction(proposalUuid: string, reviewNote: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "editor");
  if (denied) return denied;

  try {
    const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
    if (!proposal) {
      return { success: false, error: "Proposal not found" };
    }

    if (proposal.status !== "pending") {
      return { success: false, error: "Proposal is not pending review" };
    }

    const updated = await closeProposal(proposalUuid, auth.actorUuid, reviewNote, auth);

    revalidatePath(`/projects/${updated.project.uuid}/proposals/${proposalUuid}`);
    revalidatePath(`/projects/${updated.project.uuid}/proposals`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to close proposal");
    return { success: false, error: "Failed to close proposal" };
  }
}

export async function revokeProposalAction(proposalUuid: string, reviewNote?: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "editor");
  if (denied) return denied;

  try {
    const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
    if (!proposal) {
      return { success: false, error: "Proposal not found" };
    }

    if (proposal.status !== "approved") {
      return { success: false, error: "Proposal is not approved" };
    }

    const { projectUuid } = await revokeProposal(proposalUuid, auth.companyUuid, auth.actorUuid, reviewNote, auth);

    revalidatePath(`/projects/${projectUuid}/proposals/${proposalUuid}`);
    revalidatePath(`/projects/${projectUuid}/proposals`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to revoke proposal");
    return { success: false, error: "Failed to revoke proposal" };
  }
}

export async function deleteProposalAction(proposalUuid: string, projectUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "editor");
  if (denied) return denied;

  try {
    const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
    if (!proposal) {
      return { success: false, error: "Proposal not found" };
    }

    await deleteProposal(proposalUuid, auth.companyUuid);

    revalidatePath(`/projects/${projectUuid}/proposals`);

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to delete proposal");
    return { success: false, error: "Failed to delete proposal" };
  }
}

// ===== Realtime Refresh Action =====

/** Lightweight action for component-level refresh — only returns status + drafts */
export async function getProposalDraftsAction(proposalUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { status: null, documentDrafts: [], taskDrafts: [] };
  }
  if (await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "viewer")) {
    return { status: null, documentDrafts: [], taskDrafts: [] };
  }

  try {
    const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
    if (!proposal) {
      return { status: null, documentDrafts: [], taskDrafts: [] };
    }

    return {
      status: proposal.status as string,
      documentDrafts: (proposal.documentDrafts ?? []) as unknown as DocumentDraft[],
      taskDrafts: (proposal.taskDrafts ?? []) as unknown as TaskDraft[],
      taskSetDrafts: storedTaskSets(proposal.taskSetDrafts),
    };
  } catch (error) {
    logger.warn({ err: error }, "Failed to get proposal drafts");
    return { status: null, documentDrafts: [], taskDrafts: [] };
  }
}

// ===== Draft Management Actions =====

// Add document draft
export async function addDocumentDraftAction(
  proposalUuid: string,
  draft: { type: string; title: string; content: string }
) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  if (!isRecord(draft)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "editor");
  if (denied) return denied;

  try {
    const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
    if (!proposal) {
      return { success: false, error: "Proposal not found" };
    }

    const updated = await addDocumentDraft(proposalUuid, auth.companyUuid, { ...draft, uuid: undefined });

    revalidatePath(`/projects/${proposal.projectUuid}/proposals/${proposalUuid}`);

    return { success: true, proposal: updated };
  } catch (error) {
    return { success: false, error: actionErrorText(error, "Failed to add document draft") };
  }
}

// Add task draft
export async function addTaskDraftAction(
  proposalUuid: string,
  draft: {
    title: string;
    description?: string;
    storyPoints?: number;
    priority?: string;
    acceptanceCriteriaItems?: Array<{ description: string; required?: boolean }>;
    dependsOnDraftUuids?: string[];
  }
) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  if (!isRecord(draft)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "editor");
  if (denied) return denied;

  try {
    const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
    if (!proposal) {
      return { success: false, error: "Proposal not found" };
    }

    const updated = await addTaskDraft(proposalUuid, auth.companyUuid, { ...draft, uuid: undefined });

    revalidatePath(`/projects/${proposal.projectUuid}/proposals/${proposalUuid}`);

    return { success: true, proposal: updated };
  } catch (error) {
    return { success: false, error: actionErrorText(error, "Failed to add task draft") };
  }
}

// Update document draft
export async function updateDocumentDraftAction(
  proposalUuid: string,
  draftUuid: string,
  updates: { type?: string; title?: string; content?: string }
) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  if (!isRecord(updates)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "editor");
  if (denied) return denied;

  try {
    const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
    if (!proposal) {
      return { success: false, error: "Proposal not found" };
    }

    const updated = await updateDocumentDraft(proposalUuid, auth.companyUuid, draftUuid, updates);

    revalidatePath(`/projects/${proposal.projectUuid}/proposals/${proposalUuid}`);

    return { success: true, proposal: updated };
  } catch (error) {
    return { success: false, error: actionErrorText(error, "Failed to update document draft") };
  }
}

// Update task draft
export async function updateTaskDraftAction(
  proposalUuid: string,
  draftUuid: string,
  updates: Pick<TaskDraftUpdates, "title" | "description" | "storyPoints" | "priority" | "acceptanceCriteriaItems" | "dependsOnDraftUuids">
) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  if (!isRecord(updates)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "editor");
  if (denied) return denied;

  try {
    const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
    if (!proposal) {
      return { success: false, error: "Proposal not found" };
    }

    const updated = await updateTaskDraft(proposalUuid, auth.companyUuid, draftUuid, updates);

    revalidatePath(`/projects/${proposal.projectUuid}/proposals/${proposalUuid}`);

    return { success: true, proposal: updated };
  } catch (error) {
    return { success: false, error: actionErrorText(error, "Failed to update task draft") };
  }
}

// Remove document draft
export async function removeDocumentDraftAction(proposalUuid: string, draftUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "editor");
  if (denied) return denied;

  try {
    const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
    if (!proposal) {
      return { success: false, error: "Proposal not found" };
    }

    const updated = await removeDocumentDraft(proposalUuid, auth.companyUuid, draftUuid);

    revalidatePath(`/projects/${proposal.projectUuid}/proposals/${proposalUuid}`);

    return { success: true, proposal: updated };
  } catch (error) {
    return { success: false, error: actionErrorText(error, "Failed to remove document draft") };
  }
}

// Remove task draft
export async function removeTaskDraftAction(proposalUuid: string, draftUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "editor");
  if (denied) return denied;

  try {
    const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
    if (!proposal) {
      return { success: false, error: "Proposal not found" };
    }

    const updated = await removeTaskDraft(proposalUuid, auth.companyUuid, draftUuid);

    revalidatePath(`/projects/${proposal.projectUuid}/proposals/${proposalUuid}`);

    return { success: true, proposal: updated };
  } catch (error) {
    return { success: false, error: actionErrorText(error, "Failed to remove task draft") };
  }
}

// ===== Repositories =====

type RepositoriesResult = { success: true; repositories: ProposalRepository[] } | { success: false; error: string };

/** Null when the proposal can't be read. */
export async function getProposalRepositoriesAction(proposalUuid: string): Promise<ProposalRepository[] | null> {
  const auth = await getServerAuthContext();
  if (!auth || await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "viewer")) return null;
  const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
  return proposal && storedRepositories(proposal.repositories);
}

/** Adds a repository, given as Owner/Name or a link, or removes the one with this link. */
export async function changeProposalRepositoryAction(proposalUuid: string, change: "add" | "remove", repository: string): Promise<RepositoriesResult> {
  if (!areIds(proposalUuid, repository)) return INVALID_ARGS;
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  const denied = await denyUnlessEntityAccess(auth, "proposal", proposalUuid, "editor");
  if (denied) return denied;

  const t = await getTranslations("proposals.repositories");
  try {
    const proposal = await getProposalByUuid(auth.companyUuid, proposalUuid);
    if (proposal?.status !== "draft") return { success: false, error: t("readOnly") };
    const save = change === "add" ? addProposalRepository : removeProposalRepository;
    const { repositories } = await save(proposalUuid, auth.companyUuid, repository);
    revalidatePath(`/projects/${proposal.projectUuid}/proposals/${proposalUuid}`);
    return { success: true, repositories };
  } catch (error) {
    const { reason } = (error instanceof ApiError ? error.details ?? {} : {}) as { reason?: RepositoryRefusal };
    if (reason) return { success: false, error: t(`errors.${reason}`, { hosts: gitHostNames().join(", "), max: MAX_PROPOSAL_REPOSITORIES }) };
    return { success: false, error: actionErrorText(error, t("saveFailed"), { context: { proposalUuid } }) };
  }
}
