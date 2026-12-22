import type { prisma } from "@/lib/prisma";
import type { TableField } from "./schema";
import { slackProblem } from "./slack-config";

type Db = Pick<typeof prisma, "externalUserIdentity" | "user">;
const PROVIDER = "slack";

// Shared by the user picker and the check on save, so the picker offers exactly what a save accepts.
export const mappableUsers = (companyUuid: string) => ({ companyUuid, status: "active", deletedAt: null });

// Slack member ID -> Chorus user UUID, stored in ExternalUserIdentity (the table inbound routing reads).
export const slackIdentityTable: TableField = {
  async read(companyUuid, db) {
    const rows = await (db as Db).externalUserIdentity.findMany({
      where: { provider: PROVIDER, companyUuid }, select: { externalUser: true, userUuid: true },
    });
    return Object.fromEntries(rows.map(row => [row.externalUser, row.userUuid]));
  },
  async validate(companyUuid, value, db) {
    const map = value as Record<string, string>;
    const users = Object.values(map).map(uuid => uuid.toLowerCase());
    if (new Set(users).size !== users.length) return slackProblem("userMappedTwice");
    const active = await (db as Db).user.findMany({
      where: { ...mappableUsers(companyUuid), uuid: { in: users } }, select: { uuid: true },
    });
    const known = new Set(active.map(user => user.uuid));
    const missing = Object.entries(map).find(([, uuid]) => !known.has(uuid.toLowerCase()));
    return missing ? slackProblem("userInactive", { user: missing[1] }) : undefined;
  },
  async write(companyUuid, value, db) {
    const wanted = Object.entries(value as Record<string, string>).map(([externalUser, userUuid]) => ({ externalUser, userUuid: userUuid.toLowerCase() }));
    const tx = db as Db;
    const existing = await tx.externalUserIdentity.findMany({ where: { provider: PROVIDER, companyUuid }, select: { externalUser: true, userUuid: true } });
    const same = (a: { externalUser: string; userUuid: string }, b: { externalUser: string; userUuid: string }) =>
      a.externalUser === b.externalUser && a.userUuid === b.userUuid;
    const stale = existing.filter(row => !wanted.some(entry => same(entry, row)));
    // Remove first, so a Slack ID or user that changes partner never collides with its old row.
    if (stale.length) {
      await tx.externalUserIdentity.deleteMany({ where: { provider: PROVIDER, companyUuid, userUuid: { in: stale.map(row => row.userUuid) } } });
    }
    for (const entry of wanted.filter(entry => !existing.some(row => same(entry, row)))) {
      await tx.externalUserIdentity.create({ data: { provider: PROVIDER, companyUuid, ...entry } });
    }
  },
};
