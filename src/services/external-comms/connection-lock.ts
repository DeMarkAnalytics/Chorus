import { createDedicatedDatabaseClient } from "@/lib/prisma";
import type { SocketWatchdog } from "./watchdog";

type InboundSnapshot = ReturnType<SocketWatchdog["snapshot"]> & { lastInboundAt?: Date };

export async function acquireExternalConnectionLock(
  provider: string,
  client = createDedicatedDatabaseClient(),
) {
  const ownership = new AbortController();
  const loseOwnership = () => ownership.abort();
  client.on("error", loseOwnership);
  client.on("end", loseOwnership);

  try {
    await client.connect();
    await client.query(
      'INSERT INTO "ExternalConnectionLock" ("provider") VALUES ($1) ON CONFLICT DO NOTHING',
      [provider],
    );
    // A session lock on the deployment row avoids holding an open transaction for the socket lifetime.
    const result = await client.query<{ locked: boolean }>(`
      SELECT pg_try_advisory_lock(hashtext('chorus-external-comms'), hashtext("provider")) AS locked
      FROM "ExternalConnectionLock" WHERE "provider" = $1
    `, [provider]);
    if (!result.rows[0]?.locked) {
      await client.end();
      return undefined;
    }

    return {
      signal: ownership.signal,
      async check() {
        try {
          await client.query("SELECT 1");
        } catch {
          loseOwnership();
        }
      },
      async publishHealth(health: InboundSnapshot) {
        if (ownership.signal.aborted) return;
        try {
          await client.query(
            `UPDATE "ExternalConnectionLock"
             SET "inboundState" = $2, "inboundConnected" = $3, "inboundUpdatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
                 "lastInboundAt" = COALESCE($4, "lastInboundAt"), "socketErrorCount" = $5,
                 "lastRebuildAt" = COALESCE($6, "lastRebuildAt")
             WHERE "provider" = $1`,
            [provider, health.state, health.connected, health.lastInboundAt?.toISOString(), health.errorCount, health.lastRebuildAt?.toISOString()],
          );
        } catch {
          loseOwnership();
        }
      },
      close: () => client.end(),
    };
  } catch (error) {
    await client.end();
    throw error;
  }
}
