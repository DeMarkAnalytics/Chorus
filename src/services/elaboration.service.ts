// src/services/elaboration.service.ts
// Elaboration Service Layer — AI-DLC Stage 3 (Requirements Clarification)

import { openStatusesFor } from "@/types/question-round";
import { didUpdate } from "@/lib/conditional-update";
import { ApiError } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import { isIdeaTeamProductDelegate } from "./idea-team.service";
import { eventBus } from "@/lib/event-bus";
import { activityService } from "@/services";
import * as questionRounds from "./question-round.service";
import {
  executeStageAdvance,
  StageAdvanceError,
  type StageAdvanceDefinition,
} from "@/services/stage-advance.service";
import type { Addressee } from "@/types/question-round";
import {
  type QuestionInput,
  type AnswerInput,
  type ElaborationDepth,
  type ElaborationResponse,
  type ElaborationRoundResponse,
} from "@/types/elaboration";

// Idea-specific layer over question-round.service: owns Idea.elaborationStatus,
// depth, verify and skip. Round rows belong to question-round.service.

export { validateQuestionsFormat, formatQuestionResponse } from "./question-round.service";

// ===== Start Elaboration =====

export async function startElaboration({
  companyUuid,
  ideaUuid,
  actorUuid,
  actorType,
  depth,
  questions,
  projectUuid,
  addressees,
  selfOnly,
}: {
  companyUuid: string;
  ideaUuid: string;
  actorUuid: string;
  actorType: string;
  depth: ElaborationDepth;
  questions: QuestionInput[];
  projectUuid?: string;
  addressees?: Addressee[];
  selfOnly?: boolean;
}): Promise<ElaborationRoundResponse> {
  // Validate questions format
  questionRounds.validateQuestionsFormat(questions);

  // Load idea and verify ownership + status
  const idea = await prisma.idea.findFirst({
    where: { uuid: ideaUuid, companyUuid },
  });
  if (!idea) throw new Error("Idea not found");
  if (!(await questionRounds.isAssignedToActor(companyUuid, idea, actorUuid)) && !(actorType === "agent" && await isIdeaTeamProductDelegate(companyUuid, ideaUuid, actorUuid))) {
    throw new Error("Only the assigned agent can start elaboration");
  }
  if (idea.status !== "elaborating" && idea.status !== "elaborated") {
    throw new Error(
      `Cannot start elaboration from status '${idea.status}'. Idea must be in 'elaborating' or 'elaborated' status (claim it first).`
    );
  }

  // Appended round: the Idea's elaboration was already resolved at call time.
  // Appended rounds are a pure supplement — they must NOT regress the Idea
  // lifecycle (R2 decision): keep status `elaborated` and elaborationStatus
  // `resolved` so an in-flight proposal is never re-blocked.
  const isAppended = idea.status === "elaborated";

  // Determine round number
  const existingRounds = await questionRounds.countRounds(companyUuid, "idea", ideaUuid);
  const roundNumber = existingRounds + 1;

  if (roundNumber > questionRounds.MAX_ROUNDS_PER_TARGET) {
    throw new Error("Maximum 10 elaboration rounds per Idea");
  }

  const round = await questionRounds.createRound({
    companyUuid,
    targetType: "idea",
    targetUuid: ideaUuid,
    roundNumber,
    questions,
    isAppended,
    actor: { type: actorType, uuid: actorUuid },
    addressees:
      addressees ??
      (await questionRounds.defaultAddressees(
        companyUuid,
        await questionRounds.loadTarget(companyUuid, "idea", ideaUuid),
        { type: actorType, uuid: actorUuid }
      )),
    ...(selfOnly && { selfOnly }),
  });

  // Update idea status + elaboration fields.
  // For appended rounds, do NOT downgrade idea.status and do NOT overwrite a
  // `resolved` elaborationStatus — only the new round sits at pending_answers.
  if (isAppended) {
    await prisma.idea.update({
      where: { uuid: ideaUuid },
      data: { elaborationDepth: depth },
    });
  } else {
    await prisma.idea.update({
      where: { uuid: ideaUuid },
      data: {
        status: "elaborating",
        elaborationDepth: depth,
        elaborationStatus: "pending_answers",
      },
    });
  }

  // Log activity
  const resolvedProjectUuid = projectUuid || idea.projectUuid;
  await activityService.createActivity({
    companyUuid,
    projectUuid: resolvedProjectUuid,
    targetType: "idea",
    targetUuid: ideaUuid,
    actorType,
    actorUuid,
    action: "elaboration_started",
    value: { depth, questionCount: questions.length, roundNumber },
  });

  eventBus.emitChange({ companyUuid, projectUuid: resolvedProjectUuid, entityType: "idea", entityUuid: ideaUuid, action: "updated" });

  return formatRoundResponse(round);
}

