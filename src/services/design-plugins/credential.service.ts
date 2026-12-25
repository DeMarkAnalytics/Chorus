import { createHash } from "node:crypto";
import { ApiError } from "@/lib/api-handler";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret, getSecretBoxStatus, secretAad, SecretBoxError } from "@/lib/secret-box";
import type { AuthContext } from "@/types/auth";
import { getProviderConfig, requireProvider } from "./config.service";
import { getDesignProvider } from "./registry";
import type { CredentialActor, CredentialActorType } from "./credential-cleanup";
import { requireDesignPermission, requireWorkspaceAdmin } from "./permissions";

const log = logger.child({ module: "design-plugins" });

export type CredentialScope = "read" | "write";

// Never carries the secret.
export interface CredentialStatus {
  linked: boolean;
  scope: CredentialScope | null;
  expiresAt: string | null;
  updatedAt: string | null;
}

export interface CredentialStatusWithActor extends CredentialStatus, CredentialActor {
  actorName: string | null;
}

const MAX_TOKEN_LENGTH = 4096;
export const UNLINKED: CredentialStatus = { linked: false, scope: null, expiresAt: null, updatedAt: null };

type CredentialRow = { secret: string; scope: string; expiresAt: Date | null; updatedAt: Date };

const isExpired = (row: { expiresAt: Date | null }) => !!row.expiresAt && row.expiresAt.getTime() <= Date.now();

// An expired token reads as unlinked, matching getCredentialForActor.
function toStatus(row: CredentialRow | null, binding: string | null): CredentialStatus {
  if (!row || binding === null || !row.secret.startsWith(binding)) return UNLINKED;
  return { linked: !isExpired(row), scope: row.scope as CredentialScope, expiresAt: row.expiresAt?.toISOString() ?? null, updatedAt: row.updatedAt.toISOString() };
}

// Super admins have no design identity; only users and agents hold tokens.
export function credentialActorOf(auth: AuthContext): CredentialActor {
  if (auth.type !== "user" && auth.type !== "agent") {
    throw new ApiError("FORBIDDEN", "Only users and agents can hold design credentials", 403);
  }
  return { actorType: auth.type, actorUuid: auth.actorUuid };
}

// An OpenPencil token belongs to one server, so the caller names that server (expectedBaseUrl) when saving it.
export const credentialNeedsServerAddress = (providerId: string) => providerId === "openpencil";

// OpenPencil tokens belong to the normalized server URL, including its path prefix.
// The public prefix lets status reads detect server changes without decrypting tokens.
// Authenticate it as well, preserving the existing format for other providers.
function serverBinding(providerId: string, config: Record<string, unknown>): string | null {
  if (!credentialNeedsServerAddress(providerId)) return "";
  if (typeof config.baseUrl !== "string" || !config.baseUrl) return null;
  return createHash("sha256").update(config.baseUrl).digest("hex") + ":";
}

async function currentBinding(companyUuid: string, providerId: string) {
  if (!credentialNeedsServerAddress(providerId)) return "";
  return serverBinding(providerId, (await getProviderConfig(companyUuid, providerId)).config);
}

function aadFor(companyUuid: string, providerId: string, actor: CredentialActor, binding: string) {
  return secretAad(companyUuid, providerId, actor.actorType, actor.actorUuid, ...(binding ? [binding] : []));
}

function key(companyUuid: string, providerId: string, actor: CredentialActor) {
  return { companyUuid_providerId_actorType_actorUuid: { companyUuid, providerId, ...actor } };
}

export async function getOwnCredentialStatus(auth: AuthContext, providerId: string): Promise<CredentialStatus> {
  requireDesignPermission(auth, "admin");
  const actor = credentialActorOf(auth);
  const row = await prisma.designCredential.findUnique({ where: key(auth.companyUuid, providerId, actor) });
  return toStatus(row, await currentBinding(auth.companyUuid, providerId));
}

export async function listOwnCredentialStatuses(auth: AuthContext): Promise<Map<string, CredentialStatus>> {
  const actor = credentialActorOf(auth);
  const rows = await prisma.designCredential.findMany({ where: { companyUuid: auth.companyUuid, ...actor } });
  return new Map(await Promise.all(rows.map(async (row) =>
    [row.providerId, toStatus(row, await currentBinding(auth.companyUuid, row.providerId))] as const)));
}

// Workspace admin only: list linked actors for provider credential revocation.
export async function listProviderCredentials(auth: AuthContext, providerId: string): Promise<CredentialStatusWithActor[]> {
  requireWorkspaceAdmin(auth);
  requireProvider(providerId);
  const rows = await prisma.designCredential.findMany({
    where: { companyUuid: auth.companyUuid, providerId },
    orderBy: { updatedAt: "desc" },
  });
  const ids = (type: CredentialActorType) => rows.filter((r) => r.actorType === type).map((r) => r.actorUuid);
  const [users, agents] = await Promise.all([
    prisma.user.findMany({ where: { companyUuid: auth.companyUuid, uuid: { in: ids("user") } }, select: { uuid: true, name: true, email: true } }),
    prisma.agent.findMany({ where: { companyUuid: auth.companyUuid, uuid: { in: ids("agent") } }, select: { uuid: true, name: true } }),
  ]);
  const names = new Map<string, string | null>([
    ...users.map((u) => [`user:${u.uuid}`, u.name ?? u.email ?? null] as const),
    ...agents.map((a) => [`agent:${a.uuid}`, a.name] as const),
  ]);
  const binding = await currentBinding(auth.companyUuid, providerId);
  return rows.map((row) => ({
    ...toStatus(row, binding),
    actorType: row.actorType as CredentialActorType,
    actorUuid: row.actorUuid,
    actorName: names.get(`${row.actorType}:${row.actorUuid}`) ?? null,
  }));
}

