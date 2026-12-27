import type { ExtendedTransactionClient } from "@/lib/prisma";

type DescriptionDb = Pick<ExtendedTransactionClient, "task" | "idea">;

/** A nonlocking read observes the last committed description while a new edit is in progress. */
export async function visibleDescriptionRevision(
  db: DescriptionDb, companyUuid: string, targetType: string, targetUuid: string,
): Promise<number | undefined> {
  const where = { companyUuid, uuid: targetUuid };
  const select = { descriptionMentionRevision: true };
  const target = targetType === "task" ? await db.task.findUnique({ where, select })
    : targetType === "idea" ? await db.idea.findUnique({ where, select }) : null;
  return target?.descriptionMentionRevision;
}
