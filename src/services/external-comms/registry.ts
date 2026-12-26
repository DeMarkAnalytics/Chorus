import logger from "@/lib/logger";
import type { ExternalProviderModule } from "./provider";
import { providerModules } from "./providers";
import { currentSettings, servedCompanyUuid, type CommonSettings } from "./settings";

const log = logger.child({ module: "external-comms.registry" });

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

/** The providers that are switched on, and those whose settings code throws, each in registration order. */
export function providersByState() {
  const enabled: ExternalProviderModule[] = [];
  const broken: ExternalProviderModule[] = [];
  for (const extension of listProviderModules()) {
    try {
      if (currentSettings(extension).enabled) enabled.push(extension);
    } catch (error) {
      broken.push(extension);
      // Only the error's name: its message could quote a secret setting.
      log.error({ provider: extension.id, error: error instanceof Error ? error.name : "unknown" }, "Could not read the provider's settings, so it is skipped");
    }
  }
  return { enabled, broken };
}

/** The providers that are switched on, in registration order. One whose settings code throws is logged and left out. */
export const enabledProviders = (): ExternalProviderModule[] => providersByState().enabled;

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
