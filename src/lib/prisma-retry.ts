// src/lib/prisma-retry.ts
// A PostgreSQL serialization failure can surface as P2010 when it comes from a
// raw query, such as SELECT FOR UPDATE. Model writes can report P2034 instead.
export function isWriteConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  if (error.code === "P2034") return true;
  const meta = (error as { meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } } }).meta;
  return error.code === "P2010" && meta?.driverAdapterError?.cause?.originalCode === "40001";
}

export interface WriteConflictRetryOptions {
  /** Total tries, including the first (default 4 — the first try plus 3 retries). */
  attempts?: number;
  /** Delay before retry n is baseDelayMs × 2^(n-1), plus up to baseDelayMs of jitter. */
  baseDelayMs?: number;
  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Retry a rolled-back write conflict with exponential backoff and rethrow the last error. */
export async function retryOnWriteConflict<T>(work: () => Promise<T>, options: WriteConflictRetryOptions = {}): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 4);
  const baseDelayMs = options.baseDelayMs ?? 25;
  const sleep = options.sleep ?? defaultSleep;
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= attempts || !isWriteConflict(error)) throw error;
      await sleep(baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * baseDelayMs));
    }
  }
}
