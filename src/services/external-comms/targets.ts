import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import type { ExternalProviderModule } from "./provider";
import { bindingSettings, currentSettings, savedCompanyUuid, type CommonSettings } from "./settings";

const entityTypes = ["task", "idea", "proposal", "document", "schedule"] as const;
type EntityType = typeof entityTypes[number];
type Db = ExtendedTransactionClient;
export type Target = {
  type: EntityType;
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  title: string;
  isDeploy: boolean;
  /** Only a task has one. */
  status?: string;
  assigneeUuid?: string | null;
  assigneeType?: string | null;
};

function isEntityType(value: string): value is EntityType {
  return entityTypes.some(type => type === value);
}

export async function findTarget(db: Db, type: string, uuid: string, companyUuid?: string): Promise<Target | null> {
  if (!isEntityType(type)) return null;
  const where = { uuid, companyUuid };
  const select = { uuid: true, title: true, companyUuid: true, projectUuid: true } as const;
  switch (type) {
    case "task": {
      const row = await db.task.findFirst({ where, select: { ...select, isDeploy: true, status: true, assigneeUuid: true, assigneeType: true } });
      return row && { ...row, type };
    }
    case "schedule": {
      const row = await db.schedule.findFirst({
        where, select: { uuid: true, name: true, companyUuid: true, projectUuid: true, isDeploy: true, assigneeUuid: true },
      });
      return row && { ...row, title: row.name, type, assigneeType: "agent" };
    }
    default: {
      const row = type === "idea" ? await db.idea.findFirst({ where, select: { ...select, assigneeUuid: true, assigneeType: true } })
        : type === "proposal" ? await db.proposal.findFirst({ where, select })
        : await db.document.findFirst({ where, select });
      return row && { ...row, type, isDeploy: false };
    }
  }
}

/** The item that receives direct messages without a route, if it exists in the workspace the provider serves.
 * `settings` are the provider's current ones, unless the caller could only read others. */
export function defaultDmTarget(
  extension: ExternalProviderModule, db: Db = prisma, settings: CommonSettings = currentSettings(extension),
): Promise<Target | null> {
  const [type, uuid, extra] = (settings.defaultDmEntity ?? "").split(":");
  return uuid && extra === undefined
    ? findTarget(db, type, uuid, settings.companyUuid || savedCompanyUuid(extension.id))
    : Promise.resolve(null);
}

/** The workspace the deployment binds a provider to apart from the saved row: its own binding, else the company of the
 * default DM entity (env or saved). Ownership checks use it, also when the saved settings cannot be read (`bindingSettings`). */
export async function boundCompany(extension: ExternalProviderModule, db: Db = prisma): Promise<string | undefined> {
  const settings = bindingSettings(extension);
  return settings.companyUuid || (await defaultDmTarget(extension, db, settings))?.companyUuid;
}
