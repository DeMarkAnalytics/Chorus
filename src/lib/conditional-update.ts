import { isPrismaNotFound } from "@/lib/errors";

/**
 * Awaits a one-row `update` whose `where` also holds a condition, and tells whether it changed the row.
 * Use this, not the count of `updateMany`: on PostgreSQL that checks the condition in a separate SELECT,
 * so two callers at once can both get a count of 1.
 */
export async function didUpdate(update: PromiseLike<unknown>): Promise<boolean> {
  try {
    await update;
    return true;
  } catch (error) {
    if (isPrismaNotFound(error)) return false;
    throw error;
  }
}
