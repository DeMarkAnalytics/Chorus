import { createDedicatedDatabaseClient } from "@/lib/prisma";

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
      close: () => client.end(),
    };
  } catch (error) {
    await client.end();
    throw error;
  }
}
