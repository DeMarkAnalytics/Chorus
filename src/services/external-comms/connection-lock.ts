import { DatabaseError } from "pg";
import { createDedicatedDatabaseClient } from "@/lib/prisma";
import type { HealthNotice, Outage, SocketWatchdog } from "./watchdog";

type InboundSnapshot = ReturnType<SocketWatchdog["snapshot"]> & { lastInboundAt?: Date };

const ownershipQueryTimeout = 5_000;
// Allow the owner's 2 s poll, 5 s query and Slack socket shutdown before PostgreSQL releases the lock.
const lockSessionSettings = [
  "SET tcp_keepalives_idle = 10",
  "SET tcp_keepalives_interval = 5",
  "SET tcp_keepalives_count = 3",
  "SET tcp_user_timeout = 25000",
];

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
    for (const setting of lockSessionSettings) {
      try {
        await client.query(setting);
      } catch (error) {
        // An unsupported setting must not prevent Slack from starting.
        if (!(error instanceof DatabaseError) || error.severity !== "ERROR") throw error;
      }
    }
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

    // An old healthy snapshot can only survive an unclean release of the previous owner, so the outage started after it.
    // An unhealthy one without a start is from a version that reported every outage at once.
    const { rows: [{ since, reported }] } = await client.query<{ since: Date | null; reported: boolean }>(`
      UPDATE "ExternalConnectionLock"
      SET "inboundState" = CASE WHEN "inboundState" IN ('healthy', 'unhealthy') THEN 'unhealthy' ELSE 'starting' END,
          "inboundConnected" = false, "inboundUpdatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
          "unhealthySince" = CASE "inboundState" WHEN 'healthy' THEN "inboundUpdatedAt"
            WHEN 'unhealthy' THEN COALESCE("unhealthySince", "inboundUpdatedAt") END,
          "unhealthyReported" = CASE "inboundState"
            WHEN 'unhealthy' THEN "unhealthySince" IS NULL OR "unhealthyReported" ELSE false END
      WHERE "provider" = $1
      RETURNING "unhealthySince" AT TIME ZONE 'UTC' AS since, "unhealthyReported" AS reported
    `, [provider]);
    const outage: Outage | undefined = since ? { since, reported } : undefined;

    // pg resolves DATABASE_URL overrides in connectionParameters.
    const { connectionParameters } = client as typeof client & {
      connectionParameters?: { query_timeout?: number | string | false };
    };
    const configuredTimeout = Number(connectionParameters?.query_timeout);
    const queryTimeout = configuredTimeout > 0
      ? Math.min(configuredTimeout, ownershipQueryTimeout)
      : ownershipQueryTimeout;
    const queryWhileOwned = (text: string, values?: unknown[]) => {
      const query = { text, values, query_timeout: queryTimeout };
      return client.query(query);
    };

    return {
      signal: ownership.signal,
      outage,
      async check() {
        try {
          await queryWhileOwned("SELECT 1");
        } catch {
          loseOwnership();
        }
      },
      async publishHealth(health: InboundSnapshot, notices: HealthNotice[] = []) {
        if (ownership.signal.aborted) return;
        try {
          const result = await queryWhileOwned(
            `UPDATE "ExternalConnectionLock"
             SET "inboundState" = $2, "inboundConnected" = $3, "inboundUpdatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
                 "lastInboundAt" = COALESCE($4, "lastInboundAt"), "socketErrorCount" = $5,
                 "lastRebuildAt" = COALESCE($6, "lastRebuildAt"),
                 "pendingHealthNotices" = "pendingHealthNotices" || $7::text[],
                 "unhealthySince" = $8, "unhealthyReported" = $9
             WHERE "provider" = $1`,
            [provider, health.state, health.connected, health.lastInboundAt?.toISOString(), health.errorCount, health.lastRebuildAt?.toISOString(), notices,
              health.outage?.since.toISOString(), health.outage?.reported ?? false],
          );
          if (!result.rowCount) loseOwnership();
        } catch {
          loseOwnership();
        }
      },
      /** `switchedOff`: the provider stays off until an admin turns it on again, which is not an outage. */
      async close({ switchedOff = false } = {}) {
        try {
          if (!ownership.signal.aborted) await client.query(`
            UPDATE "ExternalConnectionLock"
            SET "inboundState" = 'starting', "inboundConnected" = false, "inboundUpdatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
                "unhealthySince" = NULL
            WHERE "provider" = $1 AND ("inboundState" = 'healthy' OR ($2 AND "inboundState" = 'unhealthy' AND NOT "unhealthyReported"))
          `, [provider, switchedOff]);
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
