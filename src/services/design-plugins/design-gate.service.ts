import { ApiError } from "@/lib/api-handler";
import { eventBus } from "@/lib/event-bus";
import { didUpdate } from "@/lib/conditional-update";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { createActivityInTx } from "@/services/activity.service";
import { ProjectAccessDeniedError, ProjectNotFoundError, requireProposalInputsAccess } from "@/services/project-access.service";
import type { ValidationIssue } from "@/services/proposal.service";
import type { AuthContext } from "@/types/auth";

// A `file` link captures only its first page, so it does not count as a drawn screen.
const FRAME_KINDS = ["frame", "page", "component"];

type GateDb = Pick<ExtendedTransactionClient, "project" | "idea" | "designLink" | "user">;

interface GateProposal {
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  inputType: string;
  inputUuids: unknown;
  designWaivedAt: Date | null;
  designWaivedByUuid?: string | null;
}

/** An approval refused by the design check. `issues` holds only the errors. */
export class DesignGateError extends ApiError {
  constructor(public readonly issues: ValidationIssue[]) {
    super("DESIGN_CHECK_FAILED", validationFailureMessage(issues), 409, { issues });
    this.name = "DesignGateError";
  }
}

/** The errors of a checklist that come from the design check. */
export function designGateErrors(issues: ValidationIssue[]): ValidationIssue[] {
  return issues.filter(({ id, level }) => level === "error" && (id === "E-UI-MARK" || id.startsWith("E-DESIGN-")));
}

export function validationFailureMessage(issues: ValidationIssue[]): string {
  return `Proposal validation failed:\n${issues.map((issue) => `[${issue.level}] ${issue.message}`).join("\n")}`;
}

/** Throws DesignGateError while the design check returns an error. */
export async function assertDesignGate(proposal: GateProposal, db: GateDb): Promise<void> {
  const errors = (await designGateIssues(proposal, db)).filter((issue) => issue.level === "error");
  if (errors.length) throw new DesignGateError(errors);
}

/**
 * What a refused approver may read. Without access to every input idea, E-UI-MARK is left out and
 * E-DESIGN-MISSING is returned without the idea title; when no issue remains, the access error is returned.
 */
export async function readableRefusal(auth: AuthContext, proposalUuid: string, refusal: DesignGateError): Promise<unknown> {
  try {
    await requireProposalInputsAccess(auth, proposalUuid);
    return refusal;
  } catch (denied) {
    const issues = refusal.issues.filter((issue) => issue.id !== "E-UI-MARK").map((issue) => (
      issue.id === "E-DESIGN-MISSING" ? missingDesignIssue() : issue
    ));
    return issues.length ? new DesignGateError(issues) : denied;
  }
}

/** Names the first UI idea and counts the rest. Without ideas, for a reader who may not see them, it names none. */
function missingDesignIssue(uiIdeas: { title: string }[] = []): ValidationIssue {
  return {
    id: "E-DESIGN-MISSING",
    level: "error",
    message: "This proposal includes UI but has no linked design frame. Link and capture its frames, or ask a person to waive the design",
    ...(uiIdeas.length
      ? { field: uiIdeas[0].title, params: { ideas: uiIdeas.length > 1 ? "many" : "one", more: String(uiIdeas.length - 1) } }
      : { params: { ideas: "hidden", more: "0" } }),
  };
}

type GateProposalInputs = Pick<GateProposal, "companyUuid" | "projectUuid" | "inputType" | "inputUuids">;

interface GateInputs {
  /** Input ideas that still exist. */
  ideas: { title: string; includesUi: boolean | null }[];
  /** An input idea was deleted. Nobody can tell any more whether it included UI, so it counts as one that does. */
  ideaDeleted: boolean;
}

/** Null when the check does not apply: the proposal is not made from ideas, or the project does not require a design. */
async function loadGateInputs(proposal: GateProposalInputs, db: GateDb): Promise<GateInputs | null> {
  if (proposal.inputType !== "idea") return null;
  const { companyUuid } = proposal;
  const project = await db.project.findFirst({
    where: { uuid: proposal.projectUuid, companyUuid },
    select: { requireDesign: true },
  });
  if (!project?.requireDesign) return null;

  const inputUuids = [...new Set(Array.isArray(proposal.inputUuids)
    ? proposal.inputUuids.filter((uuid): uuid is string => typeof uuid === "string")
    : [])];
  const ideas = await db.idea.findMany({
    where: { uuid: { in: inputUuids }, companyUuid },
    select: { title: true, includesUi: true },
  });
  return { ideas, ideaDeleted: ideas.length < inputUuids.length };
}

