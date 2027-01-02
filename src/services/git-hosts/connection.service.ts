// One read-only access token per company and Git host, saved by a workspace admin or given in the server's environment.
// Only workspace admins see the connection. A token from the environment wins, and nobody can change it here.
import { createHash } from "node:crypto";
import { ApiError } from "@/lib/api-handler";
import { didUpdate } from "@/lib/conditional-update";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { CHORUS_SECRETS_KEY_ENV, decryptSecret, encryptSecret, getSecretBoxStatus, secretAad } from "@/lib/secret-box";
import { requireWorkspaceAdmin } from "@/services/design-plugins/permissions";
import type { AuthContext } from "@/types/auth";
import { environmentConnections, environmentHostIds, environmentToken } from "./environment";
import { checkGitHostConnection, GIT_HOST_ERROR_CODES, type GitHostErrorCode, type GitHostProvider, type GitHostResult } from "./provider";
import { getGitHost } from "./registry";

const log = logger.child({ module: "git-hosts" });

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
  /** The environment variable that supplies the token, or null for a saved one. */
  envVar: string | null;
  /** IDs of the permissions that the token lacks to read checks. The plugin has a text for each. */
  missingPermissions: string[];
  permissionsHelpUrl: string | null;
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

function readToken(row: { companyUuid: string; hostId: string; secret: string }): string | null {
  try {
    return decryptSecret(row.secret, aad(row.companyUuid, row.hostId), CHORUS_SECRETS_KEY_ENV);
  } catch {
    return null;
  }
}

const UNKNOWN_STATE = { accountLogin: null, tokenExpiresAt: null, lastOkAt: null, lastError: null, pausedUntil: null, missingPermissions: [] as string[] };

const hashToken = (companyUuid: string, hostId: string, token: string) => createHash("sha256").update(JSON.stringify([companyUuid, hostId, token])).digest("hex");

interface Connection {
  /** null: the saved token can't be decrypted. */
  token: string | null;
  /** Identifies the token in the database: the ciphertext of a saved one, the hash of one from the environment. */
  secret: string;
  envVar: string | null;
  accountLogin: string | null;
  tokenExpiresAt: Date | null;
  lastOkAt: Date | null;
  lastError: string | null;
  pausedUntil: Date | null;
  missingPermissions: string[];
}

async function findConnection(companyUuid: string, provider: GitHostProvider): Promise<Connection | null> {
  const where = { companyUuid_hostId: { companyUuid, hostId: provider.id } };
  const token = environmentToken(companyUuid, provider);
  if (token === null) {
    const row = await prisma.gitHostConnection.findUnique({ where });
    return row && { ...row, token: readToken(row), envVar: null };
  }
  const secret = hashToken(companyUuid, provider.id, token);
  const row = await prisma.gitHostEnvironmentState.findUnique({ where });
  return { ...(row?.tokenHash === secret ? row : UNKNOWN_STATE), token, secret, envVar: provider.tokenEnvVar };
}

async function view(companyUuid: string, provider: GitHostProvider): Promise<GitHostConnectionView> {
  const row = await findConnection(companyUuid, provider);
  const lastError = GIT_HOST_ERROR_CODES.filter(code => code !== "no_access").find(code => code === row?.lastError) ?? null;
  return {
    hostId: provider.id,
    connected: !!row,
    secretsWritable: getSecretBoxStatus(CHORUS_SECRETS_KEY_ENV).available,
    account: row?.accountLogin ?? null,
    tokenExpiresAt: row?.tokenExpiresAt?.toISOString() ?? null,
    lastOkAt: row?.lastOkAt?.toISOString() ?? null,
    problem: row && row.token === null ? "token_unreadable" : lastError,
    envVar: row?.envVar ?? null,
    missingPermissions: row?.missingPermissions ?? [],
    permissionsHelpUrl: provider.permissionsHelpUrl ?? null,
  };
}

export async function getGitHostConnection(auth: AuthContext, hostId: string): Promise<GitHostConnectionView> {
  return view(auth.companyUuid, requireHost(auth, hostId));
}

function requireSavedToken(companyUuid: string, provider: GitHostProvider) {
  if (environmentToken(companyUuid, provider) === null) return;
  throw new ApiError("ENV_OVERRIDE", `The token is set on the server with ${provider.tokenEnvVar} and can't be changed here`, 409);
}

