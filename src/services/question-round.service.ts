// src/services/question-round.service.ts
// Generic question rounds keyed by (targetType, targetUuid): the single owner of
// QuestionRound/Question rows. Idea rounds keep their elaboration semantics.

import type { ActivityAction } from "@/lib/activity-text";
import { randomUUID } from "node:crypto";
import { didUpdate } from "@/lib/conditional-update";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { eventBus } from "@/lib/event-bus";
import { resolveAssigneeAgentUuid } from "@/lib/uuid-resolver";
import { isIdeaTeamProductDelegate } from "./idea-team.service";
import { normalizeUuidArray } from "./lineage.service";
import * as elaborationService from "./elaboration.service";
import { findOpenRoundUuid } from "./question-round-gate";
import { resolveEntityProjectUuid } from "./project-access.service";
import { lockResearchProject } from "./research-eligibility.service";
import { createActivity } from "./activity.service";
import type {
  AnswerInput,
  ElaborationDepth,
  QuestionInput,
  QuestionOption,
} from "@/types/elaboration";
import {
  QUESTION_ANSWER_RECORDED,
  QUESTION_TARGET_TYPES,
  SELF_ONLY_QUESTION_ADDRESSEES,
  isQuestionTargetType,
  openStatusesFor,
  type Addressee,
  type OpenRoundState,
  type QuestionActor,
  type QuestionResponse,
  type QuestionRoundErrorCode,
  type QuestionRoundResponse,
  type QuestionRoundStatus,
  type QuestionTargetType,
} from "@/types/question-round";

export type { QuestionRoundErrorCode };

export class QuestionRoundError extends Error {
  constructor(public readonly code: QuestionRoundErrorCode, message: string) {
    super(message);
    this.name = "QuestionRoundError";
  }
}

export const MAX_ROUNDS_PER_TARGET = 10;
export const MAX_ADDRESSEES = 20;

const CLOSED_STATUSES: readonly string[] = ["resolved", "withdrawn"];

/** The refusal for answering a closed round; on an Idea it names the resolved elaboration. */
export function closedRoundError(targetType: QuestionTargetType, status: string): QuestionRoundError {
  const why = targetType === "idea" && status === "resolved" ? ": the Idea's elaboration is already resolved," : "";
  return new QuestionRoundError("ROUND_CLOSED", `Round is '${status}'${why} and no longer accepts answers`);
}


export { isQuestionTargetType };

function assertTargetType(value: unknown): asserts value is QuestionTargetType {
  if (!isQuestionTargetType(value)) {
    throw new QuestionRoundError(
      "INVALID_PARAM",
      `Invalid targetType '${String(value)}'; expected one of ${QUESTION_TARGET_TYPES.join(", ")}`
    );
  }
}

// ===== Targets and ownership =====

interface LoadedTarget {
  targetType: QuestionTargetType;
  uuid: string;
  projectUuid: string;
  creator: Addressee;
  assigneeType: string | null;
  assigneeUuid: string | null;
  linkedIdeaUuids: string[];
}

async function actorTypeOf(companyUuid: string, uuid: string): Promise<Addressee["type"]> {
  const agent = await prisma.agent.findFirst({ where: { uuid, companyUuid }, select: { uuid: true } });
  return agent ? "agent" : "user";
}

function ideaUuidsOf(proposal: { inputType: string; inputUuids: unknown } | null): string[] {
  return proposal?.inputType === "idea" ? normalizeUuidArray(proposal.inputUuids) : [];
}

const targetNotFound = (targetType: QuestionTargetType, targetUuid: string) =>
  new QuestionRoundError("INVALID_PARAM", `${targetType} '${targetUuid}' not found`);

export async function loadTarget(
  companyUuid: string,
  targetType: QuestionTargetType,
  targetUuid: string
): Promise<LoadedTarget> {
  const notFound = () => targetNotFound(targetType, targetUuid);
  switch (targetType) {
    case "idea": {
      const idea = await prisma.idea.findFirst({ where: { uuid: targetUuid, companyUuid } });
      if (!idea) throw notFound();
      return {
        targetType,
        uuid: idea.uuid,
        projectUuid: idea.projectUuid,
        creator: { type: await actorTypeOf(companyUuid, idea.createdByUuid), uuid: idea.createdByUuid },
        assigneeType: idea.assigneeType,
        assigneeUuid: idea.assigneeUuid,
        linkedIdeaUuids: [],
      };
    }
    case "task": {
      const task = await prisma.task.findFirst({ where: { uuid: targetUuid, companyUuid } });
      if (!task) throw notFound();
      return {
        targetType,
        uuid: task.uuid,
        projectUuid: task.projectUuid,
        creator: { type: await actorTypeOf(companyUuid, task.createdByUuid), uuid: task.createdByUuid },
        assigneeType: task.assigneeType,
        assigneeUuid: task.assigneeUuid,
        linkedIdeaUuids: task.ideaUuid ? [task.ideaUuid] : [],
      };
    }
    case "proposal": {
      const proposal = await prisma.proposal.findFirst({ where: { uuid: targetUuid, companyUuid } });
      if (!proposal) throw notFound();
      return {
        targetType,
        uuid: proposal.uuid,
        projectUuid: proposal.projectUuid,
        creator: { type: proposal.createdByType === "user" ? "user" : "agent", uuid: proposal.createdByUuid },
        assigneeType: null,
        assigneeUuid: null,
        linkedIdeaUuids: ideaUuidsOf(proposal),
      };
    }
    case "document": {
      const document = await prisma.document.findFirst({ where: { uuid: targetUuid, companyUuid } });
      if (!document) throw notFound();
      const proposal = document.proposalUuid
        ? await prisma.proposal.findFirst({
            where: { uuid: document.proposalUuid, companyUuid },
            select: { inputType: true, inputUuids: true },
          })
        : null;
      return {
        targetType,
        uuid: document.uuid,
        projectUuid: document.projectUuid,
        creator: { type: await actorTypeOf(companyUuid, document.createdByUuid), uuid: document.createdByUuid },
        assigneeType: null,
        assigneeUuid: null,
        linkedIdeaUuids: ideaUuidsOf(proposal),
      };
    }
  }
}

