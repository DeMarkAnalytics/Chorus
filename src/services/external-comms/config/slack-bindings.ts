import type { ExtendedTransactionClient } from "@/lib/prisma";
import { configuredSlackCompany, findTarget } from "../routing";
import type { FieldErrors } from "./schema";

export const slackBoundCompany = () => configuredSlackCompany();

// Entities decide which workspace Slack routes into, so they must belong to the company that is saving them.
export async function slackCheckWrites(companyUuid: string, written: Record<string, unknown>, db: unknown): Promise<FieldErrors> {
  const errors: FieldErrors = {};
  for (const key of ["defaultDmEntity", "opsEntity"]) {
    const value = written[key];
    if (typeof value !== "string" || value === "") continue;
    const [type, uuid] = value.split(":");
    if (!await findTarget(db as ExtendedTransactionClient, type, uuid, companyUuid)) errors[key] = "No such task or idea in this workspace";
  }
  return errors;
}