// Nothing is stored unless the host accepts the token, so a failed replacement keeps the old one.
export async function setGitHostConnection(auth: AuthContext, hostId: string, input: unknown, signal: AbortSignal): Promise<GitHostConnectionView> {
  const provider = requireHost(auth, hostId);
  requireSavedToken(auth.companyUuid, provider);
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
    missingPermissions: [],
    updatedByUuid: auth.actorUuid,
  };
  await prisma.gitHostConnection.upsert({
    where: { companyUuid_hostId: { companyUuid, hostId } }, create: { companyUuid, hostId, ...data }, update: data, select: { hostId: true },
  });
  return view(companyUuid, provider);
}

export async function deleteGitHostConnection(auth: AuthContext, hostId: string): Promise<GitHostConnectionView> {
  const provider = requireHost(auth, hostId);
  requireSavedToken(auth.companyUuid, provider);
  await prisma.gitHostConnection.deleteMany({ where: { companyUuid: auth.companyUuid, hostId } });
  return view(auth.companyUuid, provider);
}

/** The Git hosts this company has a connection to, whether or not it works now. */
export async function connectedGitHosts(companyUuid: string, db: Pick<typeof prisma, "gitHostConnection"> = prisma): Promise<Set<string>> {
  const rows = await db.gitHostConnection.findMany({ where: { companyUuid }, select: { hostId: true } });
  return new Set([...rows.map(row => row.hostId), ...environmentHostIds(companyUuid)]);
}

/** Every connection of every company, for the timer. */
export async function allConnections(): Promise<{ companyUuid: string; hostId: string }[]> {
  const [saved, given] = await Promise.all([
    prisma.gitHostConnection.findMany({ select: { companyUuid: true, hostId: true } }),
    environmentConnections(),
  ]);
  return [...given, ...saved.filter(row => !given.some(({ companyUuid, hostId }) => companyUuid === row.companyUuid && hostId === row.hostId))];
}

/**
 * Remembers since when the pull requests of this company are watched on a host. Written once, before the first read. What was recorded
 * earlier starts without a message.
 */
export async function noteWatchStart(companyUuid: string, hostId: string): Promise<void> {
  // One statement that waits for a deletion of the company that is running. The time is this server's, like that of the records and reads.
  await prisma.$executeRaw`
    INSERT INTO "GitHostWatchStart" ("companyUuid", "hostId", "watchedSince")
    SELECT "uuid", ${hostId}, ${new Date()} FROM "Company" WHERE "uuid" = ${companyUuid} FOR KEY SHARE
    ON CONFLICT DO NOTHING`;
}

// How long nothing is read after the host refused the token, and after a rate limit that names no time.
const REFUSED_PAUSE_MS = 30 * 60_000;
const DEFAULT_PAUSE_MS = 60_000;

type ConnectionContext = { ok: true; provider: GitHostProvider; token: string; secret: string; missingPermissions: string[] } | { ok: false; code: GitHostReadError };

function toContext(provider: GitHostProvider, row: Connection): ConnectionContext {
  const { token } = row;
  // Before the pause, so that idea pages and Settings name the same problem.
  if (token === null) return { ok: false, code: "token_unreadable" };
  if (row.pausedUntil && row.pausedUntil > new Date()) return { ok: false, code: row.lastError === "auth" ? "auth" : "rate_limited" };
  return { ok: true, provider, token, secret: row.secret, missingPermissions: row.missingPermissions };
}

/**
 * For server code that reads from the host. null means not connected. A failure means that nothing may be read now:
 * the saved token can't be decrypted, or the host refused it or asked to wait.
 */
export async function getConnectionContext(companyUuid: string, hostId: string): Promise<ConnectionContext | null> {
  const provider = getGitHost(hostId);
  const row = provider && await findConnection(companyUuid, provider);
  return row ? toContext(provider, row) : null;
}

type StateChange = { lastOkAt?: Date; lastError?: string | null; pausedUntil?: Date | null; accountLogin?: string; tokenExpiresAt?: Date | null; missingPermissions?: string[] };

