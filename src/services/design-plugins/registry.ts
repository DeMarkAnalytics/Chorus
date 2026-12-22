import logger from "@/lib/logger";
import type { DesignProvider } from "./provider";
import { createOpenPencilProvider } from "./providers/openpencil";
import { createFakeProvider } from "./providers/fake";

const log = logger.child({ module: "design-plugins" });

type RegistryState = {
  providers: Map<string, DesignProvider>;
  factories: Map<string, () => DesignProvider>;
  initialized: boolean;
};

// globalThis so the instrumentation bundle and route bundles share one registry.
const globalState = globalThis as typeof globalThis & { chorusDesignPlugins?: RegistryState };
const state: RegistryState = globalState.chorusDesignPlugins ??= {
  providers: new Map(),
  factories: new Map(),
  initialized: false,
};

export function enabledEnvName(providerId: string): string {
  return `DESIGN_PLUGIN_${providerId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_ENABLED`;
}

export function registerDesignProvider(provider: DesignProvider): void {
  state.providers.set(provider.id, provider);
}

// A real provider ships a factory here; it is instantiated only when its env flag is "true".
export function registerDesignProviderFactory(id: string, factory: () => DesignProvider): void {
  state.factories.set(id, factory);
  if (state.initialized) activateFactory(id, factory);
}

// A broken provider is logged and skipped; it must not fail startup or a page render.
function activateFactory(id: string, factory: () => DesignProvider) {
  if (process.env[enabledEnvName(id)] !== "true") return;
  try {
    const provider = factory();
    if (provider.id !== id) throw new Error(`factory for "${id}" returned provider "${provider.id}"`);
    registerDesignProvider(provider);
  } catch (err) {
    log.error({ err, providerId: id }, "Design provider failed to start");
  }
}

function fakeEnabled() {
  return process.env.NODE_ENV !== "production" || process.env.DESIGN_PLUGIN_FAKE === "1";
}

export function initDesignProviders(): void {
  if (state.initialized) return;
  if (!state.factories.has("openpencil")) registerDesignProviderFactory("openpencil", createOpenPencilProvider);
  state.initialized = true;
  if (fakeEnabled()) registerDesignProvider(createFakeProvider());
  for (const [id, factory] of state.factories) activateFactory(id, factory);
  log.info({ providers: [...state.providers.keys()] }, "Design providers registered");
}

export function getDesignProvider(id: string): DesignProvider | undefined {
  initDesignProviders();
  return state.providers.get(id);
}

export function listDesignProviders(): DesignProvider[] {
  initDesignProviders();
  return [...state.providers.values()];
}

export function resetDesignProvidersForTests(): void {
  state.providers.clear();
  state.factories.clear();
  state.initialized = false;
}
