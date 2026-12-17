"use server";

import { revalidatePath } from "next/cache";
import { getServerAuthContext } from "@/lib/auth-server";
import { prisma } from "@/lib/prisma";
import logger from "@/lib/logger";
import { denyUnlessEntityAccess, denyUnlessProjectAccess } from "@/lib/project-access-action";
import { areIds, areValidAnswers } from "@/lib/action-args";
import { resolveEntityProjectUuid } from "@/services/project-access.service";
import {
  answerRound,
  getQuestionState,
  resolveRound,
  withdrawRound,
  QuestionRoundError,
} from "@/services/question-round.service";
import { listOpenRoundTargetUuids } from "@/services/question-round-gate";
import {
  isQuestionTargetType,
  type QuestionRoundActionErrorCode,
  type QuestionRoundResponse,
  type QuestionTargetType,
} from "@/types/question-round";
import type { AnswerInput } from "@/types/elaboration";

// Idea rounds stay on the elaboration actions; these serve Task, Proposal and Document targets.
export type PanelTargetType = Exclude<QuestionTargetType, "idea">;

// `error` is English for logs; clients translate `code`.
type ActionFailure = { success: false; code: QuestionRoundActionErrorCode; error: string };
type ActionResult<T> = { success: true; data: T } | ActionFailure;

const fail = (code: QuestionRoundActionErrorCode, error: string): ActionFailure => ({ success: false, code, error });
const UNAUTHORIZED = fail("UNAUTHORIZED", "Unauthorized");
const INVALID_TARGET = fail("INVALID_TARGET", "Invalid target type");
const INVALID_ARGS = fail("INVALID_ARGS", "Invalid arguments");
// Project access reports a missing (or hidden) target as "<Entity> not found".
const denial = (denied: { error: string }) =>
  fail(denied.error.endsWith("not found") ? "NOT_FOUND" : "ACCESS_DENIED", denied.error);

export interface QuestionRoundsData {
  rounds: QuestionRoundResponse[];
  open: boolean;
  pendingRoundUuid: string | null;
  viewer: { type: string; uuid: string };
}

function isPanelTarget(value: unknown): value is PanelTargetType {
  return isQuestionTargetType(value) && value !== "idea";
}

function failure(error: unknown, fallback: string): ActionFailure {
  if (error instanceof QuestionRoundError) return fail(error.code, error.message);
  logger.error({ err: error }, fallback);
  return fail("FAILED", fallback);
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
  if (!auth) return UNAUTHORIZED;
  if (!isPanelTarget(targetType)) return INVALID_TARGET;
  if (!areIds(targetUuid)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, targetType, targetUuid, "viewer");
  if (denied) return denial(denied);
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
  if (!auth) return UNAUTHORIZED;
  if (!isPanelTarget(targetType)) return INVALID_TARGET;
  if (!areIds(targetUuid, roundUuid) || !areValidAnswers(answers)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, targetType, targetUuid, "editor");
  if (denied) return denial(denied);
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
      return fail("ROUND_NOT_FOUND", "Question round not found");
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
  if (!auth) return UNAUTHORIZED;
  if (!isPanelTarget(targetType)) return INVALID_TARGET;
  if (!areIds(targetUuid, roundUuid)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, targetType, targetUuid, "editor");
  if (denied) return denial(denied);
  return closeRound(resolveRound, "Failed to resolve question round", auth, targetType, targetUuid, roundUuid);
}

export async function withdrawQuestionRoundAction(
  targetType: PanelTargetType,
  targetUuid: string,
  roundUuid: string
): Promise<ActionResult<QuestionRoundResponse>> {
  const auth = await getServerAuthContext();
  if (!auth) return UNAUTHORIZED;
  if (!isPanelTarget(targetType)) return INVALID_TARGET;
  if (!areIds(targetUuid, roundUuid)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, targetType, targetUuid, "editor");
  if (denied) return denial(denied);
  return closeRound(withdrawRound, "Failed to withdraw question round", auth, targetType, targetUuid, roundUuid);
}

/** Target UUIDs in a project with an open round, for the "questions pending" badge. */
export async function getOpenQuestionTargetsAction(
  projectUuid: string,
  targetType: QuestionTargetType
): Promise<ActionResult<string[]>> {
  const auth = await getServerAuthContext();
  if (!auth) return UNAUTHORIZED;
  if (!isQuestionTargetType(targetType)) return INVALID_TARGET;
  if (!areIds(projectUuid)) return INVALID_ARGS;
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return denial(denied);
  try {
    return { success: true, data: await listOpenRoundTargetUuids(auth.companyUuid, projectUuid, targetType) };
  } catch (error) {
    return failure(error, "Failed to load pending questions");
  }
}