// ===== Answer Elaboration =====

type AnswerElaborationInput = {
  companyUuid: string;
  ideaUuid: string;
  roundUuid?: string;
  actorUuid: string;
  actorType: string;
  answers: AnswerInput[];
};

export async function answerElaboration(input: AnswerElaborationInput): Promise<ElaborationRoundResponse> {
  return (await answerIdeaRound(input)).round;
}

/** Like answerElaboration; `becameAnswered` is true only when this call moved the round to `answered`. */
export async function answerIdeaRound({
  companyUuid,
  ideaUuid,
  roundUuid,
  actorUuid,
  actorType,
  answers,
}: AnswerElaborationInput): Promise<{ round: ElaborationRoundResponse; becameAnswered: boolean }> {
  // Resolve the target round. When roundUuid is omitted, auto-locate the
  // Idea's single active (pending_answers) round.
  const resolvedRoundUuid =
    roundUuid ?? (await questionRounds.findActiveRoundUuid(companyUuid, "idea", ideaUuid));

  const round = await questionRounds.findTargetRound(companyUuid, "idea", ideaUuid, resolvedRoundUuid);
  if (!round) throw new ApiError("NOT_FOUND", "Elaboration round not found", 404);
  if (round.status === "resolved" || round.status === "withdrawn") throw questionRounds.closedRoundError("idea", round.status);
  if (round.status !== "pending_answers") {
    throw new ApiError("CONFLICT", `Round is '${round.status}', expected 'pending_answers'`, 409);
  }

  const target = await prisma.idea.findUnique({
    where: { uuid: ideaUuid, companyUuid }, select: { projectUuid: true },
  });
  if (!target) throw new ApiError("NOT_FOUND", "Idea not found", 404);

  const allRequiredAnswered = await questionRounds.applyAnswers(round, answers, {
    type: actorType,
    uuid: actorUuid,
  }, openStatusesFor("idea"), target.projectUuid);

  const idea = await prisma.idea.findFirst({ where: { uuid: ideaUuid, companyUuid } });
  if (!idea) throw new ApiError("NOT_FOUND", "Idea not found", 404);

  // Update round status if all answered; a round closed meanwhile stays closed.
  const becameAnswered = allRequiredAnswered && (await questionRounds.markAnswered(resolvedRoundUuid));
  if (becameAnswered) {
    // R2: a resolved Idea (appended round) never returns to `validating`, even if resolved after the snapshot.
    if (idea?.elaborationStatus !== "resolved") {
      await didUpdate(prisma.idea.update({
        where: { uuid: ideaUuid, companyUuid, ...NOT_RESOLVED },
        data: { elaborationStatus: "validating" },
        select: { uuid: true },
      }));
    }
  }

  // Log activity
  await activityService.createActivity({
    companyUuid,
    projectUuid: idea.projectUuid,
    targetType: "idea",
    targetUuid: ideaUuid,
    actorType,
    actorUuid,
    action: "elaboration_answered",
    value: {
      roundNumber: round.roundNumber,
      answeredCount: answers.length,
      ...(actorType === "user" && { answerRecorded: true }),
    },
  });

  eventBus.emitChange({ companyUuid, projectUuid: idea.projectUuid, entityType: "idea", entityUuid: ideaUuid, action: "updated" });

  // Return updated round
  const updatedRound = await questionRounds.findRoundWithQuestions(resolvedRoundUuid);
  return { round: formatRoundResponse(updatedRound!), becameAnswered };
}

// ===== Resolve Elaboration =====

