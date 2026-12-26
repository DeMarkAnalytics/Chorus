import { ApiError } from "@/lib/api-handler";
import logger from "@/lib/logger";
import { didUpdate } from "@/lib/conditional-update";
import { prisma } from "@/lib/prisma";
import { CHORUS_SECRETS_KEY_ENV, decryptSecret, encryptSecret, getSecretBoxStatus, secretAad } from "@/lib/secret-box";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import { requireWorkspaceAdmin } from "@/services/design-plugins/permissions";
import type { AuthContext } from "@/types/auth";
import { startExternalComms } from "../index";
import { isProviderConnected } from "../health";
import type { ExternalProviderModule } from "../provider";
import { findProviderModule } from "../registry";
import { applySettings, currentValues, readCommonSettings, savedCompanyUuid, type ConfigValues } from "../settings";
import { boundCompany } from "../targets";
import { mappableUsers } from "./identity";
import { ConfigReloadError, configProblem, problemDetails, type FieldProblems, type Problem } from "./problems";
import {
  UNREADABLE, effectiveValues, resolveFields, safeCheckError, toFieldView, validateResolved,
  type FieldView, type ProviderConfigDeclaration, type ResolvedField, type StoredConfig,
} from "./schema";

const log = logger.child({ module: "external-comms.config" });
const queues = new Map<string, Promise<unknown>>();

export interface ProviderConfigView {
  provider: string;
  secretsWritable: boolean;
  fields: FieldView[];
  updatedAt: string | null;
  updatedByName: string | null;
  connection: "connected" | "disconnected" | "disabled";
}

type Row = { provider: string; companyUuid: string; values: unknown; secrets: unknown; updatedByUuid: string; updatedAt: Date };
type Db = typeof prisma;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function aad(provider: string, key: string) {
  return secretAad("external-provider-config", provider, key);
}

function failure(status: number, code: string, problem: Problem, fields?: FieldProblems): ApiError {
  return new ApiError(code, problem.message, status, problemDetails(problem, fields));
}

const conflict = () => failure(409, "CONFLICT", configProblem("conflict"));

function requireAdmin(auth: AuthContext): void {
  requireWorkspaceAdmin(auth, problemDetails(configProblem("adminRequired")));
}

function requireProvider(id: string): ExternalProviderModule {
  const found = findProviderModule(id);
  if (!found) throw failure(404, "NOT_FOUND", configProblem("unknownProvider"));
  return found;
}

// Plaintext secrets for the effective config. A value that cannot be decrypted (key missing or rotated) counts as unset.
function decryptAll(provider: string, row: Row | null): StoredConfig["secrets"] {
  const out: StoredConfig["secrets"] = {};
  for (const [key, stored] of Object.entries(asRecord(row?.secrets))) {
    if (typeof stored !== "string") continue;
    try {
      out[key] = decryptSecret(stored, aad(provider, key), CHORUS_SECRETS_KEY_ENV);
    } catch {
      out[key] = UNREADABLE;
      log.warn({ provider, field: key }, "Stored secret could not be decrypted and is not used");
    }
  }
  return out;
}

function storedConfig(provider: string, row: Row | null): StoredConfig {
  return { values: asRecord(row?.values), secrets: decryptAll(provider, row) };
}

function readRow(provider: string, db: Db = prisma): Promise<Row | null> {
  return db.externalProviderConfig.findUnique({ where: { provider } });
}

// The company that owns a provider's config: the one it is bound to (env or already served), else the saved row's.
// An unbound provider is claimed only in a single-company deployment, never by whichever admin saves first.
async function assertCompany(extension: ExternalProviderModule, auth: AuthContext, row: Row | null): Promise<void> {
  const owner = (await boundCompany(extension)) ?? row?.companyUuid ?? await soleCompany();
  if (owner !== auth.companyUuid) {
    throw failure(403, "FORBIDDEN", configProblem("notAvailable"));
  }
}

async function soleCompany(): Promise<string | undefined> {
  const companies = await prisma.company.findMany({ select: { uuid: true }, take: 2 });
  return companies.length === 1 ? companies[0].uuid : undefined;
}

