// One read-only access token per company and Git host. Only workspace admins see or change the connection.
import { ApiError } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import { CHORUS_SECRETS_KEY_ENV, decryptSecret, encryptSecret, getSecretBoxStatus, secretAad } from "@/lib/secret-box";
import { requireWorkspaceAdmin } from "@/services/design-plugins/permissions";
import type { AuthContext } from "@/types/auth";
import { checkGitHostConnection, GIT_HOST_ERROR_CODES, type GitHostErrorCode, type GitHostProvider, type GitHostResult } from "./provider";
import { getGitHost } from "./registry";

// token_unreadable: the stored token can't be decrypted, because CHORUS_SECRETS_KEY is missing or was changed.
export type GitHostConnectionProblem = GitHostErrorCode | "token_unreadable";

export interface GitHostConnectionView {
  hostId: string;
  connected: boolean;
  secretsWritable: boolean;
  account: string | null;
  tokenExpiresAt: string | null;
  lastOkAt: string | null;
  problem: GitHostConnectionProblem | null;
}

// error.code of a refused PUT. Settings translates it.
const CHECK_ERRORS: Record<GitHostErrorCode, string> = {
  auth: "TOKEN_REJECTED", no_access: "TOKEN_REJECTED", rate_limited: "RATE_LIMITED", timeout: "TIMEOUT", upstream: "UPSTREAM",
};

const aad = (companyUuid: string, hostId: string) => secretAad("git-host", companyUuid, hostId);

function requireHost(auth: AuthContext, hostId: string): GitHostProvider {
  requireWorkspaceAdmin(auth);
  const provider = getGitHost(hostId);
  if (!provider) throw new ApiError("NOT_FOUND", "Unknown Git host", 404);
  return provider;
}

const findRow = (companyUuid: string, hostId: string) => prisma.gitHostConnection.findUnique({ where: { companyUuid_hostId: { companyUuid, hostId } } });

function readToken(row: { companyUuid: string; hostId: string; secret: string }): string | null {
  try {
    return decryptSecret(row.secret, aad(row.companyUuid, row.hostId), CHORUS_SECRETS_KEY_ENV);
  } catch {
    return null;
  }
}

async function view(companyUuid: string, hostId: string): Promise<GitHostConnectionView> {
  const row = await findRow(companyUuid, hostId);
  const lastError = GIT_HOST_ERROR_CODES.find(code => code === row?.lastError) ?? null;
  return {
    hostId,
    connected: !!row,
    secretsWritable: getSecretBoxStatus(CHORUS_SECRETS_KEY_ENV).available,
    account: row?.accountLogin ?? null,
    tokenExpiresAt: row?.tokenExpiresAt?.toISOString() ?? null,
    lastOkAt: row?.lastOkAt?.toISOString() ?? null,
    problem: row && readToken(row) === null ? "token_unreadable" : lastError,
  };
}

export async function getGitHostConnection(auth: AuthContext, hostId: string): Promise<GitHostConnectionView> {
  requireHost(auth, hostId);
  return view(auth.companyUuid, hostId);
}

// Nothing is stored unless the host accepts the token, so a failed replacement keeps the old one.
export async function setGitHostConnection(auth: AuthContext, hostId: string, input: unknown, signal: AbortSignal): Promise<GitHostConnectionView> {
  const provider = requireHost(auth, hostId);
  if (!getSecretBoxStatus(CHORUS_SECRETS_KEY_ENV).available) {
    throw new ApiError("SECRETS_UNAVAILABLE", `${CHORUS_SECRETS_KEY_ENV} is not set or not valid, so the token cannot be stored`, 409);
  }
  const value = (input as { token?: unknown } | null)?.token;
  if (typeof value !== "string" || !value.trim()) throw new ApiError("TOKEN_REQUIRED", "Provide a token", 422);
  const token = value.trim();
  const shape = provider.validateToken(token);
  if (!shape.ok) throw new ApiError("TOKEN_FORMAT", shape.error, 422);
  const check = await checkGitHostConnection(provider, { token, signal });
  if (!check.ok) throw new ApiError(CHECK_ERRORS[check.code], check.message, 422);

  const { companyUuid } = auth;
  const data = {
    secret: encryptSecret(token, aad(companyUuid, hostId), CHORUS_SECRETS_KEY_ENV),
    accountLogin: check.account,
    tokenExpiresAt: check.tokenExpiresAt,
    lastOkAt: new Date(),
    lastError: null,
    updatedByUuid: auth.actorUuid,
  };
  await prisma.gitHostConnection.upsert({
    where: { companyUuid_hostId: { companyUuid, hostId } }, create: { companyUuid, hostId, ...data }, update: data, select: { hostId: true },
  });
  return view(companyUuid, hostId);
}

export async function deleteGitHostConnection(auth: AuthContext, hostId: string): Promise<GitHostConnectionView> {
  requireHost(auth, hostId);
  await prisma.gitHostConnection.deleteMany({ where: { companyUuid: auth.companyUuid, hostId } });
  return view(auth.companyUuid, hostId);
}

/** The Git hosts this company has a connection to, whether or not it works now. */
export async function connectedGitHosts(companyUuid: string, db: Pick<typeof prisma, "gitHostConnection"> = prisma): Promise<Set<string>> {
  const rows = await db.gitHostConnection.findMany({ where: { companyUuid }, select: { hostId: true } });
  return new Set(rows.map(row => row.hostId));
}

// For server code that reads from the host. null means not connected; a stored token that can't be read is an `auth` failure.
export async function getConnectionContext(companyUuid: string, hostId: string): Promise<GitHostResult<{ provider: GitHostProvider; token: string }> | null> {
  const provider = getGitHost(hostId);
  const row = provider && await findRow(companyUuid, hostId);
  if (!row) return null;
  const token = readToken(row);
  return token === null ? { ok: false, code: "auth", message: "The stored token can't be read" } : { ok: true, provider, token };
}