export async function resolveElaboration({
  companyUuid,
  ideaUuid,
  actorUuid,
  actorType,
  actorIsIdeaAdmin = false,
}: {
  companyUuid: string;
  ideaUuid: string;
  actorUuid: string;
  actorType: string;
  // True when the caller holds `idea:admin`. Lets a non-assignee gateway
  // resolve an Idea assigned to another agent (MCP parity with the human UI
  // Verify-Elaborate handoff). `chorus_pm_validate_elaboration` is already
  // `idea:admin`-gated, so this is effectively always true there; the in-service
  // check keeps the branch self-protecting and testable.
  actorIsIdeaAdmin?: boolean;
}): Promise<ElaborationResponse> {
  // Verify the Idea exists and the actor may resolve it: either the assignee, or
  // a non-assignee acting as an `idea:admin` gateway.
  const idea = await prisma.idea.findFirst({
    where: { uuid: ideaUuid, companyUuid },
  });
  if (!idea) throw new Error("Idea not found");
  const isAssignee = await questionRounds.isAssignedToActor(companyUuid, idea, actorUuid);
  if (!isAssignee && !actorIsIdeaAdmin) {
    throw new Error(
      "Only the assigned agent or an idea:admin gateway can resolve elaboration"
    );
  }

  // Precondition: at least one live round, none still pending_answers.
  const rounds = await liveIdeaRounds(companyUuid, ideaUuid);
  if (rounds.length === 0) {
    throw new Error("Cannot resolve: the Idea has no elaboration rounds");
  }
  const unanswered = rounds.filter((r) => r.status === "pending_answers");
  if (unanswered.length > 0) {
    throw new Error(
      `Cannot resolve: ${unanswered.length} round(s) still have unanswered questions`
    );
  }

  const updated = await prisma.idea.update({
    where: { uuid: ideaUuid },
    data: { status: "elaborated", elaborationStatus: "resolved" },
  });
  await questionRounds.resolveTargetRounds(companyUuid, "idea", ideaUuid, actorUuid);

  // Branch the emitted activity on WHO resolved (not on actor type):
  // - Assignee self-validates → `elaboration_resolved`, no cross-wake (the
  //   assignee is already live in-session).
  // - Non-assignee `idea:admin` gateway → `elaboration_verified`, reusing the
  //   existing wake pipeline. Its recipient resolution targets the Idea's
  //   assignee agent (excluding the acting gateway via actor-exclusion), so the
  //   assignee is woken to write the proposal — the MCP analogue of the human
  //   Verify-Elaborate handoff. Offline is a queue: no liveness check here, so
  //   resolution always succeeds and the wake is recovered on reconnect.
  await activityService.createActivity({
    companyUuid,
    projectUuid: idea.projectUuid,
    targetType: "idea",
    targetUuid: ideaUuid,
    actorType,
    actorUuid,
    action: isAssignee ? "elaboration_resolved" : "elaboration_verified",
    ...(actorType === "user" && !isAssignee && { visibleDescriptionRevision: updated.descriptionMentionRevision }),
    value: {
      totalRounds: rounds.length,
    },
  });

  eventBus.emitChange({ companyUuid, projectUuid: idea.projectUuid, entityType: "idea", entityUuid: ideaUuid, action: "updated" });

  return getElaboration({ companyUuid, ideaUuid });
}

// ===== Verify Elaboration (human-callable) =====

/**
 * Human-callable elaboration resolution path. Additive to — and does NOT
 * replace — the agent-only `resolveElaboration` (surfaced as the
 * `chorus_pm_validate_elaboration` MCP tool).
 *
 * Enforces the SAME structural precondition as `resolveElaboration` (the Idea
 * has at least one round and no round is in `pending_answers`) and performs the
 * SAME state transition (`status → elaborated`, `elaborationStatus →
 * resolved`). CRITICAL DIFFERENCE: it does NOT require the actor to be the
 * Idea's assignee — the human verifier is never the assignee (the daemon agent
 * is). The Idea lookup is scoped by `companyUuid`. Logs activity with action
 * `elaboration_verified` (distinct from the agent path's `elaboration_resolved`)
 * so the downstream wake can tell "human verified → write proposal" apart from
 * "agent self-validated."
 */
