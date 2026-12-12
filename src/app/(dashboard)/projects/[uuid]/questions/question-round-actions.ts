"use server";

import { revalidatePath } from "next/cache";
import { getServerAuthContext } from "@/lib/auth-server";
import { prisma } from "@/lib/prisma";
import logger from "@/lib/logger";
import { denyUnlessEntityAccess, denyUnlessProjectAccess } from "@/lib/project-access-action";
import { resolveEntityProjectUuid } from "@/services/project-access.service";
import {
  answerRound,
  getQuestionState,
  resolveRound,
  withdrawRound,
  QuestionRoundError,
} from "@/services/question-round.service";
import { listOpenRoundTargetUuids } from "@/services/question-round-gate";
import { isQuestionTargetType, type QuestionRoundResponse, type QuestionTargetType } from "@/types/question-round";
import type { AnswerInput } from "@/types/elaboration";

// Idea rounds stay on the elaboration actions; these serve Task, Proposal and Document targets.
export type PanelTargetType = Exclude<QuestionTargetType, "idea">;

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

export interface QuestionRoundsData {
  rounds: QuestionRoundResponse[];
  open: boolean;
  pendingRoundUuid: string | null;
  viewer: { type: string; uuid: string };
}

function isPanelTarget(value: unknown): value is PanelTargetType {
  return isQuestionTargetType(value) && value !== "idea";
}

// Server actions take client-supplied values, so a non-string id could reach Prisma as a filter object.
const MAX_ANSWERS = 200;
const MAX_CUSTOM_TEXT = 10_000;
const MAX_OPTION_ID = 200;

function areStrings(...values: unknown[]): boolean {
  return values.every((v) => typeof v === "string" && v.length > 0);
}

function areValidAnswers(answers: unknown): answers is AnswerInput[] {
  const nullableString = (v: unknown, max: number) => v === null || (typeof v === "string" && v.length <= max);
  return (
    Array.isArray(answers) &&
    answers.length <= MAX_ANSWERS &&
    answers.every(
      (a) =>
        !!a &&
        typeof a.questionId === "string" &&
        nullableString(a.selectedOptionId, MAX_OPTION_ID) &&
        nullableString(a.customText, MAX_CUSTOM_TEXT)
    )
  );
}

const INVALID_ARGS = { success: false, error: "Invalid arguments" } as const;

function failure(error: unknown, fallback: string): { success: false; error: string } {
  if (error instanceof QuestionRoundError) return { success: false, error: error.message };
  logger.error({ err: error }, fallback);
  return { success: false, error: fallback };
}

const DETAIL_PATHS: Record<PanelTargetType, (projectUuid: string, uuid: string) => string[]> = {
  task: (p, uuid) => [`/projects/${p}/tasks`, `/projects/${p}/tasks/${uuid}`],
  proposal: (p, uuid) => [`/projects/${p}/proposals`, `/projects/${p}/proposals/${uuid}`],
  document: (p, uuid) => [`/projects/${p}/documents`, `/projects/${p}/documents/${uuid}`],
};

async function revalidateTarget(companyUuid: string, targetType: PanelTargetType, targetUuid: string) {
  const projectUuid = await resolveEntityProjectUuid(companyUuid, targetType, targetUuid);
  if (projectUuid) DETAIL_PATHS[targetType](projectUuid, targetUuid).forEach((path) => revalidatePath(path));
}

/** Guards a round mutation: the round must belong to the target the caller has editor access to. */
async function roundOnTarget(companyUuid: string, targetType: PanelTargetType, targetUuid: string, roundUuid: string) {
  return prisma.questionRound.findFirst({
    where: { uuid: roundUuid, companyUuid, targetType, targetUuid },
    select: { uuid: true },
  });
}

export async function getQuestionRoundsAction(
  targetType: PanelTargetType,
  targetUuid: string
): Promise<ActionResult<QuestionRoundsData>> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  if (!isPanelTarget(targetType)) return { success: false, error: "Invalid target type" };
  if (!areStrings(targetUuid)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, targetType, targetUuid, "viewer");
  if (denied) return denied;
  try {
    const state = await getQuestionState({ companyUuid: auth.companyUuid, targetType, targetUuid });
    return { success: true, data: { ...state, viewer: { type: auth.type, uuid: auth.actorUuid } } };
  } catch (error) {
    return failure(error, "Failed to load questions");
  }
}

export async function answerQuestionRoundAction(
  targetType: PanelTargetType,
  targetUuid: string,
  roundUuid: string,
  answers: AnswerInput[]
): Promise<ActionResult<QuestionRoundResponse>> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  if (!isPanelTarget(targetType)) return { success: false, error: "Invalid target type" };
  if (!areStrings(targetUuid, roundUuid) || !areValidAnswers(answers)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, targetType, targetUuid, "editor");
  if (denied) return denied;
  try {
    const { round } = await answerRound({
      companyUuid: auth.companyUuid,
      targetType,
      targetUuid,
      roundUuid,
      answers,
      actor: { type: auth.type, uuid: auth.actorUuid },
    });
    await revalidateTarget(auth.companyUuid, targetType, targetUuid);
    return { success: true, data: round };
  } catch (error) {
    return failure(error, "Failed to submit answers");
  }
}

async function closeRound(
  close: typeof resolveRound | typeof withdrawRound,
  fallback: string,
  auth: { companyUuid: string; type: string; actorUuid: string },
  targetType: PanelTargetType,
  targetUuid: string,
  roundUuid: string
): Promise<ActionResult<QuestionRoundResponse>> {
  try {
    if (!(await roundOnTarget(auth.companyUuid, targetType, targetUuid, roundUuid))) {
      return { success: false, error: "Question round not found" };
    }
    const params = { companyUuid: auth.companyUuid, roundUuid, actor: { type: auth.type, uuid: auth.actorUuid } };
    const round = await close(params);
    await revalidateTarget(auth.companyUuid, targetType, targetUuid);
    return { success: true, data: round };
  } catch (error) {
    return failure(error, fallback);
  }
}

export async function resolveQuestionRoundAction(
  targetType: PanelTargetType,
  targetUuid: string,
  roundUuid: string
): Promise<ActionResult<QuestionRoundResponse>> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  if (!isPanelTarget(targetType)) return { success: false, error: "Invalid target type" };
  if (!areStrings(targetUuid, roundUuid)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, targetType, targetUuid, "editor");
  if (denied) return denied;
  return closeRound(resolveRound, "Failed to resolve question round", auth, targetType, targetUuid, roundUuid);
}

export async function withdrawQuestionRoundAction(
  targetType: PanelTargetType,
  targetUuid: string,
  roundUuid: string
): Promise<ActionResult<QuestionRoundResponse>> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  if (!isPanelTarget(targetType)) return { success: false, error: "Invalid target type" };
  if (!areStrings(targetUuid, roundUuid)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, targetType, targetUuid, "editor");
  if (denied) return denied;
  return closeRound(withdrawRound, "Failed to withdraw question round", auth, targetType, targetUuid, roundUuid);
}

/** Target UUIDs in a project with an open round, for the "questions pending" badge. */
export async function getOpenQuestionTargetsAction(
  projectUuid: string,
  targetType: QuestionTargetType
): Promise<ActionResult<string[]>> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  if (!isQuestionTargetType(targetType)) return { success: false, error: "Invalid target type" };
  if (!areStrings(projectUuid)) return INVALID_ARGS;
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return denied;
  try {
    return { success: true, data: await listOpenRoundTargetUuids(auth.companyUuid, projectUuid, targetType) };
  } catch (error) {
    return failure(error, "Failed to load pending questions");
  }
}
