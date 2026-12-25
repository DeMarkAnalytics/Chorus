import type { ExternalProviderModule } from "./provider";
import { providerModules } from "./providers";
import { currentSettings, servedCompanyUuid, type CommonSettings } from "./settings";

// globalThis so the instrumentation bundle and route bundles share one registry.
const globalState = globalThis as typeof globalThis & { chorusExternalModules?: Map<string, ExternalProviderModule> };
const modules = globalState.chorusExternalModules ??= new Map();
for (const extension of providerModules) registerProviderModule(extension);

export function registerProviderModule(extension: ExternalProviderModule): void {
  modules.set(extension.id, extension);
}

/** In registration order. */
export function listProviderModules(): ExternalProviderModule[] {
  return [...modules.values()];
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