/** A design can be waived when the project requires one and an input idea includes UI or was deleted. */
async function designCanBeWaived(proposal: GateProposalInputs, db: GateDb): Promise<boolean> {
  const inputs = await loadGateInputs(proposal, db);
  return !!inputs && (inputs.ideaDeleted || inputs.ideas.some((idea) => idea.includesUi));
}

/**
 * Whether the proposal still needs a design: one can be waived and nobody chose "No design needed". Only a yes or
 * no, for the proposal page's Designs section; the design check's own messages can name an idea. It is "no" for a
 * viewer who cannot open every input idea that still exists, so the answer never tells whether a hidden idea includes UI.
 */
export async function proposalNeedsDesign(
  auth: AuthContext,
  proposal: Omit<GateProposalInputs, "companyUuid"> & { uuid: string; waived: boolean },
): Promise<boolean> {
  if (proposal.waived) return false;
  try {
    await requireProposalInputsAccess(auth, proposal.uuid);
  } catch (error) {
    if (error instanceof ProjectNotFoundError || error instanceof ProjectAccessDeniedError) return false;
    throw error;
  }
  return designCanBeWaived({ ...proposal, companyUuid: auth.companyUuid }, prisma);
}

/**
 * The waiver controls the proposal page gives a caller; the waiver routes enforce the same rules. Both need a
 * person who can approve (`canEdit`: project editor) and a draft. "No design needed" also needs access to every
 * input idea that still exists, as the checklist does, and a design that can be waived.
 */
export async function designWaiverControls(
  auth: AuthContext,
  canEdit: boolean,
  project: { uuid: string; requireDesign: boolean },
  proposal: { uuid: string; status: string; inputType: string; inputUuids: unknown; designWaiver: unknown },
): Promise<{ canWaive: boolean; canUndo: boolean }> {
  const canChange = auth.type === "user" && canEdit && proposal.status === "draft";
  const waived = !!proposal.designWaiver;
  if (!canChange || waived || !project.requireDesign) return { canWaive: false, canUndo: canChange && waived };
  try {
    await requireProposalInputsAccess(auth, proposal.uuid);
  } catch (error) {
    // No button for a person who cannot see an input idea; the page itself still opens. Anything else surfaces.
    if (error instanceof ProjectNotFoundError || error instanceof ProjectAccessDeniedError) return { canWaive: false, canUndo: false };
    throw error;
  }
  const canWaive = await designCanBeWaived({ ...proposal, companyUuid: auth.companyUuid, projectUuid: project.uuid }, prisma);
  return { canWaive, canUndo: false };
}

/** Design issues for submission and approval. Reads the database only, never the design provider. */
export async function designGateIssues(proposal: GateProposal, db: GateDb = prisma): Promise<ValidationIssue[]> {
  const inputs = await loadGateInputs(proposal, db);
  if (!inputs) return [];
  const { companyUuid } = proposal;
  const { ideas, ideaDeleted } = inputs;

  const issues: ValidationIssue[] = ideas.filter((idea) => idea.includesUi === null).map((idea) => ({
    id: "E-UI-MARK",
    level: "error",
    message: `Input idea "${idea.title}" is not marked as including UI or not. Set includesUi on the idea`,
    field: idea.title,
  }));

  if (proposal.designWaivedAt) {
    const waivedBy = proposal.designWaivedByUuid
      ? await db.user.findFirst({ where: { uuid: proposal.designWaivedByUuid, companyUuid }, select: { name: true } })
      : null;
    issues.push({
      id: "I-DESIGN-WAIVED",
      level: "info",
      message: "A person decided that this proposal needs no design",
      params: waivedBy?.name ? { named: "yes", name: waivedBy.name } : { named: "no", name: "" },
    });
    return issues;
  }
  const uiIdeas = ideas.filter((idea) => idea.includesUi);
  if (!uiIdeas.length && !ideaDeleted) return issues;

  const frames = await db.designLink.findMany({
    where: { companyUuid, proposalUuid: proposal.uuid, kind: { in: FRAME_KINDS } },
    orderBy: { createdAt: "asc" },
    select: {
      title: true,
      externalId: true,
      // Any successful capture counts: a later failed pin must not block a resubmission.
      snapshots: { where: { imageMime: { not: null } }, take: 1, select: { uuid: true } },
    },
  });
  if (!frames.length) {
    if (uiIdeas.length) issues.push(missingDesignIssue(uiIdeas));
    if (ideaDeleted) {
      issues.push({
        id: "E-DESIGN-IDEA-DELETED",
        level: "error",
        message: "An input idea of this proposal was deleted, so nobody can tell whether it included UI. Link and capture a design frame, or ask a person to waive the design",
      });
    }
  }
  for (const frame of frames.filter((f) => !f.snapshots.length)) {
    const name = frame.title ?? frame.externalId;
    issues.push({
      id: "E-DESIGN-CAPTURE",
      level: "error",
      message: `Design frame "${name}" has no captured image. Take a snapshot of it`,
      field: name,
    });
  }
  return issues;
}

