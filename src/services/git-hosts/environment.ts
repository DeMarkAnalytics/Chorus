// Tokens from the server's environment. Each provider names its own variable, and GIT_HOST_COMPANY_UUID names the one workspace that uses them.
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { GitHostProvider } from "./provider";
import { listGitHosts } from "./registry";

export const GIT_HOST_COMPANY_ENV = "GIT_HOST_COMPANY_UUID";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const log = logger.child({ module: "git-hosts" });

const variable = (name: string) => process.env[name]?.trim() || null;

/** The named workspace, or null when the variable is missing or malformed. The workspace may not exist. */
function environmentCompany(): string | null {
  const company = variable(GIT_HOST_COMPANY_ENV)?.toLowerCase() ?? null;
  return company && UUID.test(company) ? company : null;
}

/** The token that the environment gives this company for this host. A token with the wrong shape is never used. */
export function environmentToken(companyUuid: string, provider: GitHostProvider): string | null {
  if (environmentCompany() !== companyUuid) return null;
  const token = variable(provider.tokenEnvVar);
  return token && provider.validateToken(token).ok ? token : null;
}

export const environmentHostIds = (companyUuid: string): string[] =>
  listGitHosts().filter((provider) => environmentToken(companyUuid, provider) !== null).map(({ id }) => id);

export const companyExists = async (uuid: string) => !!await prisma.company.findUnique({ where: { uuid }, select: { uuid: true } });

/** The connections from the environment, for a workspace that exists. */
export async function environmentConnections(): Promise<{ companyUuid: string; hostId: string }[]> {
  const companyUuid = environmentCompany();
  const hostIds = companyUuid ? environmentHostIds(companyUuid) : [];
  return companyUuid && hostIds.length && await companyExists(companyUuid) ? hostIds.map((hostId) => ({ companyUuid, hostId })) : [];
}

/** Says at startup which tokens are used and why others are not. Never logs a value: a token can be in the wrong variable. */
export async function reportEnvironmentTokens(): Promise<void> {
  const given = listGitHosts().filter(({ tokenEnvVar }) => variable(tokenEnvVar));
  if (!given.length) {
    if (variable(GIT_HOST_COMPANY_ENV)) log.warn({ variables: listGitHosts().map(({ tokenEnvVar }) => tokenEnvVar) }, `${GIT_HOST_COMPANY_ENV} is set, but no Git host token is`);
    return;
  }
  const variables = given.map(({ tokenEnvVar }) => tokenEnvVar);
  const ignored = (reason: string) => log.warn({ variables }, `Git host tokens from the environment are ignored: ${reason}`);
  if (!variable(GIT_HOST_COMPANY_ENV)) return ignored(`${GIT_HOST_COMPANY_ENV} is not set`);
  const companyUuid = environmentCompany();
  if (!companyUuid) return ignored(`${GIT_HOST_COMPANY_ENV} is not a UUID`);
  try {
    if (!await companyExists(companyUuid)) return ignored(`no workspace has the UUID in ${GIT_HOST_COMPANY_ENV}`);
  } catch (error) {
    log.warn({ err: error, variables }, `Could not check the workspace in ${GIT_HOST_COMPANY_ENV}`);
    return;
  }
  for (const provider of given) {
    const shape = provider.validateToken(variable(provider.tokenEnvVar) ?? "");
    if (shape.ok) log.info({ variable: provider.tokenEnvVar, companyUuid }, "A Git host token from the environment is used");
    else log.warn({ variable: provider.tokenEnvVar, reason: shape.error }, "A Git host token from the environment is ignored: it has the wrong format");
  }
}
