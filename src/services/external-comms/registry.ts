import type { ExternalProviderModule } from "./provider";
import { providerModules } from "./providers";
import { currentValues, savedCompanyUuid, type CommonSettings } from "./settings";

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

export function commonSettings(id: string): CommonSettings {
  const extension = providerModule(id);
  return extension.commonSettings(currentValues(extension.declaration));
}

/** The workspace a provider serves: the deployment's binding, else the one its saved settings belong to. */
export function providerCompanyUuid(id: string): string | undefined {
  return commonSettings(id).companyUuid || savedCompanyUuid(id);
}
