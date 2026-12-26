import type { ExternalProviderModule } from "./provider";
import { providerModules } from "./providers";
import { currentSettings, servedCompanyUuid, type CommonSettings } from "./settings";

// Not on globalThis: a module from another bundle throws that bundle's `ConfigReloadError`, which `instanceof` in config/service.ts would miss.
const modules = new Map<string, ExternalProviderModule>();
for (const extension of providerModules) registerProviderModule(extension);

export function registerProviderModule(extension: ExternalProviderModule): void {
  if (modules.has(extension.id)) throw new Error(`External provider already registered: ${extension.id}`);
  modules.set(extension.id, extension);
}

/** In registration order. */
export function listProviderModules(): ExternalProviderModule[] {
  return [...modules.values()];
}

/** The providers that are switched on, in registration order. */
export function enabledProviders(): ExternalProviderModule[] {
  return listProviderModules().filter(extension => currentSettings(extension).enabled);
}

export function findProviderModule(id: string): ExternalProviderModule | undefined {
  return modules.get(id);
}

export function providerModule(id: string): ExternalProviderModule {
  const found = findProviderModule(id);
  if (!found) throw new Error(`Unknown external provider: ${id}`);
  return found;
}

export const commonSettings = (id: string): CommonSettings => currentSettings(providerModule(id));

export const providerCompanyUuid = (id: string): string | undefined => servedCompanyUuid(providerModule(id));