type AssigneeColumns = { assigneeType: string | null; assigneeUuid: string | null };

// An agent_instance assignee resolves to its owning agent before comparing.
export async function isAssignedToActor(
  companyUuid: string,
  target: AssigneeColumns,
  actorUuid: string
): Promise<boolean> {
  if (target.assigneeUuid === actorUuid) return true;
  if (target.assigneeType === "agent_instance") {
    const ownerAgentUuid = await resolveAssigneeAgentUuid(companyUuid, target.assigneeType, target.assigneeUuid);
    return ownerAgentUuid !== null && ownerAgentUuid === actorUuid;
  }
  return false;
}

/**
 * Whether the actor owns the task: it is the assignee, the agent behind an assigned instance, or the person who
 * owns the assigned agent.
 */
async function ownsTask(
  companyUuid: string,
  task: AssigneeColumns,
  actor: QuestionActor,
  db: ExtendedTransactionClient = prisma
): Promise<boolean> {
  if (task.assigneeUuid === actor.uuid) return true;
  const agentUuid = await resolveAssigneeAgentUuid(companyUuid, task.assigneeType, task.assigneeUuid, db);
  if (!agentUuid) return false;
  if (agentUuid === actor.uuid) return true;
  if (actor.type !== "user") return false;
  const agent = await db.agent.findFirst({ where: { uuid: agentUuid, companyUuid }, select: { ownerUuid: true } });
  return agent?.ownerUuid === actor.uuid;
}

/**
 * Who may open a round (and, on Ideas, close one): the Idea assignee or Team
 * product delegate (plus the `idea:admin` gateway when closing); the Task
 * assignee or the human owner of the assigned agent; the Proposal or Document creator.
 */
export async function canOpenRound(
  target: { companyUuid: string; targetType: QuestionTargetType; targetUuid: string },
  actor: QuestionActor,
  options: CanOpenOptions = {}
): Promise<boolean> {
  const loaded = await loadTarget(target.companyUuid, target.targetType, target.targetUuid);
  return canOpenLoaded(target.companyUuid, loaded, actor, options);
}

type CanOpenOptions = { action?: "open" | "close"; actorIsIdeaAdmin?: boolean };

async function canOpenLoaded(
  companyUuid: string,
  loaded: LoadedTarget,
  actor: QuestionActor,
  options: CanOpenOptions = {}
): Promise<boolean> {
  switch (loaded.targetType) {
    case "idea":
      if (await isAssignedToActor(companyUuid, loaded, actor.uuid)) return true;
      if (actor.type === "agent" && (await isIdeaTeamProductDelegate(companyUuid, loaded.uuid, actor.uuid))) return true;
      return options.action === "close" && options.actorIsIdeaAdmin === true;
    case "task":
      return ownsTask(companyUuid, loaded, actor);
    case "proposal":
    case "document":
      return loaded.creator.uuid === actor.uuid;
  }
}

// ===== Validation =====

export function validateQuestionsFormat(questions: QuestionInput[]): void {
  const invalid = (message: string) => new QuestionRoundError("INVALID_QUESTIONS", message);
  if (!Array.isArray(questions) || questions.length === 0) {
    throw invalid("At least 1 question is required");
  }
  if (questions.length > 15) {
    throw invalid("Maximum 15 questions per round");
  }
  const ids = new Set<string>();
  for (const q of questions) {
    if (typeof q.id !== "string" || !q.id || ids.has(q.id)) {
      throw invalid(`Question id '${String(q.id)}' is missing or duplicated`);
    }
    ids.add(q.id);
    if (!q.text || q.text.trim().length === 0) {
      throw invalid(`Question '${q.id}' has empty text`);
    }
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 5) {
      throw invalid(`Question '${q.id}' must have 2-5 options, got ${q.options?.length || 0}`);
    }
    for (const opt of q.options) {
      if (!opt.id || !opt.label) {
        throw invalid(`Question '${q.id}' has an option with missing id or label`);
      }
    }
  }
}

