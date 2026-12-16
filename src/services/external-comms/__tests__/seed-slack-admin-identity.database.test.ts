import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PrismaPg } from "@prisma/adapter-pg";
import { expect, it } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const execFileAsync = promisify(execFile);

it.skipIf(!databaseUrl)("seeds only the selected workspace admin and preserves existing mappings", async () => {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
  const companyUuids: string[] = [];
  const makeCompany = async () => {
    const { uuid } = await prisma.company.create({ data: { name: "Slack identity seeder test" } });
    companyUuids.push(uuid);
    return uuid;
  };
  const run = (...flags: string[]) => execFileAsync(
    process.execPath, ["scripts/seed-slack-admin-identity.mjs", ...flags],
    { env: { ...process.env, DATABASE_URL: databaseUrl } },
  );

  try {
    const companyUuid = await makeCompany();
    const otherCompanyUuid = await makeCompany();
    const adminUuid = "2edc1c42-0ec8-4952-9cca-ff5db4010a41";
    await prisma.user.create({
      data: { companyUuid, uuid: adminUuid, name: "BillW", oidcSub: "bill", workspaceAdmin: true },
    });
    const otherAdmin = await prisma.user.create({
      data: { companyUuid, oidcSub: "other-admin", workspaceAdmin: true },
    });
    const member = await prisma.user.create({ data: { companyUuid, oidcSub: "member" } });
    const alternate = await prisma.user.create({
      data: { companyUuid: otherCompanyUuid, oidcSub: "alternate", workspaceAdmin: true },
    });
    const company = ["--company", companyUuid];

    await expect(run()).rejects.toThrow(/--company/);
    await expect(run("--company", otherCompanyUuid)).rejects.toThrow(/active workspace admin/);
    await expect(run(...company, "--user", member.uuid)).rejects.toThrow(/active workspace admin/);
    expect(await prisma.externalUserIdentity.count({ where: { companyUuid } })).toBe(0);

    expect(JSON.parse((await run(...company)).stdout)).toMatchObject({ outcome: "created" });
    expect(JSON.parse((await run(...company)).stdout)).toMatchObject({ outcome: "existing" });
    await expect(run(...company, "--slack-user", "UOTHER")).rejects.toThrow(/mapping conflicts/);
    await expect(run(...company, "--user", otherAdmin.uuid)).rejects.toThrow(/mapping conflicts/);
    expect(await prisma.externalUserIdentity.findMany({ where: { companyUuid } })).toEqual([
      { provider: "slack", companyUuid, userUuid: adminUuid, externalUser: "U0TF954UA" },
    ]);

    await prisma.user.update({ where: { uuid: adminUuid }, data: { deletedAt: new Date() } });
    await expect(run(...company)).rejects.toThrow(/active workspace admin/);
    expect(JSON.parse((await run("--company", otherCompanyUuid, "--user", alternate.uuid, "--slack-user", "UOTHER")).stdout))
      .toMatchObject({ outcome: "created", userUuid: alternate.uuid, slackUserId: "UOTHER" });
  } finally {
    const where = { companyUuid: { in: companyUuids } };
    await prisma.externalUserIdentity.deleteMany({ where });
    await prisma.user.deleteMany({ where });
    await prisma.company.deleteMany({ where: { uuid: { in: companyUuids } } });
    await prisma.$disconnect();
  }
});