const ELABORATION_VERIFIED_STAGE: StageAdvanceDefinition = {
  action: "elaboration_verified",
  // Same structural precondition as resolveElaboration: at least one round and
  // every round answered (a round counts as answered once it leaves
  // `pending_answers`; legacy `validated` rounds count the same as `answered`).
  precondition: async ({ companyUuid, ideaUuid }) => {
    const rounds = await liveIdeaRounds(companyUuid, ideaUuid);
    if (rounds.length === 0) {
      throw new StageAdvanceError(
        "PRECONDITION_FAILED",
        "Cannot resolve: the Idea has no elaboration rounds",
        "no_rounds"
      );
    }
    const unanswered = rounds.filter((r) => r.status === "pending_answers");
    if (unanswered.length > 0) {
      throw new StageAdvanceError(
        "PRECONDITION_FAILED",
        `Cannot resolve: ${unanswered.length} round(s) still have unanswered questions`,
        "pending_answers"
      );
    }
    return { totalRounds: rounds.length };
  },
  // Same state transition as resolveElaboration.
  transition: async ({ companyUuid, ideaUuid, actorUuid, actorType }) => {
    const updated = await prisma.idea.update({
      where: { uuid: ideaUuid },
      data: { status: "elaborated", elaborationStatus: "resolved" },
    });
    await questionRounds.resolveTargetRounds(companyUuid, "idea", ideaUuid, actorUuid);
    if (actorType === "user" && updated.descriptionMentionRevision !== undefined) {
      return { visibleDescriptionRevision: updated.descriptionMentionRevision };
    }
  },
  // Resolution is never blocked by daemon liveness: an offline agent's wake is
  // recovered by the reconnect notification-backfill.
  offlinePolicy: "queue",
};

export async function verifyElaboration({
  companyUuid,
  ideaUuid,
  actorUuid,
  actorType,
}: {
  companyUuid: string;
  ideaUuid: string;
  actorUuid: string;
  actorType: string;
}): Promise<ElaborationResponse> {
  await executeStageAdvance(ELABORATION_VERIFIED_STAGE, {
    companyUuid,
    ideaUuid,
    actorUuid,
    actorType,
  });

  return getElaboration({ companyUuid, ideaUuid });
}

// ===== Skip Elaboration =====

export async function skipElaboration({
  companyUuid,
  ideaUuid,
  actorUuid,
  actorType,
  reason,
  actorIsIdeaAdmin = false,
}: {
  companyUuid: string;
  ideaUuid: string;
  actorUuid: string;
  actorType: string;
  reason: string;
  // True when the caller holds `idea:admin`. `chorus_pm_skip_elaboration` stays
  // `idea:write`-gated so an assignee can skip its own Idea with write; this
  // flag is the load-bearing check that lets a non-assignee gateway skip an Idea
  // assigned to another agent (parity with the gateway resolve path).
  actorIsIdeaAdmin?: boolean;
}): Promise<void> {
  const idea = await prisma.idea.findFirst({
    where: { uuid: ideaUuid, companyUuid },
  });
  if (!idea) throw new ApiError("NOT_FOUND", "Idea not found", 404);
  const isAssignee = await questionRounds.isAssignedToActor(companyUuid, idea, actorUuid);
  if (!isAssignee && !actorIsIdeaAdmin) {
    throw new ApiError("FORBIDDEN", "Only the assigned agent or an idea:admin gateway can skip elaboration", 403);
  }
  if (idea.status !== "elaborating") {
    throw new ApiError("CONFLICT", `Cannot skip elaboration from status '${idea.status}'`, 409);
  }

  await prisma.idea.update({
    where: { uuid: ideaUuid },
    data: {
      status: "elaborated",
      elaborationDepth: "minimal",
      elaborationStatus: "resolved",
    },
  });
  await questionRounds.resolveTargetRounds(companyUuid, "idea", ideaUuid, actorUuid);

  // Assignee self-skip → `elaboration_skipped`, no cross-wake. Non-assignee
  // `idea:admin` gateway → `elaboration_verified` (carrying the skip reason) so
  // the existing wake pipeline wakes the ASSIGNEE agent to write the proposal.
  await activityService.createActivity({
    companyUuid,
    projectUuid: idea.projectUuid,
    targetType: "idea",
    targetUuid: ideaUuid,
    actorType,
    actorUuid,
    action: isAssignee ? "elaboration_skipped" : "elaboration_verified",
    value: isAssignee ? { reason } : { reason, viaSkip: true },
  });

  eventBus.emitChange({ companyUuid, projectUuid: idea.projectUuid, entityType: "idea", entityUuid: ideaUuid, action: "updated" });
}

// ===== Get Elaboration =====