function parseExpiresAt(value: unknown): Date | null {
  if (value === undefined || value === null) return null;
  const date = typeof value === "string" ? new Date(value) : new Date(NaN);
  if (Number.isNaN(date.getTime()) || date.getTime() <= Date.now()) {
    throw new ApiError("VALIDATION_ERROR", "expiresAt must be a future ISO date", 422);
  }
  return date;
}

export interface SetCredentialInput { expectedBaseUrl?: unknown; token?: unknown; scope?: unknown; expiresAt?: unknown }

// Sets or replaces the caller's own token. The plaintext is only ever passed to encryptSecret.
export async function setOwnCredential(auth: AuthContext, providerId: string, input: SetCredentialInput): Promise<CredentialStatus> {
  requireDesignPermission(auth, "admin");
  const actor = credentialActorOf(auth);
  const { displayName } = requireProvider(providerId);
  const { enabled, config } = await getProviderConfig(auth.companyUuid, providerId);
  const binding = serverBinding(providerId, config);
  if (!enabled || binding === null) {
    throw new ApiError("CONFLICT", "This design provider is not enabled for the workspace", 409);
  }

  if (credentialNeedsServerAddress(providerId) && input.expectedBaseUrl !== config.baseUrl) {
    // Never name the configured address: only workspace admins may read it. A person with design:admin
    // is one and reads it in Settings; an agent can't, so the admin gives it the address.
    const next = auth.type === "agent"
      ? "Send its address as expectedBaseUrl, exactly as Settings shows it. The workspace administrator gives you that address along with the design:admin grant; don't take it from agentConnection."
      : "Reload Settings and save again, or send the address shown there as expectedBaseUrl.";
    throw new ApiError("CONFLICT", `Confirm the current ${displayName} server before saving a token. ${next}`, 409);
  }

  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (!token || token.length > MAX_TOKEN_LENGTH || /\s/.test(token)) {
    throw new ApiError("VALIDATION_ERROR", `token must be a non-empty string without whitespace, up to ${MAX_TOKEN_LENGTH} characters`, 422);
  }
  if (input.scope !== "read" && input.scope !== "write") {
    throw new ApiError("VALIDATION_ERROR", 'scope must be "read" or "write"', 422);
  }
  const expiresAt = parseExpiresAt(input.expiresAt);

  const storage = getSecretBoxStatus();
  if (!storage.available) {
    const problem = storage.reason === "key_invalid" ? "DESIGN_CREDENTIALS_KEY is invalid (it must be 32 bytes, base64-encoded)" : "DESIGN_CREDENTIALS_KEY is not set";
    throw new ApiError("SERVICE_UNAVAILABLE", `Credential storage is not configured: ${problem}. Nothing was stored.`, 503);
  }
  const secret = binding + encryptSecret(token, aadFor(auth.companyUuid, providerId, actor, binding));
  const data = { secret, scope: input.scope, expiresAt };
  const row = await prisma.designCredential.upsert({
    where: key(auth.companyUuid, providerId, actor),
    create: { companyUuid: auth.companyUuid, providerId, ...actor, ...data },
    update: data,
  });
  log.info({ providerId, ...actor }, "Design credential set");
  return toStatus(row, binding);
}

async function ownsAgent(auth: AuthContext, { actorType, actorUuid }: CredentialActor): Promise<boolean> {
  if (actorType !== "agent") return false;
  const where = { uuid: actorUuid, companyUuid: auth.companyUuid, ownerUuid: auth.actorUuid, builtInKind: null };
  return (await prisma.agent.count({ where })) > 0;
}

// Own token by default; naming another actor needs that agent's owner or a workspace admin. Idempotent.
export async function revokeCredential(auth: AuthContext, providerId: string, target?: CredentialActor): Promise<CredentialStatus> {
  const self = credentialActorOf(auth);
  const actor = target ?? self;
  if (actor.actorType === self.actorType && actor.actorUuid === self.actorUuid) requireDesignPermission(auth, "admin");
  else if (!(await ownsAgent(auth, actor))) requireWorkspaceAdmin(auth);
  await prisma.designCredential.deleteMany({ where: { companyUuid: auth.companyUuid, providerId, ...actor } });
  log.info({ providerId, ...actor, revokedBy: self.actorUuid }, "Design credential revoked");
  return UNLINKED;
}

// Internal: the plaintext for provider calls. Missing, expired, undecryptable or disabled-provider rows read as "not linked".
export async function getCredentialForActor(companyUuid: string, providerId: string, actor: CredentialActor): Promise<string | undefined> {
  return (await providerCredential(companyUuid, providerId, actor))?.token;
}

// Read scope and token together so a concurrent replacement cannot mix their permissions.
export async function providerCredential(
  companyUuid: string, providerId: string, actor: CredentialActor, callConfig?: Record<string, unknown>,
) {
  if (!getDesignProvider(providerId)) return undefined;
  // Use the very same destination as the request even if an admin switches servers mid-call.
  if (!callConfig) {
    const current = await getProviderConfig(companyUuid, providerId);
    if (!current.enabled) return undefined;
    callConfig = current.config;
  }
  const binding = serverBinding(providerId, callConfig);
  const row = await prisma.designCredential.findUnique({ where: key(companyUuid, providerId, actor) });
  if (!row || isExpired(row) || binding === null || !row.secret.startsWith(binding)) return undefined;
  try {
    return { token: decryptSecret(row.secret.slice(binding.length), aadFor(companyUuid, providerId, actor, binding)), scope: row.scope as CredentialScope };
  } catch (err) {
    log.error({ providerId, ...actor, code: err instanceof SecretBoxError ? err.code : "unknown" }, "Design credential could not be decrypted");
    return undefined;
  }
}
