import { parseArgs } from "node:util";
import pg from "pg";

const usage = "DATABASE_URL=... node scripts/seed-slack-admin-identity.mjs --company <uuid> [--user <uuid>] [--slack-user <ID>]";
const defaultUser = "2edc1c42-0ec8-4952-9cca-ff5db4010a41";
const defaultSlackUser = "U0TF954UA";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const slackUser = /^[UW][A-Z0-9]+$/;

async function seedIdentity(client, companyUuid, userUuid, slackUserId) {
  await client.query("BEGIN");
  try {
    const account = await client.query(`
      SELECT account.uuid FROM "User" AS account
      JOIN "Company" AS company ON company.uuid = account."companyUuid"
      WHERE company.uuid = $1 AND account.uuid = $2
        AND account."workspaceAdmin" AND account.status = 'active' AND account."deletedAt" IS NULL
      FOR SHARE OF account, company
    `, [companyUuid, userUuid]);
    if (!account.rowCount) throw new Error("The selected user must be an active workspace admin in the selected company");

    const params = [companyUuid, userUuid, slackUserId];
    const insert = await client.query(`
      INSERT INTO "ExternalUserIdentity" ("provider", "companyUuid", "userUuid", "externalUser")
      VALUES ('slack', $1, $2, $3)
      ON CONFLICT DO NOTHING
    `, params);
    if (!insert.rowCount) {
      const exactMapping = await client.query(`
        SELECT 1 FROM "ExternalUserIdentity"
        WHERE "provider" = 'slack' AND "companyUuid" = $1 AND "userUuid" = $2 AND "externalUser" = $3
        FOR SHARE
      `, params);
      if (!exactMapping.rowCount) throw new Error("The requested Slack identity mapping conflicts with an existing mapping");
    }
    await client.query("COMMIT");
    return insert.rowCount ? "created" : "existing";
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      company: { type: "string" },
      user: { type: "string", default: defaultUser },
      "slack-user": { type: "string", default: defaultSlackUser },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    process.stdout.write(usage + "\n");
    return;
  }
  const companyUuid = values.company?.toLowerCase();
  const userUuid = values.user.toLowerCase();
  const slackUserId = values["slack-user"];
  const connectionString = process.env.DATABASE_URL;
  if (!companyUuid || !uuid.test(companyUuid) || !uuid.test(userUuid) || !slackUser.test(slackUserId) || !connectionString) {
    throw new Error(usage);
  }

  const client = new pg.Client({ connectionString });
  try {
    await client.connect();
    const outcome = await seedIdentity(client, companyUuid, userUuid, slackUserId);
    process.stdout.write(JSON.stringify({ companyUuid, userUuid, slackUserId, outcome }) + "\n");
  } finally {
    await client.end();
  }
}

main().catch(error => {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
});
