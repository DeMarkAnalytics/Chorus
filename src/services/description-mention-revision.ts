import logger from "@/lib/logger";
import type { ExtendedTransactionClient } from "@/lib/prisma";

type DescriptionDb = Pick<ExtendedTransactionClient, "task" | "idea">;

/** A nonlocking read observes the last committed description while a new edit is in progress. */
export async function visibleDescriptionRevision(
  db: DescriptionDb, companyUuid: string, targetType: string, targetUuid: string,
): Promise<number | undefined> {
  const where = { companyUuid, uuid: targetUuid };
  const select = { descriptionMentionRevision: true };
  const target = targetType === "task" ? await db.task.findFirst({ where, select })
    : targetType === "idea" ? await db.idea.findFirst({ where, select }) : null;
  return target?.descriptionMentionRevision;
}

/** Sample the database clock after the description transaction has returned. */
export async function confirmDescriptionVisible(
  db: Pick<ExtendedTransactionClient, "$queryRaw">,
): Promise<bigint | null> {
  try {
    const rows = await db.$queryRaw<{ visibleMicros: bigint }[]>`
      SELECT (EXTRACT(EPOCH FROM clock_timestamp()) * 1000000)::bigint AS "visibleMicros"
    `;
    return rows?.[0]?.visibleMicros ?? null;
  } catch (err) {
    logger.error({ err }, "Failed to confirm description edit visibility");
    return null;
  }
}