// Also the dialog's `maxLength`. The reason is copied into the activity log.
const WAIVER_REASON_MAX = 2000;

// Callers check project editor access first, the same right as approving. Waiving also needs access to every
// input idea that still exists: nobody says "no design needed" for an idea they cannot read. Undo does not.
async function updateWaiver(
  auth: AuthContext,
  proposalUuid: string,
  waiver: { reason: unknown } | null,
): Promise<void> {
  if (auth.type !== "user") throw new ApiError("FORBIDDEN", "Only people can waive a design", 403);
  // Before every other check, so the answer never tells whether a hidden idea includes UI.
  if (waiver) await requireProposalInputsAccess(auth, proposalUuid);
  const change = waiver && { reason: typeof waiver.reason === "string" ? waiver.reason.trim() : "" };
  if (change && !change.reason) throw new ApiError("VALIDATION_ERROR", "A reason is required to waive the design", 422);
  if (change && change.reason.length > WAIVER_REASON_MAX) {
    throw new ApiError("VALIDATION_ERROR", `The reason can have at most ${WAIVER_REASON_MAX} characters`, 422);
  }
  const { companyUuid } = auth;
  const { projectUuid, publish } = await prisma.$transaction(async (tx) => {
    const where = { uuid: proposalUuid, companyUuid };
    const changed = await didUpdate(tx.proposal.update({
      where: { ...where, status: "draft", ...(change ? {} : { designWaivedAt: { not: null } }) },
      data: {
        designWaivedByUuid: change ? auth.actorUuid : null,
        designWaivedAt: change ? new Date() : null,
        designWaiverReason: change?.reason ?? null,
      },
      select: { uuid: true },
    }));
    const proposal = await tx.proposal.findFirst({ where, select: { projectUuid: true, status: true, inputType: true, inputUuids: true } });
    if (!proposal) throw new ApiError("NOT_FOUND", "Proposal not found", 404);
    if (!changed) {
      throw new ApiError("BAD_REQUEST", proposal.status === "draft"
        ? "This proposal's design is not waived"
        : "The design waiver can only change on draft proposals", 400);
    }
    // A waiver nobody needed would still count once the setting is turned on or an idea is marked as UI.
    // Throwing here undoes the update above. The message names no idea: the caller may not see them all.
    if (change && !(await designCanBeWaived({ ...proposal, companyUuid }, tx))) {
      throw new ApiError("BAD_REQUEST", "This proposal needs no design, so there is nothing to waive", 400);
    }
    const { publish } = await createActivityInTx(tx, {
      companyUuid, projectUuid: proposal.projectUuid, targetType: "proposal", targetUuid: proposalUuid,
      actorType: "user", actorUuid: auth.actorUuid,
      action: change ? "design_waived" : "design_waiver_removed",
      value: change ?? undefined,
    });
    return { projectUuid: proposal.projectUuid, publish };
  });
  publish();
  eventBus.emitChange({ companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
}

export async function waiveDesign(auth: AuthContext, proposalUuid: string, reason: unknown): Promise<void> {
  await updateWaiver(auth, proposalUuid, { reason });
}

export async function removeDesignWaiver(auth: AuthContext, proposalUuid: string): Promise<void> {
  await updateWaiver(auth, proposalUuid, null);
}
