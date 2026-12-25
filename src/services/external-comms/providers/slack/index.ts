import { ConfigReloadError, type FieldProblems } from "../../config/problems";
import type { ExternalProviderModule } from "../../provider";
import type { ConfigValues } from "../../settings";
import { boundCompany, findTarget } from "../../targets";
import type { ExtendedTransactionClient } from "@/lib/prisma";
import { SlackProvider, SlackTokenRejected, verifySlackTokens } from "./adapter";
import { SLACK_DECLARATION, slackCommonSettings, slackProblem, slackStartProblem, slackTokens } from "./settings";

// Entities decide which workspace Slack routes into, so they must belong to the company that is saving them.
async function checkWrites(companyUuid: string, written: ConfigValues, db: unknown): Promise<FieldProblems> {
  const problems: FieldProblems = {};
  for (const key of ["defaultDmEntity", "opsEntity"]) {
    const value = written[key];
    if (typeof value !== "string" || value === "") continue;
    const [type, uuid] = value.split(":");
    if (!await findTarget(db as ExtendedTransactionClient, type, uuid, companyUuid)) problems[key] = slackProblem("entityMissing");
  }
  return problems;
}

async function prepare(next: ConfigValues, previous: ConfigValues): Promise<void> {
  const { appToken, botToken } = slackTokens(next);
  const before = slackTokens(previous);
  const credentialsChanged = appToken !== before.appToken || botToken !== before.botToken || previous.enabled !== true;
  // Only check tokens that would actually be used, and only when they differ from the ones already running.
  if (next.enabled !== true || !credentialsChanged || !appToken || !botToken) return;
  try {
    await verifySlackTokens({ appToken, botToken });
  } catch (error) {
    if (error instanceof SlackTokenRejected) {
      const problem = slackProblem(error.field === "botToken" ? "botTokenRejected" : "appTokenRejected");
      throw new ConfigReloadError(problem, { [error.field]: problem });
    }
    throw new ConfigReloadError(slackProblem("unreachable"));
  }
}

export const slackModule: ExternalProviderModule = {
  id: "slack",
  displayName: "Slack",
  connectionName: "Slack Socket Mode",
  declaration: { ...SLACK_DECLARATION, boundCompany: () => boundCompany(slackModule), checkWrites, prepare },
  commonSettings: slackCommonSettings,
  connectionKey(values) {
    const { appToken, botToken } = slackTokens(values);
    return [appToken, botToken].join("\0");
  },
  startProblem: slackStartProblem,
  create(values, hooks) {
    const { appToken, botToken } = slackTokens(values);
    return new SlackProvider({ appToken: appToken!, botToken: botToken!, ...hooks });
  },
};