export async function getElaboration({
  companyUuid,
  ideaUuid,
  includeStoredStatus = false,
}: {
  companyUuid: string;
  ideaUuid: string;
  // UI only: the MCP response shape is frozen by the legacy contract test.
  includeStoredStatus?: boolean;
}): Promise<ElaborationResponse> {
  const idea = await prisma.idea.findFirst({
    where: { uuid: ideaUuid, companyUuid },
  });
  if (!idea) throw new ApiError("NOT_FOUND", "Idea not found", 404);

  // Withdrawn rounds have no legacy status, so the elaboration view omits them.
  const rounds = (await questionRounds.listRounds(companyUuid, "idea", ideaUuid)).filter(isLive);

  const allQuestions = rounds.flatMap((r) => r.questions);
  const answeredQuestions = allQuestions.filter((q) => q.answeredAt !== null);
  // "done" rounds = anything past pending_answers. `validated` is legacy but
  // counts the same as `answered` (see RoundStatus). Field name kept for
  // response-shape stability.
  const formatted = rounds.map((r) => formatRoundResponse(r, { includeStoredStatus }));
  const validatedRounds = formatted.filter((r) => r.status !== "pending_answers");
  const pendingRound = formatted.find((r) => r.status === "pending_answers");

  return {
    ideaUuid,
    depth: idea.elaborationDepth,
    status: idea.elaborationStatus,
    rounds: formatted,
    summary: {
      totalQuestions: allQuestions.length,
      answeredQuestions: answeredQuestions.length,
      validatedRounds: validatedRounds.length,
      pendingRound: pendingRound?.roundNumber || null,
    },
  };
}

// ===== Helpers =====

const isLive = (round: { status: string }) => round.status !== "withdrawn";

async function liveIdeaRounds(companyUuid: string, ideaUuid: string) {
  return (await questionRounds.listRoundStatuses(companyUuid, "idea", ideaUuid)).filter(isLive);
}

/** After an Idea round is withdrawn, re-derive the unresolved Idea's elaborationStatus. */
export async function syncIdeaAfterWithdraw(companyUuid: string, ideaUuid: string): Promise<void> {
  const idea = await prisma.idea.findFirst({ where: { uuid: ideaUuid, companyUuid } });
  if (!idea || idea.elaborationStatus === "resolved") return;
  const rounds = await liveIdeaRounds(companyUuid, ideaUuid);
  if (rounds.some((r) => r.status === "pending_answers")) return;
  // Compare-and-set on updatedAt: a round opened since the read keeps its pending_answers.
  await didUpdate(prisma.idea.update({
    where: { uuid: ideaUuid, companyUuid, updatedAt: idea.updatedAt, ...NOT_RESOLVED },
    data: { elaborationStatus: rounds.length > 0 ? "validating" : null },
    select: { uuid: true },
  }));
}

// NULL-safe "elaborationStatus is not resolved" (SQL `<>` drops NULL rows).
const NOT_RESOLVED = { OR: [{ elaborationStatus: null }, { elaborationStatus: { not: "resolved" } }] };

/** Generic round status as the legacy elaboration status; a round resolved with required questions unanswered stays pending_answers. */
export function legacyRoundStatus(round: {
  status: string;
  validatedAt: Date | null;
  questions: Pick<questionRounds.QuestionRow, "required" | "answeredAt">[];
}): string {
  if (round.status !== "resolved") return round.status;
  if (round.questions.some((q) => q.required && !q.answeredAt)) return "pending_answers";
  return round.validatedAt ? "validated" : "answered";
}

export function formatRoundResponse(
  round: {
    uuid: string;
    roundNumber: number;
    status: string;
    isAppended: boolean;
    createdByType: string;
    createdByUuid: string;
    validatedAt: Date | null;
    createdAt: Date;
    questions: questionRounds.QuestionRow[];
  },
  { includeStoredStatus = false }: { includeStoredStatus?: boolean } = {},
): ElaborationRoundResponse {
  return {
    uuid: round.uuid,
    roundNumber: round.roundNumber,
    status: legacyRoundStatus(round),
    ...(includeStoredStatus ? { storedStatus: round.status } : {}),
    isAppended: round.isAppended,
    createdBy: {
      type: round.createdByType,
      uuid: round.createdByUuid,
    },
    validatedAt: round.validatedAt?.toISOString() || null,
    createdAt: round.createdAt.toISOString(),
    questions: round.questions.map(questionRounds.formatQuestionResponse),
  };
}
