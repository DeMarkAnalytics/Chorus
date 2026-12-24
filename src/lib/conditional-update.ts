import { AsyncLocalStorage } from "node:async_hooks";
import { isPrismaNotFound } from "@/lib/errors";

// On globalThis because in development the Prisma client and its error handler outlive a reload of this module.
const shared = globalThis as unknown as { conditionalUpdate?: AsyncLocalStorage<true> };
const conditionalUpdate = (shared.conditionalUpdate ??= new AsyncLocalStorage<true>());

/** True while `didUpdate` runs its update, where "no record found" only means that another caller won. */
export const insideConditionalUpdate = () => conditionalUpdate.getStore() === true;

/** Tells whether a one-row conditional `update` changed the row. The count of `updateMany` cannot tell:
 *  on PostgreSQL it checks the condition in a separate SELECT, so two callers can both get 1. */
export async function didUpdate(update: PromiseLike<Record<string, unknown> & { count?: never }>): Promise<boolean> {
  try {
    // Prisma starts the query only when it is awaited, so it runs inside the context.
    await conditionalUpdate.run(true, async () => { await update; });
    return true;
  } catch (error) {
    if (isPrismaNotFound(error)) return false;
    throw error;
  }
}
