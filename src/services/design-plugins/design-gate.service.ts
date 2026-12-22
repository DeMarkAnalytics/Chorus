import { ApiError } from "@/lib/api-handler";
import { eventBus } from "@/lib/event-bus";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { createActivityInTx } from "@/services/activity.service";
import { requireProposalInputsAccess } from "@/services/project-access.service";
import type { ValidationIssue } from "@/services/proposal.service";
import type { AuthContext } from "@/types/auth";

// A `file` link captures only its first page, so it does not count as a drawn screen.
const FRAME_KINDS = ["frame", "page", "component"];

type GateDb = Pick<ExtendedTransactionClient, "project" | "idea" | "designLink">;

interface GateProposal {
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  inputType: string;
  inputUuids: unknown;
  designWaivedAt: Date | null;
}

/** An approval refused by the design check. `issues` holds only the errors. */
export class DesignGateError extends ApiError {
  constructor(public readonly issues: ValidationIssue[]) {
    super("DESIGN_CHECK_FAILED", validationFailureMessage(issues), 409, { issues });
    this.name = "DesignGateError";
  }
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
 * What a refused approver may read. Without access to every input idea, the issue that names one is
 * left out; when no other issue remains, the access error is returned.
 */
export async function readableRefusal(auth: AuthContext, proposalUuid: string, refusal: DesignGateError): Promise<unknown> {
  try {
    await requireProposalInputsAccess(auth, proposalUuid);
    return refusal;
  } catch (denied) {
    const issues = refusal.issues.filter((issue) => issue.id !== "E-UI-MARK");
    return issues.length ? new DesignGateError(issues) : denied;
  }
}

/** Design issues for submission and approval. Reads the database only, never the design provider. */
export async function designGateIssues(proposal: GateProposal, db: GateDb = prisma): Promise<ValidationIssue[]> {
  if (proposal.inputType !== "idea") return [];
  const { companyUuid } = proposal;
  const project = await db.project.findFirst({
    where: { uuid: proposal.projectUuid, companyUuid },
    select: { requireDesign: true },
  });
  if (!project?.requireDesign) return [];

  const ideas = await db.idea.findMany({
    where: { uuid: { in: (proposal.inputUuids as string[]) ?? [] }, companyUuid },
    select: { title: true, includesUi: true },
  });
  const issues: ValidationIssue[] = ideas.filter((idea) => idea.includesUi === null).map((idea) => ({
    id: "E-UI-MARK",
    level: "error",
    message: `Input idea "${idea.title}" is not marked as including UI or not. Set includesUi on the idea`,
    field: idea.title,
  }));

  if (proposal.designWaivedAt) {
    issues.push({ id: "I-DESIGN-WAIVED", level: "info", message: "A person decided that this proposal needs no design" });
    return issues;
  }
  if (!ideas.some((idea) => idea.includesUi)) return issues;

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
    issues.push({
      id: "E-DESIGN-MISSING",
      level: "error",
      message: "This proposal includes UI but has no linked design frame. Link and capture its frames, or ask a person to waive the design",
    });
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

// Callers check project editor access first, the same right as approving.
async function updateWaiver(
  auth: AuthContext,
  proposalUuid: string,
  waiver: { reason: unknown } | null,
): Promise<void> {
  if (auth.type !== "user") throw new ApiError("FORBIDDEN", "Only people can waive a design", 403);
  const change = waiver && { reason: typeof waiver.reason === "string" ? waiver.reason.trim() : "" };
  if (change && !change.reason) throw new ApiError("VALIDATION_ERROR", "A reason is required to waive the design", 422);
  const { companyUuid } = auth;
  const { projectUuid, publish } = await prisma.$transaction(async (tx) => {
    const where = { uuid: proposalUuid, companyUuid };
    const { count } = await tx.proposal.updateMany({
      where: { ...where, status: "draft", ...(change ? {} : { designWaivedAt: { not: null } }) },
      data: {
        designWaivedByUuid: change ? auth.actorUuid : null,
        designWaivedAt: change ? new Date() : null,
        designWaiverReason: change?.reason ?? null,
      },
    });
    const proposal = await tx.proposal.findFirst({ where, select: { projectUuid: true, status: true } });
    if (!proposal) throw new ApiError("NOT_FOUND", "Proposal not found", 404);
    if (!count) {
      throw new ApiError("BAD_REQUEST", proposal.status === "draft"
        ? "This proposal's design is not waived"
        : "The design waiver can only change on draft proposals", 400);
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