/** Changes the state of the connection unless its token was replaced since `secret` was read, or its pause is not in `pausedUntil`. */
async function changeState(companyUuid: string, hostId: string, secret: string, data: StateChange, pausedUntil?: { lt: Date } | { lte: Date }): Promise<boolean> {
  const key = { companyUuid, hostId };
  const where = { companyUuid_hostId: key, ...(pausedUntil && { OR: [{ pausedUntil: null }, { pausedUntil }] }) };
  const select = { hostId: true };
  const provider = getGitHost(hostId);
  const token = provider ? environmentToken(companyUuid, provider) : null;
  if (token === null) return didUpdate(prisma.gitHostConnection.update({ where: { ...where, secret }, data, select }));
  if (hashToken(companyUuid, hostId, token) !== secret) return false;
  const change = () => didUpdate(prisma.gitHostEnvironmentState.update({ where: { ...where, tokenHash: secret }, data, select }));
  if (await change()) return true;
  const exists = await prisma.$transaction(async (tx) => {
    // The workspace can be deleted during a read. This waits for a deletion that is running, so the row doesn't come back.
    const found = await tx.$queryRaw<{ uuid: string }[]>`SELECT uuid FROM "Company" WHERE uuid = ${companyUuid} FOR KEY SHARE`;
    // Not an upsert: two servers that create the row at the same moment would conflict.
    if (found.length) await tx.gitHostEnvironmentState.createMany({ data: { ...key, tokenHash: secret }, skipDuplicates: true });
    return found.length > 0;
  });
  if (!exists) return false;
  await didUpdate(prisma.gitHostEnvironmentState.update({
    where: { companyUuid_hostId: key, tokenHash: { not: secret } }, data: { tokenHash: secret, ...UNKNOWN_STATE }, select,
  }));
  return change();
}

/** Stores what a read says about the connection, and pauses it when the host asks for that. `secret` is the one the read used. */
export async function noteReadResults(companyUuid: string, hostId: string, secret: string, results: GitHostResult[]): Promise<void> {
  if (!results.length) return;
  const now = new Date();
  const failures = results.filter((result) => !result.ok);
  const worked = failures.length < results.length;
  const stop = failures.find(({ code }) => code === "auth" || code === "rate_limited");
  if (stop) {
    const pausedUntil = stop.code === "auth" ? new Date(now.getTime() + REFUSED_PAUSE_MS) : stop.retryAt ?? new Date(now.getTime() + DEFAULT_PAUSE_MS);
    // Of two pauses the longer one counts.
    const changed = await changeState(companyUuid, hostId, secret, { lastError: stop.code, pausedUntil, ...(worked && { lastOkAt: now }) }, { lt: pausedUntil });
    // Where nobody can open Settings, only the log shows this.
    if (changed && stop.code === "auth") log.warn({ companyUuid, hostId }, "The Git host rejected the token");
    return;
  }
  // The host answered when it says that it has no access to one pull request.
  const lastError = worked || failures.some(({ code }) => code === "no_access") ? null : failures[0].code;
  // A read that started before a pause doesn't end it.
  await changeState(companyUuid, hostId, secret, { pausedUntil: null, lastError, ...(worked && { lastOkAt: now }) }, { lte: now });
}

/** Stores which permissions the token lacks to read checks. The state of the connection stays as it is: everything else still works. */
export async function noteMissingPermissions(companyUuid: string, hostId: string, secret: string, missingPermissions: string[]): Promise<void> {
  await changeState(companyUuid, hostId, secret, { missingPermissions });
}

/**
 * Asks the host about the connection, unless it is paused, in two cases: no pull request was read that could clear an old error,
 * or the account of a token from the environment is not known yet.
 */
export async function recheckConnection(companyUuid: string, hostId: string, signal: AbortSignal, { hadWork }: { hadWork: boolean }): Promise<void> {
  const provider = getGitHost(hostId);
  if (!provider || (hadWork && environmentToken(companyUuid, provider) === null)) return;
  const row = await findConnection(companyUuid, provider);
  const isUnknown = !!row?.envVar && row.accountLogin === null;
  if (!row || (!isUnknown && (hadWork || !row.lastError))) return;
  const context = toContext(provider, row);
  if (!context.ok) return;
  const check = await checkGitHostConnection(provider, { token: context.token, signal });
  // After work, a check that succeeds must not hide that the pull requests could not be read.
  if (!check.ok || !hadWork) await noteReadResults(companyUuid, hostId, context.secret, [check]);
  if (isUnknown && check.ok) await changeState(companyUuid, hostId, context.secret, { accountLogin: check.account, tokenExpiresAt: check.tokenExpiresAt });
}