async function tableValues(decl: ProviderConfigDeclaration, companyUuid: string, db: Db): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, table] of Object.entries(decl.tables ?? {})) out[key] = await table.read(companyUuid, db);
  return out;
}

function resolveWithTables(decl: ProviderConfigDeclaration, stored: StoredConfig, tables: Record<string, unknown>): ResolvedField[] {
  return resolveFields(decl, { ...stored, values: { ...stored.values, ...tables } });
}

// Admin view. Secrets expose only isSet and source; stored ciphertext is never read into the response.
export async function getProviderConfigView(auth: AuthContext, provider: string): Promise<ProviderConfigView> {
  requireAdmin(auth);
  const extension = requireProvider(provider);
  const { declaration: decl } = extension;
  const row = await readRow(provider);
  await assertCompany(extension, auth, row);
  const own = row && row.companyUuid === auth.companyUuid ? row : null;
  // The view only reports isSet, so stored secrets need no decrypting (and stay "set" even when the key is unavailable).
  const secrets = Object.fromEntries(Object.keys(asRecord(own?.secrets)).map(key => [key, ""]));
  const resolved = resolveWithTables(decl, { values: asRecord(own?.values), secrets }, await tableValues(decl, auth.companyUuid, prisma));
  const [updatedByName, connection] = await Promise.all([
    own ? userName(auth.companyUuid, own.updatedByUuid) : null,
    connectionState(extension, resolved),
  ]);
  return {
    provider,
    secretsWritable: getSecretBoxStatus(CHORUS_SECRETS_KEY_ENV).available,
    fields: resolved.map(toFieldView),
    updatedAt: own?.updatedAt.toISOString() ?? null,
    updatedByName,
    connection,
  };
}

export interface MappableUser { uuid: string; name: string | null; email: string | null }

export async function listMappableUsers(auth: AuthContext, provider: string): Promise<MappableUser[]> {
  requireAdmin(auth);
  await assertCompany(requireProvider(provider), auth, await readRow(provider));
  const users = await prisma.user.findMany({
    where: mappableUsers(auth.companyUuid), select: { uuid: true, name: true, username: true, email: true, localEmail: true }, orderBy: [{ name: "asc" }, { uuid: "asc" }],
  });
  return users.map(user => ({ uuid: user.uuid, name: user.name || user.username, email: user.localEmail || user.email }));
}

async function userName(companyUuid: string, uuid: string): Promise<string | null> {
  return (await batchResolveActorIdentities(companyUuid, [{ type: "user", uuid }])).get(`user:${uuid}`)?.name ?? null;
}

async function connectionState(extension: ExternalProviderModule, resolved: ResolvedField[]): Promise<ProviderConfigView["connection"]> {
  try {
    if (!readCommonSettings(extension, effectiveValues(resolved)).enabled) return "disabled";
  } catch {
    // Saved values the provider's settings code throws on must still load, so that an admin can correct them.
    // Whether the provider is switched on is unknown then, and the live state is shown.
  }
  return await isProviderConnected(extension.id) ? "connected" : "disconnected";
}

// A provider's own checks on a save are handed the plain secrets, and the message of an error they did not plan for could
// quote one. Such an error would reach the API log in full, so it is replaced. A ConfigReloadError is a declared refusal.
async function checked<T>({ displayName }: ExternalProviderModule, check: () => T | Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (error) {
    if (error instanceof ConfigReloadError) throw error;
    throw safeCheckError(`The settings of ${displayName}`, error);
  }
}

// Saved values that the provider's own check throws on count as having no known problems, so that they can be corrected.
function problemsBefore(decl: ProviderConfigDeclaration, before: ResolvedField[]): FieldProblems {
  try {
    return validateResolved(decl, before);
  } catch {
    return {};
  }
}

function serialize<T>(provider: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(provider) ?? Promise.resolve()).then(task, task);
  queues.set(provider, run.catch(() => undefined));
  return run;
}