function validateAddressees(addressees: unknown): Addressee[] | undefined {
  if (addressees === undefined || addressees === null) return undefined;
  if (!Array.isArray(addressees)) {
    throw new QuestionRoundError("INVALID_PARAM", "addressees must be an array of {type, uuid}");
  }
  if (addressees.length > MAX_ADDRESSEES) {
    throw new QuestionRoundError("INVALID_PARAM", `At most ${MAX_ADDRESSEES} addressees`);
  }
  return addressees.map((a) => {
    if (!a || (a.type !== "user" && a.type !== "agent") || typeof a.uuid !== "string" || !a.uuid) {
      throw new QuestionRoundError("INVALID_PARAM", "Each addressee needs type 'user' or 'agent' and a uuid");
    }
    return { type: a.type, uuid: a.uuid };
  });
}

/** Every named addressee must exist in the company under the stated type. */
async function assertAddresseesExist(companyUuid: string, addressees: Addressee[]): Promise<void> {
  const of = (type: Addressee["type"]) => addressees.filter((a) => a.type === type).map((a) => a.uuid);
  const [agents, users] = await Promise.all([
    prisma.agent.findMany({ where: { companyUuid, uuid: { in: of("agent") } }, select: { uuid: true } }),
    prisma.user.findMany({ where: { companyUuid, uuid: { in: of("user") } }, select: { uuid: true } }),
  ]);
  const known = new Set([...agents.map((a) => `agent:${a.uuid}`), ...users.map((u) => `user:${u.uuid}`)]);
  const unknown = addressees.find((a) => !known.has(`${a.type}:${a.uuid}`));
  if (unknown) {
    throw new QuestionRoundError("INVALID_PARAM", `Addressee ${unknown.type} '${unknown.uuid}' not found`);
  }
}

