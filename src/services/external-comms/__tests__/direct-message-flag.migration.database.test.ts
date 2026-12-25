import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { describe, expect, it } from "vitest";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;

describe.skipIf(!databaseUrl)("direct message flag migration on PostgreSQL", () => {
  it("fills in only old Slack events without the flag, and can run twice", async () => {
    const sql = await readFile("prisma/migrations/20261225063000_external_direct_message_flag/migration.sql", "utf8");
    const id = randomUUID().replace(/-/g, "");
    const other = "other-" + id;
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      await client.query("BEGIN");
      for (const [provider, channel, message] of [
        ["slack", "D" + id, { text: "old", raw: { a: 1 } }],
        ["slack", "C" + id, { text: "old" }],
        ["slack", "D2" + id, { text: "new", directMessage: false }],
        ["slack", "G" + id, { text: "new", directMessage: true }],
        [other, "D" + id, { text: "other" }],
      ] as const) {
        await client.query(
          `INSERT INTO "ExternalInboundEvent" ("provider", "channel", "ts", "message", "originalAt") VALUES ($1, $2, '1', $3, now())`,
          [provider, channel, message],
        );
      }
      const rows = async () => Object.fromEntries((await client.query(
        `SELECT "provider", "channel", "message" FROM "ExternalInboundEvent" WHERE "channel" LIKE $1`, ["%" + id],
      )).rows.map(({ provider, channel, message }) => [`${provider} ${channel}`, message]));

      await client.query(sql);
      const expected = {
        [`slack D${id}`]: { text: "old", raw: { a: 1 }, directMessage: true },
        [`slack C${id}`]: { text: "old", directMessage: false },
        [`slack D2${id}`]: { text: "new", directMessage: false },
        [`slack G${id}`]: { text: "new", directMessage: true },
        [`${other} D${id}`]: { text: "other" },
      };
      expect(await rows()).toEqual(expected);
      expect((await client.query(sql)).rowCount).toBe(0);
      expect(await rows()).toEqual(expected);
    } finally {
      await client.query("ROLLBACK");
      await client.end();
    }
  });
});
