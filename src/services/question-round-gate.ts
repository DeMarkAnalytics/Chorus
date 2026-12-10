// src/services/question-round-gate.ts
// Open-round lookups for lifecycle gates; kept free of the round service so task and proposal services can import it.

import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { ApiError } from "@/lib/api-handler";
import { Prisma } from "@/generated/prisma/client";
import { openStatusesFor, type QuestionTargetType } from "@/types/question-round";

export class OpenQuestionRoundError extends ApiError {
  constructor(public readonly roundUuid: string, targetType: string, targetUuid: string, public readonly roundNumber: number) {
    super(
      "OPEN_QUESTION_ROUND",
      `OPEN_QUESTION_ROUND: question round ${roundUuid} on this ${targetType} is still open; its opener must resolve or withdraw it first`,
      409,
      { roundUuid, roundNumber, targetType, targetUuid }
    );
    this.name = "OpenQuestionRoundError";
  }
}

/** The target's open round, a pending one before an answered one; null when none is open. */
export async function findOpenRoundUuid(
  targetType: QuestionTargetType,
  targetUuid: string,
  companyUuid: string,
  db: Pick<ExtendedTransactionClient, "questionRound"> = prisma
): Promise<string | null> {
  return (await findOpenRound(targetType, targetUuid, companyUuid, db))?.uuid ?? null;
}

async function findOpenRound(
  targetType: QuestionTargetType,
  targetUuid: string,
  companyUuid: string,
  db: Pick<ExtendedTransactionClient, "questionRound">
) {
  const rounds = await db.questionRound.findMany({
    where: { targetType, targetUuid, companyUuid, status: { in: openStatusesFor(targetType) } },
    orderBy: { roundNumber: "asc" },
    select: { uuid: true, status: true, roundNumber: true },
  });
  return rounds.find((r) => r.status === "pending_answers") ?? rounds[0] ?? null;
}

/** Refuses a Task to_verify or Proposal submit while a round on it is open. Documents never block. */
export async function assertNoOpenRound(
  targetType: "task" | "proposal",
  targetUuid: string,
  companyUuid: string,
  db: Pick<ExtendedTransactionClient, "questionRound"> = prisma
): Promise<void> {
  const round = await findOpenRound(targetType, targetUuid, companyUuid, db);
  if (round) throw new OpenQuestionRoundError(round.uuid, targetType, targetUuid, round.roundNumber);
}

const TARGET_TABLES: Record<QuestionTargetType, string> = {
  idea: '"Idea"',
  task: '"Task"',
  proposal: '"Proposal"',
  document: '"Document"',
};

/** UUIDs of a project's targets of one type that have an open round, for the board and list badges. */
export async function listOpenRoundTargetUuids(
  companyUuid: string,
  projectUuid: string,
  targetType: QuestionTargetType
): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ targetUuid: string }[]>`
    SELECT DISTINCT qr."targetUuid"
    FROM "QuestionRound" qr
    JOIN ${Prisma.raw(TARGET_TABLES[targetType])} t ON t."uuid" = qr."targetUuid"
    WHERE qr."companyUuid" = ${companyUuid} AND qr."targetType" = ${targetType}
      AND qr."status" IN (${Prisma.join(openStatusesFor(targetType))})
      AND t."companyUuid" = ${companyUuid} AND t."projectUuid" = ${projectUuid}`;
  return rows.map((r) => r.targetUuid);
}
