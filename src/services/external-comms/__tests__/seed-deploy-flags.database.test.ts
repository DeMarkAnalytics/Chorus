import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PrismaPg } from "@prisma/adapter-pg";
import { expect, it } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const execFileAsync = promisify(execFile);

it.skipIf(!databaseUrl)("seeds from entity titles and schedule names, without using task templates", async () => {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
  const { uuid: companyUuid } = await prisma.company.create({ data: { name: "Seeder test" } });
  const run = async (...flags: string[]) => {
    const { stdout } = await execFileAsync(
      process.execPath,
      ["scripts/seed-deploy-flags.mjs", "--company", companyUuid, ...flags],
      { env: { ...process.env, DATABASE_URL: databaseUrl } },
    );
    return JSON.parse(stdout);
  };

  try {
    const { uuid: projectUuid } = await prisma.project.create({ data: { name: "Seeder test", companyUuid } });
    const scheduleData = {
      companyUuid, projectUuid, cron: "0 0 * * *", timezone: "UTC",
      assigneeUuid: "fixture", createdByType: "agent", createdByUuid: "fixture",
    };
    const named = await prisma.schedule.create({
      data: { ...scheduleData, name: "REDEPLOY release", template: { title: "Normal task" }, enabled: false },
    });
    const templateOnly = await prisma.schedule.create({
      data: { ...scheduleData, name: "General operations", template: { title: "Deploy this task" } },
    });

    expect(await run()).toMatchObject({
      updated: 0,
      matches: [{ uuid: named.uuid, reason: "legacy title", alreadyFlagged: false }],
    });
    expect(await run("--apply")).toMatchObject({ updated: 1 });
    expect(await run("--apply")).toMatchObject({ updated: 0 });
    expect(await prisma.schedule.findUniqueOrThrow({ where: { uuid: templateOnly.uuid } }))
      .toMatchObject({ isDeploy: false });
  } finally {
    await prisma.schedule.deleteMany({ where: { companyUuid } });
    await prisma.project.deleteMany({ where: { companyUuid } });
    await prisma.company.delete({ where: { uuid: companyUuid } });
    await prisma.$disconnect();
  }
});
