import type { ExtendedTransactionClient } from "@/lib/prisma";
import { boundSlackCompany, findTarget } from "../routing";
import type { FieldProblems } from "./problems";
import { slackProblem } from "./slack-config";

export const slackBoundCompany = () => boundSlackCompany();

// Entities decide which workspace Slack routes into, so they must belong to the company that is saving them.
export async function slackCheckWrites(companyUuid: string, written: Record<string, unknown>, db: unknown): Promise<FieldProblems> {
  const problems: FieldProblems = {};
  for (const key of ["defaultDmEntity", "opsEntity"]) {
    const value = written[key];
    if (typeof value !== "string" || value === "") continue;
    const [type, uuid] = value.split(":");
    if (!await findTarget(db as ExtendedTransactionClient, type, uuid, companyUuid)) problems[key] = slackProblem("entityMissing");
  }
  return problems;
}
