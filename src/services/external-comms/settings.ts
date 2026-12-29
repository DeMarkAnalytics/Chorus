import { effectiveValues, resolveFields, safeReadError, type ProviderConfigDeclaration } from "./config/schema";
import type { ExternalProviderModule } from "./provider";

/** A provider's effective settings by field key, secrets included. Only the provider's own code reads individual fields. */
export type ConfigValues = Record<string, unknown>;

export interface WatchdogThresholds {
  errorWindowMs: number;
  shortSessionMs: number;
  retryMinMs: number;
  retryMaxMs: number;
  errorStormCount: number;
  shortSessionLimit: number;
}

export const DEFAULT_WATCHDOG: WatchdogThresholds = {
  errorWindowMs: 300_000,
  shortSessionMs: 30_000,
  retryMinMs: 5_000,
  retryMaxMs: 60_000,
  errorStormCount: 20,
  shortSessionLimit: 3,
};

/** An outage is reported to the admins only after this long. Many services close a connection every few hours as a matter of routine. */
export const OUTAGE_NOTICE_MS = 5 * 60_000;

export const DAY_MS = 24 * 60 * 60 * 1_000;
export const DEFAULT_SUBSCRIPTION_WINDOW_MS = 14 * DAY_MS;

/** The settings every provider has. Core reads nothing else of a provider's configuration. */
export interface CommonSettings {
  enabled: boolean;
  /** The workspace the deployment itself binds the provider to. The saved row's workspace is kept apart: see `savedCompanyUuid`. */
  companyUuid?: string;
  /** Platform ID of the person whose direct messages Chorus replays. */
  adminUser?: string;
  /** `<type>:<uuid>` of the item that receives direct messages without a route. */
  defaultDmEntity?: string;
  /** `<type>:<uuid>` of the item that receives health notices. */
  opsEntity?: string;
  subscriptionWindowMs: number;
  /** Position in the admin's direct messages to replay from when there is no checkpoint yet. */
  historyStart?: string;
  watchdog: WatchdogThresholds;
}

interface AppliedSettings {
  values?: ConfigValues;
  companyUuid?: string;
  generation: number;
}

// globalThis so the instrumentation bundle and route bundles share the applied settings.
const globalState = globalThis as typeof globalThis & { chorusExternalSettings?: Map<string, AppliedSettings> };
const applied = globalState.chorusExternalSettings ??= new Map();

export function envValues(declaration: ProviderConfigDeclaration): ConfigValues {
  return effectiveValues(resolveFields(declaration, { values: {}, secrets: {} }));
}

/** What the running code uses. Before any stored config is applied, this comes straight from env. */
export function currentValues({ id, declaration }: ExternalProviderModule): ConfigValues {
  return applied.get(id)?.values ?? envValues(declaration);
}

export function readCommonSettings(extension: ExternalProviderModule, values: ConfigValues): CommonSettings {
  try {
    return extension.commonSettings(values);
  } catch (error) {
    throw safeReadError(`The settings of ${extension.displayName}`, error);
  }
}

export function currentSettings(extension: ExternalProviderModule): CommonSettings {
  return readCommonSettings(extension, currentValues(extension));
}

/** The settings that say which workspace the deployment binds the provider to. When saved values make the provider's settings
 * code throw, the deployment's own values (env and defaults) answer, so that such values cannot decide who may correct them. */
export function bindingSettings(extension: ExternalProviderModule): CommonSettings {
  try {
    return currentSettings(extension);
  } catch {
    return readCommonSettings(extension, envValues(extension.declaration));
  }
}

/** The workspace whose saved settings are applied, if any. */
export const savedCompanyUuid = (provider: string) => applied.get(provider)?.companyUuid;

/** The workspace a provider serves: the deployment's binding, else the one its saved settings belong to. */
export function servedCompanyUuid(extension: ExternalProviderModule): string | undefined {
  return currentSettings(extension).companyUuid || savedCompanyUuid(extension.id);
}

// Bumped on every apply, so a poll that read the database before a local save can tell its result is stale.
export const settingsGeneration = (provider: string) => applied.get(provider)?.generation ?? 0;

export function applySettings(provider: string, values: ConfigValues, companyUuid?: string): void {
  applied.set(provider, { values, companyUuid, generation: settingsGeneration(provider) + 1 });
}

export function resetSettings(provider: string): void {
  applied.set(provider, { generation: settingsGeneration(provider) });
}
