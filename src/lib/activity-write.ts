import type { ActivityAction } from "@/lib/activity-text";
import type { Prisma } from "@/generated/prisma/client";
import type { ExtendedTransactionClient } from "@/lib/prisma";

type ActivityDb = Pick<ExtendedTransactionClient, "activity">;
type ActivityInsert<T> = T & { action: ActivityAction };

export type ActivityInsertArgs = { data: ActivityInsert<Prisma.ActivityUncheckedCreateInput> };

export function insertActivity(db: ActivityDb, args: ActivityInsertArgs) {
  return db.activity.create(args);
}

export function insertActivities(db: ActivityDb, args: { data: ActivityInsert<Prisma.ActivityCreateManyInput>[] }) {
  return db.activity.createMany(args);
}
