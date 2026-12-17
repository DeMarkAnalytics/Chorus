import { createDedicatedDatabaseClient } from "@/lib/prisma";
import type { HealthNotice, SocketWatchdog } from "./watchdog";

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

    // An old healthy snapshot can only survive an unclean release of the previous owner.
    const takeover = await client.query<{ inboundState: "starting" | "unhealthy" }>(`
      UPDATE "ExternalConnectionLock"
      SET "inboundState" = CASE WHEN "inboundState" IN ('healthy', 'unhealthy') THEN 'unhealthy' ELSE 'starting' END,
          "inboundConnected" = false, "inboundUpdatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
          "pendingHealthNotices" = CASE WHEN "inboundState" = 'healthy'
            THEN array_append("pendingHealthNotices", 'unhealthy') ELSE "pendingHealthNotices" END
      WHERE "provider" = $1
      RETURNING "inboundState"
    `, [provider]);

    return {
      signal: ownership.signal,
      initialHealth: takeover.rows[0].inboundState,
      async check() {
        try {
          await client.query("SELECT 1");
        } catch {
          loseOwnership();
        }
      },
      async publishHealth(health: InboundSnapshot, notices: HealthNotice[] = []) {
        if (ownership.signal.aborted) return;
        try {
          const result = await client.query(
            `UPDATE "ExternalConnectionLock"
             SET "inboundState" = $2, "inboundConnected" = $3, "inboundUpdatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
                 "lastInboundAt" = COALESCE($4, "lastInboundAt"), "socketErrorCount" = $5,
                 "lastRebuildAt" = COALESCE($6, "lastRebuildAt"),
                 "pendingHealthNotices" = "pendingHealthNotices" || $7::text[]
             WHERE "provider" = $1`,
            [provider, health.state, health.connected, health.lastInboundAt?.toISOString(), health.errorCount, health.lastRebuildAt?.toISOString(), notices],
          );
          if (!result.rowCount) loseOwnership();
        } catch {
          loseOwnership();
        }
      },
      async close() {
        try {
          if (!ownership.signal.aborted) await client.query(`
            UPDATE "ExternalConnectionLock"
            SET "inboundState" = 'starting', "inboundConnected" = false, "inboundUpdatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
            WHERE "provider" = $1 AND "inboundState" = 'healthy'
          `, [provider]);
        } finally {
          await client.end();
        }
      },
    };
  } catch (error) {
    await client.end();
    throw error;
  }
}
