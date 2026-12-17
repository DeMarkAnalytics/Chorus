import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import pg from "pg";

const usage = "DATABASE_URL=... node scripts/seed-deploy-flags.mjs --company <uuid> [--title-pattern <regex>] [--legacy-ids <file.json>] [--apply]";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const defaultTitlePattern = "deploy|deployment|release to prod|production rollout";
const defaultLegacyIds = ["1458befd-7314-4af7-9542-68f4210243a6"];

async function readLegacyIds(path) {
  const ids = path ? JSON.parse(await readFile(path, "utf8")) : defaultLegacyIds;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string" && uuid.test(id))) {
    throw new Error("Legacy IDs must be a JSON array of entity UUIDs from the bridge's is_deploy list");
  }
  return new Set(ids.map((id) => id.toLowerCase()));
}

async function seed(client, company, legacyTitle, legacyIds, apply) {
  await client.query(apply ? "BEGIN ISOLATION LEVEL REPEATABLE READ" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    const workspace = await client.query('SELECT 1 FROM "Company" WHERE uuid = $1', [company]);
    if (!workspace.rowCount) throw new Error("Workspace company not found");

    const { rows: tasks } = await client.query(`
      SELECT uuid, title, "isDeploy" FROM "Task"
      WHERE "companyUuid" = $1 AND status NOT IN ('done', 'closed') ORDER BY uuid
    `, [company]);
    const { rows: schedules } = await client.query(`
      SELECT uuid, name AS title, "isDeploy" FROM "Schedule"
      WHERE "companyUuid" = $1 ORDER BY uuid
    `, [company]);
    const matches = [
      ...tasks.map((task) => ({ ...task, type: "task" })),
      ...schedules.map((schedule) => ({ ...schedule, type: "schedule" })),
    ].flatMap(({ uuid, type, title, isDeploy }) => {
      const row = { type, uuid, title, alreadyFlagged: isDeploy };
      if (legacyIds.has(uuid.toLowerCase())) return [{ ...row, reason: "legacy allowlist" }];
      if (legacyTitle.test(title)) {
        return [{ ...row, reason: "legacy title" }];
      }
      return [];
    });

    if (apply) {
      const pending = (type) => matches.filter((row) => row.type === type && !row.alreadyFlagged).map((row) => row.uuid);
      await client.query(`
        UPDATE "Task" SET "isDeploy" = true, "updatedAt" = CURRENT_TIMESTAMP
        WHERE "companyUuid" = $1 AND uuid = ANY($2::text[])
      `, [company, pending("task")]);
      await client.query(`
        UPDATE "Schedule" SET "isDeploy" = true, "updatedAt" = CURRENT_TIMESTAMP
        WHERE "companyUuid" = $1 AND uuid = ANY($2::text[])
      `, [company, pending("schedule")]);
    }
    await client.query("COMMIT");
    return matches;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      company: { type: "string" },
      "title-pattern": { type: "string", default: defaultTitlePattern },
      "legacy-ids": { type: "string" },
      apply: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    process.stdout.write(usage + "\n");
    process.stdout.write("Dry-run by default. Override the case-insensitive title regex with --title-pattern. Pass --legacy-ids as a JSON array of full UUIDs to replace the default list. Paused schedules are included.\n");
    return;
  }
  const { company, "title-pattern": titlePattern, "legacy-ids": path, apply } = values;
  const connectionString = process.env.DATABASE_URL;
  if (!company || !uuid.test(company) || !titlePattern || !connectionString) throw new Error(usage);

  const legacyTitle = new RegExp(titlePattern, "i");
  const legacyIds = await readLegacyIds(path);
  const client = new pg.Client({ connectionString });
  try {
    await client.connect();
    const matches = await seed(client, company, legacyTitle, legacyIds, apply);
    const pending = matches.filter((row) => !row.alreadyFlagged).length;
    const report = {
      mode: apply ? "apply" : "dry-run",
      company,
      titlePattern,
      legacyIds: [...legacyIds],
      matches,
      updated: apply ? pending : 0,
    };
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
});
