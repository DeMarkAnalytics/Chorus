// Decides which provider reaches a person.

import type { ExtendedTransactionClient } from "@/lib/prisma";
import { enabledProviders, commonSettings } from "./registry";
import { servesWorkspace } from "./routing";

export interface Delivery {
  provider: string;
  externalUser: string;
}

/** Enabled providers of the workspace, in the order Chorus prefers them. */
export async function workspaceProviders(db: ExtendedTransactionClient, companyUuid: string): Promise<string[]> {
  const serving: string[] = [];
  for (const { id } of enabledProviders()) {
    if (await servesWorkspace(id, companyUuid, db)) serving.push(id);
  }
  return serving;
}

/** The one provider that messages this person: the first one that is enabled for the workspace and linked to them. */
export async function deliveryProvider(
  db: ExtendedTransactionClient, companyUuid: string, userUuid: string,
): Promise<Delivery | undefined> {
  const providers = await workspaceProviders(db, companyUuid);
  if (!providers.length) return;
  const linked = await db.externalUserIdentity.findMany({
    where: { companyUuid, userUuid, provider: { in: providers } }, select: { provider: true, externalUser: true },
  });
  return linked.sort((a, b) => providers.indexOf(a.provider) - providers.indexOf(b.provider))[0];
}

/** The person's ID on a provider. */
export async function linkedUser(db: ExtendedTransactionClient, provider: string, companyUuid: string, userUuid: string) {
  const identity = await db.externalUserIdentity.findUnique({
    where: { provider_companyUuid_userUuid: { provider, companyUuid, userUuid } }, select: { externalUser: true },
  });
  return identity?.externalUser;
}

/** Those of the given users who are active workspace admins, or all of them. */
export async function activeAdmins(db: ExtendedTransactionClient, companyUuid: string, userUuids?: string[]): Promise<string[]> {
  const admins = await db.user.findMany({
    where: { companyUuid, uuid: { in: userUuids }, workspaceAdmin: true, status: "active", deletedAt: null },
    select: { uuid: true },
  });
  return admins.map(admin => admin.uuid);
}

/** The person who gets the mentions of `External comms`: the admin user of the first provider that has one linked. */
export async function defaultAdmin(db: ExtendedTransactionClient, companyUuid: string): Promise<string | undefined> {
  for (const provider of await workspaceProviders(db, companyUuid)) {
    const { adminUser } = commonSettings(provider);
    const identity = adminUser && await db.externalUserIdentity.findUnique({
      where: { provider_companyUuid_externalUser: { provider, companyUuid, externalUser: adminUser } }, select: { userUuid: true },
    });
    if (identity) return identity.userUuid;
  }
}