// PUT body: { fields: { [key]: value | null }, updatedAt? }. null clears a stored value (secret or not).
// `updatedAt` is the one the caller read; a config saved since then is a conflict, so a stale page cannot overwrite it.
export function updateProviderConfig(auth: AuthContext, provider: string, input: unknown): Promise<ProviderConfigView> {
  requireAdmin(auth);
  const extension = requireProvider(provider);
  const fields = asRecord(asRecord(input).fields);
  if (!input || typeof input !== "object" || !("fields" in input) || Object.keys(fields).length === 0) {
    throw failure(422, "VALIDATION_ERROR", configProblem("noChanges"), { fields: configProblem("emptyObject") });
  }
  const { updatedAt } = asRecord(input);
  return serialize(provider, () => applyUpdate(auth, extension, fields, updatedAt));
}

async function applyUpdate(auth: AuthContext, extension: ExternalProviderModule, patch: Record<string, unknown>, readAt?: unknown) {
  const { id: provider, declaration: decl } = extension;
  const row = await readRow(provider);
  await assertCompany(extension, auth, row);
  const { companyUuid } = auth;
  const savedAt = row?.companyUuid === companyUuid ? row.updatedAt.toISOString() : null;
  if (readAt !== undefined && readAt !== savedAt) throw conflict();
  const known = new Map(decl.fields.map(field => [field.key, field]));
  // A row bound to another workspace is not a starting point for this one.
  const current = storedConfig(provider, row && row.companyUuid !== companyUuid ? null : row);
  const currentTables = await tableValues(decl, companyUuid, prisma);
  const before = resolveWithTables(decl, current, currentTables);
  const sourceOf = new Map(before.map(entry => [entry.field.key, entry.source]));

  // Unknown names are not echoed: a token sent as a name would reach the response and the logs.
  if (Object.keys(patch).some(key => !known.has(key))) throw failure(422, "VALIDATION_ERROR", configProblem("unknownField"), { fields: configProblem("unknownField") });
  const envSet: FieldProblems = {};
  for (const key of Object.keys(patch)) {
    const field = known.get(key)!;
    if (sourceOf.get(key) === "env") envSet[key] = configProblem("envSet", { name: field.envVar! });
  }
  if (Object.keys(envSet).length) throw failure(409, "ENV_OVERRIDE", configProblem("envOverride"), envSet);

  const writesSecret = Object.entries(patch).filter(([key, value]) => known.get(key)!.type === "secret" && value !== null);
  if (writesSecret.length && !getSecretBoxStatus(CHORUS_SECRETS_KEY_ENV).available) {
    throw failure(409, "SECRETS_UNAVAILABLE", configProblem("secretsUnavailable"),
      Object.fromEntries(writesSecret.map(([key]) => [key, configProblem("secretsKeyMissing")])));
  }

  const nextValues = { ...current.values };
  const nextSecrets = { ...current.secrets };
  const nextTables = { ...currentTables };
  for (const [key, value] of Object.entries(patch)) {
    const field = known.get(key)!;
    const bag = field.type === "secret" ? nextSecrets as Record<string, unknown> : field.table ? nextTables : nextValues;
    if (value !== null) bag[key] = value;
    else if (field.table) bag[key] = field.default;
    else delete bag[key];
  }
  const after = resolveWithTables(decl, { values: nextValues, secrets: nextSecrets as Record<string, string> }, nextTables);
  // Only problems this edit introduces block it; one already present (e.g. an undecryptable token) must not lock other fields.
  const existing = problemsBefore(decl, before);
  const errors = Object.fromEntries(Object.entries(await checked(extension, () => validateResolved(decl, after)))
    .filter(([key, { message }]) => key in patch || existing[key]?.message !== message));
  for (const [key, table] of Object.entries(decl.tables ?? {})) {
    if (key in patch && patch[key] !== null && !errors[key]) {
      const problem = await table.validate?.(companyUuid, patch[key], prisma);
      if (problem) errors[key] = problem;
    }
  }
  if (!Object.keys(errors).length && decl.checkWrites) {
    const written = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== null));
    Object.assign(errors, await checked(extension, async () => decl.checkWrites?.(companyUuid, written, prisma)));
  }
  if (Object.keys(errors).length) throw failure(422, "VALIDATION_ERROR", configProblem("invalidConfig"), errors);

  const previousEffective = effectiveValues(before);
  const nextEffective = effectiveValues(after);
  try {
    await checked(extension, async () => decl.prepare?.(nextEffective, previousEffective));
  } catch (error) {
    if (error instanceof ConfigReloadError) throw failure(422, "RELOAD_REJECTED", error.problem, error.fields);
    throw error;
  }

  const ciphertext: Record<string, string> = { ...asRecord(row && row.companyUuid !== companyUuid ? null : row?.secrets) } as Record<string, string>;
  for (const [key, value] of Object.entries(patch)) {
    if (known.get(key)!.type !== "secret") continue;
    if (value === null) delete ciphertext[key];
    else ciphertext[key] = encryptSecret(String(value), aad(provider, key), CHORUS_SECRETS_KEY_ENV);
  }
  const storedValues = Object.fromEntries(Object.entries(nextValues).filter(([key]) => known.has(key) && !known.get(key)!.table));
  try {
    await prisma.$transaction(async tx => {
      const data = { companyUuid, values: storedValues as object, secrets: ciphertext as object, updatedByUuid: auth.actorUuid };
      if (row) {
        // A row from another workspace is replaced on purpose: the deployer rebound the integration, and nothing of the old row is carried over.
        const saved = await didUpdate(tx.externalProviderConfig.update({
          where: { provider, updatedAt: row.updatedAt }, data, select: { provider: true },
        }));
        if (!saved) throw conflict();
      } else {
        await tx.externalProviderConfig.create({ data: { provider, ...data } });
      }
      for (const [key, table] of Object.entries(decl.tables ?? {})) {
        if (key in patch) await table.write(companyUuid, nextTables[key], tx);
      }
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if ((error as { code?: string }).code === "P2002") throw conflict();
    throw error;
  }
  try {
    applyAndStart(extension, nextEffective, companyUuid);
  } catch (error) {
    // The row is saved; every instance, this one included, picks it up on the next sync.
    log.error({ provider, error: error instanceof Error ? error.name : "unknown" }, "Saved provider configuration could not be applied immediately");
  }
  return getProviderConfigView(auth, provider);
}

function applyAndStart(extension: ExternalProviderModule, values: ConfigValues, companyUuid: string): void {
  const { id } = extension;
  const previous = { values: currentValues(extension), companyUuid: savedCompanyUuid(id) };
  applySettings(id, values, companyUuid);
  try {
    startExternalComms(extension);
  } catch (error) {
    // Do not leave settings active that the runner could not start with.
    applySettings(id, previous.values, previous.companyUuid);
    throw error;
  }
}

export async function configUpdatedAt(provider: string, db: Db = prisma): Promise<number> {
  const row = await db.externalProviderConfig.findUnique({ where: { provider }, select: { updatedAt: true } });
  return row?.updatedAt.getTime() ?? 0;
}

// Effective settings (env > stored > default) for the running process; null when the config is unusable.
export async function loadProviderSettings(extension: ExternalProviderModule, db: Db = prisma) {
  const { id: provider, declaration: decl } = extension;
  const saved = await readRow(provider, db);
  // A row saved for a workspace the deployment is no longer bound to is not applied (nor shown to the new workspace's admins).
  const bound = saved ? await boundCompany(extension) : undefined;
  const row = saved && bound && saved.companyUuid !== bound ? null : saved;
  if (saved && !row) log.warn({ provider, saved: saved.companyUuid }, "Stored provider configuration belongs to another workspace and is ignored");
  const stored = storedConfig(provider, row);
  // Entities decide which workspace a provider routes into; ignore any that is not in the row's own workspace.
  if (row && decl.checkWrites) {
    const bad = await decl.checkWrites(row.companyUuid, stored.values, db);
    for (const key of Object.keys(bad)) {
      log.error({ provider, field: key }, "Stored entity is not in the bound workspace and is ignored");
      delete stored.values[key];
    }
  }
  const resolved = resolveFields(decl, stored);
  const errors = validateResolved(decl, resolved);
  if (Object.keys(errors).length) {
    log.error({ provider, fields: Object.keys(errors) }, "Provider configuration is invalid and is ignored");
    return null;
  }
  return { values: effectiveValues(resolved), companyUuid: row?.companyUuid, updatedAt: saved?.updatedAt.getTime() ?? 0 };
}
