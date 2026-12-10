// src/services/question-round-gate.ts
// Open-round lookups for lifecycle gates; kept free of the round service so task and proposal services can import it.

import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-handler";
import { openStatusesFor, type QuestionTargetType } from "@/types/question-round";

export class OpenQuestionRoundError extends ApiError {
  constructor(public readonly roundUuid: string, targetType: string, targetUuid: string) {
    super(
      "OPEN_QUESTION_ROUND",
      `OPEN_QUESTION_ROUND: question round ${roundUuid} on this ${targetType} is still open; its opener must resolve or withdraw it first`,
      409,
      { roundUuid, targetType, targetUuid }
    );
    this.name = "OpenQuestionRoundError";
  }
}

/** The target's open round, a pending one before an answered one; null when none is open. */
export async function findOpenRoundUuid(
  targetType: QuestionTargetType,
  targetUuid: string,
  companyUuid: string
): Promise<string | null> {
  for (const status of openStatusesFor(targetType)) {
    const round = await prisma.questionRound.findFirst({
      where: { targetType, targetUuid, companyUuid, status },
      orderBy: { roundNumber: "asc" },
      select: { uuid: true },
    });
    if (round) return round.uuid;
  }
  return null;
}

/** Refuses a Task to_verify or Proposal submit while a round on it is open. Documents never block. */
export async function assertNoOpenRound(
  targetType: "task" | "proposal",
  targetUuid: string,
  companyUuid: string
): Promise<void> {
  const roundUuid = await findOpenRoundUuid(targetType, targetUuid, companyUuid);
  if (roundUuid) throw new OpenQuestionRoundError(roundUuid, targetType, targetUuid);
}
