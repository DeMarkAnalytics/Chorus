// src/services/question-round-gate.ts
// Open-round lookups for lifecycle gates; kept free of the round service so task and proposal services can import it.

import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { ApiError } from "@/lib/api-handler";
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

/** UUIDs of a project's targets of one type that have an open round, for the board and list badges. */
export async function listOpenRoundTargetUuids(
  companyUuid: string,
  projectUuid: string,
  targetType: QuestionTargetType
): Promise<string[]> {
  const rows = await prisma.questionRound.findMany({
    where: { companyUuid, targetType, status: { in: openStatusesFor(targetType) } },
    select: { targetUuid: true },
    distinct: ["targetUuid"],
  });
  if (rows.length === 0) return [];
  const where = { companyUuid, projectUuid, uuid: { in: rows.map((r) => r.targetUuid) } };
  const select = { uuid: true } as const;
  const inProject =
    targetType === "task" ? await prisma.task.findMany({ where, select })
    : targetType === "proposal" ? await prisma.proposal.findMany({ where, select })
    : targetType === "document" ? await prisma.document.findMany({ where, select })
    : await prisma.idea.findMany({ where, select });
  return inProject.map((t) => t.uuid);
}
