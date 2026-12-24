import { isPrismaNotFound } from "@/lib/errors";

/** Tells whether a one-row conditional `update` changed the row. The count of `updateMany` cannot tell:
 *  on PostgreSQL it checks the condition in a separate SELECT, so two callers can both get 1. */
export async function didUpdate(update: PromiseLike<Record<string, unknown> & { count?: never }>): Promise<boolean> {
  try {
    await update;
    return true;
  } catch (error) {
    if (isPrismaNotFound(error)) return false;
    throw error;
  }
}