function dedupeAddressees(list: Addressee[], openerUuid: string): Addressee[] {
  const seen = new Set<string>();
  return list.filter((a) => {
    const key = `${a.type}:${a.uuid}`;
    if (a.uuid === openerUuid || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Default addressees when the opener names none (tech design "Addressees and notifications"). */
export async function defaultAddressees(
  companyUuid: string,
  target: LoadedTarget,
  actor: QuestionActor
): Promise<Addressee[]> {
  const list: Addressee[] = [];
  if (target.targetType === "idea" || target.targetType === "task") {
    list.push(target.creator);
  }
  if (actor.type === "agent") {
    const agent = await prisma.agent.findFirst({ where: { uuid: actor.uuid, companyUuid }, select: { ownerUuid: true } });
    if (agent?.ownerUuid) list.push({ type: "user", uuid: agent.ownerUuid });
  }
  if (target.targetType === "proposal" || target.targetType === "document") {
    for (const ideaUuid of target.linkedIdeaUuids) {
      const idea = await prisma.idea.findFirst({ where: { uuid: ideaUuid, companyUuid }, select: { createdByUuid: true } });
      if (idea) list.push({ type: await actorTypeOf(companyUuid, idea.createdByUuid), uuid: idea.createdByUuid });
    }
  }
  return dedupeAddressees(list, actor.uuid);
}

// ===== Storage primitives (shared with elaboration.service) =====

type RoundRow = NonNullable<Awaited<ReturnType<typeof findRoundWithQuestions>>>;

export function findRoundWithQuestions(roundUuid: string) {
  return prisma.questionRound.findUnique({ where: { uuid: roundUuid }, include: { questions: true } });
}

/** A round on the given target, or null. */
export function findTargetRound(
  companyUuid: string,
  targetType: QuestionTargetType,
  targetUuid: string,
  roundUuid: string
) {
  return prisma.questionRound.findFirst({
    where: { uuid: roundUuid, companyUuid, targetType, targetUuid },
    include: { questions: true },
  });
}

export function countRounds(companyUuid: string, targetType: QuestionTargetType, targetUuid: string) {
  return prisma.questionRound.count({ where: { companyUuid, targetType, targetUuid } });
}

export function listRounds(companyUuid: string, targetType: QuestionTargetType, targetUuid: string) {
  return prisma.questionRound.findMany({
    where: { companyUuid, targetType, targetUuid },
    include: { questions: true },
    orderBy: { roundNumber: "asc" },
  });
}

/** Statuses of the target's rounds, without their questions. */
export function listRoundStatuses(companyUuid: string, targetType: QuestionTargetType, targetUuid: string) {
  return prisma.questionRound.findMany({
    where: { companyUuid, targetType, targetUuid },
    select: { status: true },
  });
}

export async function createRound({
  companyUuid,
  targetType,
  targetUuid,
  roundNumber,
  questions,
  isAppended = false,
  actor,
  addressees,
  selfOnly = false,
  db = prisma,
}: {
  companyUuid: string;
  targetType: QuestionTargetType;
  targetUuid: string;
  roundNumber: number;
  questions: QuestionInput[];
  isAppended?: boolean;
  actor: QuestionActor;
  addressees?: Addressee[];
  selfOnly?: boolean;
  /** The caller's transaction, when the round must be saved together with something else. */
  db?: ExtendedTransactionClient;
}): Promise<RoundRow> {
  const created = await db.questionRound.create({
    data: {
      companyUuid,
      targetType,
      targetUuid,
      roundNumber,
      status: "pending_answers",
      isAppended,
      createdByType: actor.type,
      createdByUuid: actor.uuid,
      ...(selfOnly ? { addressees: SELF_ONLY_QUESTION_ADDRESSEES }
        : addressees ? { addressees: JSON.parse(JSON.stringify(addressees)) } : {}),
      questions: {
        create: questions.map((q) => ({
          questionId: q.id,
          text: q.text,
          category: q.category,
          options: JSON.parse(JSON.stringify(q.options)),
          required: q.required ?? true,
        })),
      },
    },
  }).catch((error: unknown) => {
    if ((error as { code?: string })?.code === "P2002") {
      throw new QuestionRoundError("INVALID_PARAM", `Round ${roundNumber} was opened concurrently on this ${targetType}; retry`);
    }
    throw error;
  });
  return db.questionRound.findUniqueOrThrow({ where: { uuid: created.uuid }, include: { questions: true } });
}

const notOwner = (targetType: QuestionTargetType) =>
  new QuestionRoundError("NOT_OWNER", `Only the owner of this ${targetType} can open a question round`);

/**
 * Saves a round on a task while it holds the task row, after checking the owner again. A hand-off or a release
 * locks the same row before it reads the owner and the open rounds. One that was saved after the caller's own
 * check is seen here, so the round is refused and does not stay with the previous owner. One that starts now
 * waits, and then finds the round. The round changes neither status nor criteria, so, as in `updateTask`, the
 * task row is the only lock; a transaction with one lock cannot be part of a deadlock.
 */
async function createTaskRound(round: Omit<Parameters<typeof createRound>[0], "db" | "targetType">): Promise<RoundRow> {
  const { companyUuid, targetUuid, actor } = round;
  return prisma.$transaction(async (tx) => {
    const [task] = await tx.$queryRaw<AssigneeColumns[]>`SELECT "assigneeType", "assigneeUuid" FROM "Task"
      WHERE "uuid" = ${targetUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
    if (!task) throw targetNotFound("task", targetUuid);
    if (!(await ownsTask(companyUuid, task, actor, tx))) throw notOwner("task");
    return createRound({ ...round, targetType: "task", db: tx });
  });
}

/** The target's open round for answers that omit roundUuid: a pending round first, else an answered one. */
export async function findActiveRoundUuid(
  companyUuid: string,
  targetType: QuestionTargetType,
  targetUuid: string
): Promise<string> {
  for (const status of openStatusesFor(targetType)) {
    const active = await prisma.questionRound.findMany({
      where: { companyUuid, targetType, targetUuid, status },
      select: { uuid: true },
    });
    if (active.length > 1) throw new QuestionRoundError("INVALID_PARAM", "multiple active rounds; specify roundUuid");
    if (active.length === 1) return active[0].uuid;
  }
  throw new QuestionRoundError("ROUND_NOT_FOUND", "no active round to answer");
}

/** Validates every answer, then writes them together; returns whether every required question now has one. */
export async function applyAnswers(
  round: RoundRow,
  answers: AnswerInput[],
  actor: QuestionActor,
  openStatuses: string[],
  projectUuid: string,
): Promise<boolean> {
  const writes = answers.map((answer) => {
    const question = round.questions.find((q) => q.questionId === answer.questionId);
    if (!question) {
      throw new QuestionRoundError("INVALID_PARAM", `Question '${answer.questionId}' not found in round`);
    }
    if (answer.selectedOptionId !== null) {
      const options = question.options as unknown as QuestionOption[];
      if (!options.find((o) => o.id === answer.selectedOptionId)) {
        throw new QuestionRoundError(
          "INVALID_PARAM",
          `Invalid option '${answer.selectedOptionId}' for question '${answer.questionId}'`
        );
      }
    } else if (!answer.customText?.trim()) {
      throw new QuestionRoundError(
        "INVALID_PARAM",
        `Question '${answer.questionId}': custom text is required when no option is selected`
      );
    }
    return { uuid: question.uuid, answer };
  });
  try {
    await prisma.$transaction(async (tx) => {
      if (actor.type === "user") {
        // Coordinate the answer activity with project moves and deletion.
        await lockResearchProject(tx, round.companyUuid, projectUuid);
        if (!projectUuid || await resolveEntityProjectUuid(round.companyUuid, round.targetType, round.targetUuid, tx) !== projectUuid) {
          throw new QuestionRoundError("ROUND_NOT_FOUND", "The question target moved or was deleted");
        }
      }
      const now = new Date();
      // Locks the round while open so concurrent close/withdraw cannot interleave.
      await tx.questionRound.update({ where: { uuid: round.uuid, status: { in: openStatuses } }, data: { updatedAt: now } });
      for (const { uuid, answer } of writes) {
        await tx.question.update({
          where: { uuid },
          data: {
            selectedOptionId: answer.selectedOptionId,
            customText: answer.customText,
            answeredAt: now,
            answeredByType: actor.type,
            answeredByUuid: actor.uuid,
          },
        });
      }
      // Keep the human attribution when a later answer replaces the question row.
      if (actor.type === "user") {
        // The evidence insert must see the current revision in its own snapshot.
        await tx.$executeRaw`
          INSERT INTO "Activity" (
            "uuid", "companyUuid", "projectUuid", "targetType", "targetUuid", "actorType", "actorUuid", "action",
            "value", "createdAt", "visibleDescriptionRevision"
          ) VALUES (
            ${randomUUID()}, ${round.companyUuid}, ${projectUuid}, ${round.targetType}, ${round.targetUuid},
            ${actor.type}, ${actor.uuid}, ${QUESTION_ANSWER_RECORDED satisfies ActivityAction}, jsonb_build_object('roundUuid', ${round.uuid}::text),
            ${now.toISOString()}::timestamptz AT TIME ZONE 'UTC',
            (SELECT "descriptionMentionRevision" FROM "Task"
              WHERE ${round.targetType} = 'task' AND "uuid" = ${round.targetUuid} AND "companyUuid" = ${round.companyUuid}
             UNION ALL
             SELECT "descriptionMentionRevision" FROM "Idea"
              WHERE ${round.targetType} = 'idea' AND "uuid" = ${round.targetUuid} AND "companyUuid" = ${round.companyUuid})
          )
        `;
      }
    });
  } catch (error) {
    if ((error as { code?: string }).code !== "P2025") throw error;
    const current = await prisma.questionRound.findUnique({ where: { uuid: round.uuid }, select: { status: true } });
    throw closedRoundError(round.targetType as QuestionTargetType, current?.status ?? "closed");
  }
  const questions = await prisma.question.findMany({ where: { roundUuid: round.uuid } });
  return questions.filter((q) => q.required).every((q) => q.answeredAt !== null);
}

/** pending_answers → answered; false when the round had already left pending_answers. */
export function markAnswered(roundUuid: string): Promise<boolean> {
  return transitionRound(roundUuid, ["pending_answers"], { status: "answered" });
}

/**
 * Moves the round from one of `from` to the new state; false when it was no longer in `from`. With `openerUuid`
 * it is also false when the round has another opener by now: a hand-off or an assignment of its task gave it to
 * the new owner after the caller's opener check, and the previous owner must not close it any more.
 */
async function transitionRound(
  roundUuid: string,
  from: string[],
  data: { status: QuestionRoundStatus; resolvedAt?: Date; resolvedByUuid?: string; withdrawnAt?: Date },
  openerUuid?: string
): Promise<boolean> {
  const where = { uuid: roundUuid, status: { in: from }, ...(openerUuid ? { createdByUuid: openerUuid } : {}) };
  return didUpdate(prisma.questionRound.update({ where, data, select: { uuid: true } }));
}

/** Why a close changed nothing: the round has another opener by now (`notOpener`), or it left the state the caller read. */
async function closeRefused(companyUuid: string, roundUuid: string, actor: QuestionActor, notOpener: string): Promise<QuestionRoundError> {
  const { targetType, createdByUuid } = await loadRoundOrThrow(companyUuid, roundUuid);
  return targetType !== "idea" && createdByUuid !== actor.uuid
    ? new QuestionRoundError("NOT_OWNER", notOpener)
    : new QuestionRoundError("ROUND_CLOSED", "Round changed state; reload it");
}

/** Idea resolve/verify/skip: every round that is not already closed becomes `resolved`. */
export async function resolveTargetRounds(
  companyUuid: string,
  targetType: QuestionTargetType,
  targetUuid: string,
  actorUuid: string
): Promise<void> {
  const open = { status: { notIn: [...CLOSED_STATUSES] } };
  const rounds = await prisma.questionRound.findMany({ where: { companyUuid, targetType, targetUuid, ...open }, select: { uuid: true } });
  for (const { uuid } of rounds) {
    await didUpdate(prisma.questionRound.update({
      where: { uuid, ...open },
      data: { status: "resolved", resolvedAt: new Date(), resolvedByUuid: actorUuid },
      select: { uuid: true },
    }));
  }
}

// ===== Formatting =====

export interface QuestionRow {
  uuid: string;
  questionId: string;
  text: string;
  category: string;
  options: unknown;
  required: boolean;
  selectedOptionId: string | null;
  customText: string | null;
  answeredAt: Date | null;
  answeredByType: string | null;
  answeredByUuid: string | null;
  issueType: string | null;
  issueDescription: string | null;
}

export function formatQuestionResponse(q: QuestionRow): QuestionResponse {
  return {
    uuid: q.uuid,
    questionId: q.questionId,
    text: q.text,
    category: q.category,
    options: q.options as unknown as QuestionOption[],
    required: q.required,
    answer: q.answeredAt
      ? {
          selectedOptionId: q.selectedOptionId,
          customText: q.customText,
          answeredAt: q.answeredAt.toISOString(),
          answeredBy: { type: q.answeredByType!, uuid: q.answeredByUuid! },
        }
      : null,
    issue: q.issueType ? { type: q.issueType, description: q.issueDescription || "" } : null,
  };
}

export function formatQuestionRound(round: RoundRow): QuestionRoundResponse {
  return {
    uuid: round.uuid,
    targetType: round.targetType as QuestionTargetType,
    targetUuid: round.targetUuid,
    roundNumber: round.roundNumber,
    status: round.status as QuestionRoundStatus,
    isAppended: round.isAppended,
    createdBy: { type: round.createdByType, uuid: round.createdByUuid },
    addressees: Array.isArray(round.addressees) ? (round.addressees as unknown as Addressee[]) : [],
    validatedAt: round.validatedAt?.toISOString() ?? null,
    resolvedAt: round.resolvedAt?.toISOString() ?? null,
    resolvedByUuid: round.resolvedByUuid ?? null,
    withdrawnAt: round.withdrawnAt?.toISOString() ?? null,
    createdAt: round.createdAt.toISOString(),
    questions: round.questions.map(formatQuestionResponse),
  };
}

// ===== Public contract =====

async function loadRoundOrThrow(companyUuid: string, roundUuid: string): Promise<RoundRow> {
  const round = await findRoundWithQuestions(roundUuid);
  if (!round || round.companyUuid !== companyUuid) {
    throw new QuestionRoundError("ROUND_NOT_FOUND", `Question round '${roundUuid}' not found`);
  }
  return round;
}

async function projectUuidOf(companyUuid: string, targetType: QuestionTargetType, targetUuid: string): Promise<string> {
  const where = { uuid: targetUuid, companyUuid };
  const select = { projectUuid: true } as const;
  const row =
    targetType === "idea" ? await prisma.idea.findFirst({ where, select })
    : targetType === "task" ? await prisma.task.findFirst({ where, select })
    : targetType === "proposal" ? await prisma.proposal.findFirst({ where, select })
    : await prisma.document.findFirst({ where, select });
  return row?.projectUuid ?? "";
}

async function emitTargetChange(
  companyUuid: string,
  targetType: QuestionTargetType,
  targetUuid: string,
  actorUuid: string,
  projectUuid?: string
) {
  eventBus.emitChange({
    companyUuid,
    projectUuid: projectUuid ?? (await projectUuidOf(companyUuid, targetType, targetUuid)),
    entityType: targetType,
    entityUuid: targetUuid,
    action: "updated",
    actorUuid,
  });
}

export type QuestionRoundActivity =
  | "questions_opened"
  | "questions_answered"
  | "questions_resolved"
  | "questions_withdrawn";

/** Logs a non-Idea round lifecycle activity; the notification listener keys on `${targetType}:${action}`. */
async function recordRoundActivity(
  companyUuid: string,
  round: Pick<RoundRow, "uuid" | "targetType" | "targetUuid" | "roundNumber" | "createdByType" | "createdByUuid">,
  action: QuestionRoundActivity,
  actor: QuestionActor,
  projectUuid: string,
  extra: Record<string, unknown> = {}
) {
  await createActivity({
    companyUuid,
    projectUuid,
    targetType: round.targetType as Exclude<QuestionTargetType, "idea">,
    targetUuid: round.targetUuid,
    actorType: actor.type,
    actorUuid: actor.uuid,
    action,
    value: {
      roundUuid: round.uuid,
      roundNumber: round.roundNumber,
      opener: { type: round.createdByType, uuid: round.createdByUuid },
      ...extra,
    },
  });
}

export async function openRound({
  companyUuid,
  targetType,
  targetUuid,
  questions,
  addressees,
  actor,
  depth,
}: {
  companyUuid: string;
  targetType: QuestionTargetType;
  targetUuid: string;
  questions: QuestionInput[];
  addressees?: Addressee[];
  actor: QuestionActor;
  depth?: ElaborationDepth;
}): Promise<QuestionRoundResponse> {
  assertTargetType(targetType);
  validateQuestionsFormat(questions);
  const named = validateAddressees(addressees);
  if (depth !== undefined && targetType !== "idea") {
    throw new QuestionRoundError("INVALID_PARAM", "depth applies to Idea rounds only");
  }
  if (actor.type === "user" && (!named || named.length === 0)) {
    throw new QuestionRoundError("INVALID_PARAM", "A human opener must name addressees");
  }

  const target = await loadTarget(companyUuid, targetType, targetUuid);
  if (!(await canOpenLoaded(companyUuid, target, actor))) throw notOwner(targetType);
  if (named) await assertAddresseesExist(companyUuid, named);
  const effectiveAddressees = named
    ? dedupeAddressees(named, actor.uuid)
    : await defaultAddressees(companyUuid, target, actor);
  const selfOnly = actor.type === "agent" && !!named?.length
    && named.every((a) => a.type === "agent" && a.uuid === actor.uuid);

  const existing = await countRounds(companyUuid, targetType, targetUuid);
  if (existing >= MAX_ROUNDS_PER_TARGET) {
    throw new QuestionRoundError("INVALID_PARAM", `Maximum ${MAX_ROUNDS_PER_TARGET} question rounds per ${targetType}`);
  }

  if (targetType === "idea") {
    const idea = await prisma.idea.findFirst({ where: { uuid: targetUuid, companyUuid }, select: { status: true, elaborationDepth: true } });
    if (idea?.status !== "elaborating" && idea?.status !== "elaborated") {
      throw new QuestionRoundError("INVALID_PARAM", `Cannot open a round on an Idea in status '${idea?.status}'; claim it first`);
    }
    const started = await elaborationService.startElaboration({
      companyUuid,
      ideaUuid: targetUuid,
      actorUuid: actor.uuid,
      actorType: actor.type,
      depth: depth ?? ((idea?.elaborationDepth as ElaborationDepth | null) || "standard"),
      questions,
      addressees: effectiveAddressees,
      selfOnly,
    });
    return formatQuestionRound(await loadRoundOrThrow(companyUuid, started.uuid));
  }

  const fields = { companyUuid, targetUuid, roundNumber: existing + 1, questions, actor, addressees: effectiveAddressees, selfOnly };
  // Only a task changes hands with its rounds, so only a task needs its owner checked again when the round is saved.
  const round = targetType === "task" ? await createTaskRound(fields) : await createRound({ ...fields, targetType });
  await recordRoundActivity(companyUuid, round, "questions_opened", actor, target.projectUuid, {
    addressees: effectiveAddressees,
  });
  await emitTargetChange(companyUuid, targetType, targetUuid, actor.uuid, target.projectUuid);
  return formatQuestionRound(round);
}

export async function answerRound({
  companyUuid,
  roundUuid,
  targetType,
  targetUuid,
  answers,
  actor,
}: {
  companyUuid: string;
  roundUuid?: string;
  targetType: QuestionTargetType;
  targetUuid: string;
  answers: AnswerInput[];
  actor: QuestionActor;
}): Promise<{ round: QuestionRoundResponse; becameAnswered: boolean }> {
  assertTargetType(targetType);
  if (!Array.isArray(answers) || answers.length === 0) {
    throw new QuestionRoundError("INVALID_PARAM", "At least 1 answer is required");
  }
  const resolvedRoundUuid = roundUuid ?? (await findActiveRoundUuid(companyUuid, targetType, targetUuid));
  const round = await loadRoundOrThrow(companyUuid, resolvedRoundUuid);
  if (round.targetType !== targetType || round.targetUuid !== targetUuid) {
    throw new QuestionRoundError("ROUND_NOT_FOUND", `Question round '${resolvedRoundUuid}' not found on this ${targetType}`);
  }
  if (!openStatusesFor(targetType).includes(round.status)) {
    throw closedRoundError(targetType, round.status);
  }

  if (targetType === "idea") {
    const { becameAnswered } = await elaborationService.answerIdeaRound({
      companyUuid,
      ideaUuid: targetUuid,
      roundUuid: resolvedRoundUuid,
      actorUuid: actor.uuid,
      actorType: actor.type,
      answers,
    });
    return { round: formatQuestionRound(await loadRoundOrThrow(companyUuid, resolvedRoundUuid)), becameAnswered };
  }

  if (round.status === "answered") {
    const taken = answers.find((a) => round.questions.find((q) => q.questionId === a.questionId)?.answeredAt);
    if (taken) {
      throw new QuestionRoundError("INVALID_PARAM", `Question '${taken.questionId}' is already answered`);
    }
  }
  const sourceProjectUuid = actor.type === "user" ? await projectUuidOf(companyUuid, targetType, targetUuid) : "";
  const allRequiredAnswered = await applyAnswers(round, answers, actor, openStatusesFor(targetType), sourceProjectUuid);
  const becameAnswered = allRequiredAnswered && (await markAnswered(round.uuid));
  const projectUuid = await projectUuidOf(companyUuid, targetType, targetUuid);
  if (projectUuid) {
    // markAnswered succeeds for exactly one caller, so the opener hears about the round once.
    if (becameAnswered) {
      await recordRoundActivity(companyUuid, round, "questions_answered", actor, projectUuid,
        actor.type === "user" ? { answerRecorded: true } : {});
    }
    await emitTargetChange(companyUuid, targetType, targetUuid, actor.uuid, projectUuid);
  }
  return { round: formatQuestionRound(await loadRoundOrThrow(companyUuid, round.uuid)), becameAnswered };
}

export async function resolveRound({
  companyUuid,
  roundUuid,
  actor,
}: {
  companyUuid: string;
  roundUuid: string;
  actor: QuestionActor;
}): Promise<QuestionRoundResponse> {
  const round = await loadRoundOrThrow(companyUuid, roundUuid);
  if (round.targetType === "idea") {
    throw new QuestionRoundError("INVALID_PARAM", "Idea rounds are resolved by resolving the Idea's elaboration");
  }
  if (CLOSED_STATUSES.includes(round.status)) {
    throw new QuestionRoundError("ROUND_CLOSED", `Round is already '${round.status}'`);
  }
  const notOpener = "Only the opener can resolve this question round";
  if (round.createdByUuid !== actor.uuid) {
    throw new QuestionRoundError("NOT_OWNER", notOpener);
  }
  if (round.status !== "answered") {
    throw new QuestionRoundError("INVALID_PARAM", "Round still has unanswered required questions; withdraw it instead");
  }
  const resolved = { status: "resolved", resolvedAt: new Date(), resolvedByUuid: actor.uuid } as const;
  if (!(await transitionRound(roundUuid, ["answered"], resolved, actor.uuid))) {
    throw await closeRefused(companyUuid, roundUuid, actor, notOpener);
  }
  const targetType = round.targetType as QuestionTargetType;
  const projectUuid = await projectUuidOf(companyUuid, targetType, round.targetUuid);
  await recordRoundActivity(companyUuid, round, "questions_resolved", actor, projectUuid);
  await emitTargetChange(companyUuid, targetType, round.targetUuid, actor.uuid, projectUuid);
  return formatQuestionRound(await loadRoundOrThrow(companyUuid, roundUuid));
}

export async function withdrawRound({
  companyUuid,
  roundUuid,
  actor,
  actorIsIdeaAdmin = false,
}: {
  companyUuid: string;
  roundUuid: string;
  actor: QuestionActor;
  actorIsIdeaAdmin?: boolean;
}): Promise<QuestionRoundResponse> {
  const round = await loadRoundOrThrow(companyUuid, roundUuid);
  const targetType = round.targetType as QuestionTargetType;
  const isIdea = targetType === "idea";
  if (!openStatusesFor(targetType).includes(round.status)) {
    throw new QuestionRoundError("ROUND_CLOSED", `Round is '${round.status}' and can no longer be withdrawn`);
  }
  const permitted = isIdea
    ? await canOpenRound({ companyUuid, targetType, targetUuid: round.targetUuid }, actor, { action: "close", actorIsIdeaAdmin })
    : round.createdByUuid === actor.uuid;
  const notOpener = "Only the opener can withdraw this question round";
  if (!permitted) {
    throw new QuestionRoundError("NOT_OWNER", notOpener);
  }
  // An Idea round is closed by whoever may close rounds on the Idea, so its opener is not part of the condition.
  const withdrawn = { status: "withdrawn", withdrawnAt: new Date() } as const;
  if (!(await transitionRound(roundUuid, openStatusesFor(targetType), withdrawn, isIdea ? undefined : actor.uuid))) {
    throw await closeRefused(companyUuid, roundUuid, actor, notOpener);
  }
  const projectUuid = await projectUuidOf(companyUuid, targetType, round.targetUuid);
  if (isIdea) await elaborationService.syncIdeaAfterWithdraw(companyUuid, round.targetUuid);
  else await recordRoundActivity(companyUuid, round, "questions_withdrawn", actor, projectUuid);
  await emitTargetChange(companyUuid, targetType, round.targetUuid, actor.uuid, projectUuid);
  return formatQuestionRound(await loadRoundOrThrow(companyUuid, roundUuid));
}

export async function getRounds({
  companyUuid,
  targetType,
  targetUuid,
}: {
  companyUuid: string;
  targetType: QuestionTargetType;
  targetUuid: string;
}): Promise<QuestionRoundResponse[]> {
  assertTargetType(targetType);
  const rounds = await listRounds(companyUuid, targetType, targetUuid);
  return rounds.map(formatQuestionRound);
}

/** Every round on a target plus its open round (pending first, as findActiveRoundUuid picks), from one read. */
export async function getQuestionState(params: {
  companyUuid: string;
  targetType: QuestionTargetType;
  targetUuid: string;
}): Promise<{ open: boolean; pendingRoundUuid: string | null; rounds: QuestionRoundResponse[] }> {
  const rounds = await getRounds(params);
  const pending = openStatusesFor(params.targetType)
    .map((status) => rounds.find((r) => r.status === status))
    .find(Boolean);
  return { open: Boolean(pending), pendingRoundUuid: pending?.uuid ?? null, rounds };
}

export async function hasOpenRound(
  targetType: QuestionTargetType,
  targetUuid: string,
  companyUuid: string
): Promise<OpenRoundState> {
  assertTargetType(targetType);
  const roundUuid = await findOpenRoundUuid(targetType, targetUuid, companyUuid);
  return roundUuid ? { open: true, roundUuid } : { open: false };
}
