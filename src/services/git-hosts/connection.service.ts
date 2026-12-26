// One read-only access token per company and Git host. Only workspace admins see or change the connection.
import { ApiError } from "@/lib/api-handler";
import { didUpdate } from "@/lib/conditional-update";
import { prisma } from "@/lib/prisma";
import { CHORUS_SECRETS_KEY_ENV, decryptSecret, encryptSecret, getSecretBoxStatus, secretAad } from "@/lib/secret-box";
import { requireWorkspaceAdmin } from "@/services/design-plugins/permissions";
import type { AuthContext } from "@/types/auth";
import { checkGitHostConnection, GIT_HOST_ERROR_CODES, type GitHostErrorCode, type GitHostProvider, type GitHostResult } from "./provider";
import { getGitHost } from "./registry";

// token_unreadable: the stored token can't be decrypted, because CHORUS_SECRETS_KEY is missing or was changed. The host was not asked.
export type GitHostReadError = GitHostErrorCode | "token_unreadable";
// no_access is a problem of one repository or pull request, so its record shows it.
export type GitHostConnectionProblem = Exclude<GitHostReadError, "no_access">;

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
  const lastError = GIT_HOST_ERROR_CODES.filter(code => code !== "no_access").find(code => code === row?.lastError) ?? null;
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
    pausedUntil: null,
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

// How long nothing is read after the host refused the token, and after a rate limit that names no time.
const REFUSED_PAUSE_MS = 30 * 60_000;
const DEFAULT_PAUSE_MS = 60_000;

/**
 * For server code that reads from the host. null means not connected. A failure means that nothing may be read now:
 * the stored token can't be decrypted, or the host refused it or asked to wait.
 */
export async function getConnectionContext(
  companyUuid: string,
  hostId: string,
): Promise<{ ok: true; provider: GitHostProvider; token: string; secret: string } | { ok: false; code: GitHostReadError } | null> {
  const provider = getGitHost(hostId);
  const row = provider && await findRow(companyUuid, hostId);
  if (!row) return null;
  // Before the pause, so that idea pages and Settings name the same problem.
  const token = readToken(row);
  if (token === null) return { ok: false, code: "token_unreadable" };
  if (row.pausedUntil && row.pausedUntil > new Date()) return { ok: false, code: row.lastError === "auth" ? "auth" : "rate_limited" };
  return { ok: true, provider, token, secret: row.secret };
}

/** Stores what a read says about the connection, and pauses it when the host asks for that. `secret` is the one the read used. */
export async function noteReadResults(companyUuid: string, hostId: string, secret: string, results: GitHostResult[]): Promise<void> {
  if (!results.length) return;
  const now = new Date();
  // A token that was replaced during the read keeps its clean state.
  const where = { companyUuid_hostId: { companyUuid, hostId }, secret };
  const select = { hostId: true };
  const failures = results.filter((result) => !result.ok);
  const worked = failures.length < results.length;
  const stop = failures.find(({ code }) => code === "auth" || code === "rate_limited");
  if (stop) {
    const pausedUntil = stop.code === "auth" ? new Date(now.getTime() + REFUSED_PAUSE_MS) : stop.retryAt ?? new Date(now.getTime() + DEFAULT_PAUSE_MS);
    // Of two pauses the longer one counts.
    await didUpdate(prisma.gitHostConnection.update({
      where: { ...where, OR: [{ pausedUntil: null }, { pausedUntil: { lt: pausedUntil } }] },
      data: { lastError: stop.code, pausedUntil, ...(worked && { lastOkAt: now }) }, select,
    }));
    return;
  }
  // The host answered when it says that it has no access to one pull request.
  const lastError = worked || failures.some(({ code }) => code === "no_access") ? null : failures[0].code;
  // A read that started before a pause doesn't end it.
  await didUpdate(prisma.gitHostConnection.update({
    where: { ...where, OR: [{ pausedUntil: null }, { pausedUntil: { lte: now } }] },
    data: { pausedUntil: null, lastError, ...(worked && { lastOkAt: now }) }, select,
  }));
}

/** Without a pull request to read, no read would clear an old error. This asks the host again, unless it is still paused. */
export async function recheckConnection(companyUuid: string, hostId: string, signal: AbortSignal): Promise<void> {
  const row = await findRow(companyUuid, hostId);
  const context = row?.lastError && await getConnectionContext(companyUuid, hostId);
  if (!context || !context.ok) return;
  await noteReadResults(companyUuid, hostId, context.secret, [await checkGitHostConnection(context.provider, { token: context.token, signal })]);
}
