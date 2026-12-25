import logger from "@/lib/logger";
import { startExternalComms } from "../index";
import type { ExternalProviderModule } from "../provider";
import { listProviderModules } from "../registry";
import { applySettings, envValues, settingsGeneration } from "../settings";
import { configUpdatedAt, loadProviderSettings } from "./service";

const log = logger.child({ module: "external-comms.config-sync" });
const SYNC_MS = 10_000;
interface ProviderSync {
  appliedAt: number;
  running?: Promise<void>;
}
const globalState = globalThis as typeof globalThis & {
  chorusExternalConfigSync?: { timer: NodeJS.Timeout; providers: Map<string, ProviderSync>; booting?: Promise<void> };
};

async function syncOnce(extension: ExternalProviderModule, state: ProviderSync): Promise<void> {
  const { id } = extension;
  const generation = settingsGeneration(id);
  const previous = state.appliedAt;
  try {
    // A cheap read first: decrypting and validating is only needed once the row has changed.
    const updatedAt = await configUpdatedAt(id);
    if (updatedAt === previous) return;
    // An invalid row is recorded too, so it is logged once rather than every tick.
    state.appliedAt = updatedAt;
    const loaded = await loadProviderSettings(extension);
    // A save through this instance landed while we were reading; its settings are newer.
    if (settingsGeneration(id) !== generation) {
      // Newer local settings won; re-read next tick in case the row has moved on again.
      state.appliedAt = previous;
      return;
    }
    // An unusable stored row falls back to env and defaults rather than leaving earlier settings running.
    applySettings(id, loaded?.values ?? envValues(extension.declaration), loaded?.companyUuid);
    startExternalComms(extension);
  } catch {
    state.appliedAt = previous;
    log.warn({ provider: id }, "Could not read provider configuration and will retry");
  }
}

// Each provider has its own state, so a slow or failing read of one cannot hold up another.
function sync(extension: ExternalProviderModule): Promise<void> {
  const { providers } = globalState.chorusExternalConfigSync!;
  let state = providers.get(extension.id);
  if (!state) providers.set(extension.id, state = { appliedAt: -1 });
  const current = state;
  return current.running ??= syncOnce(extension, current).finally(() => { current.running = undefined; });
}

async function boot(extension: ExternalProviderModule): Promise<void> {
  await sync(extension);
  try {
    // With nothing stored the env-only settings apply.
    startExternalComms(extension);
  } catch {
    log.error({ provider: extension.id }, "Could not start external communications");
  }
}

// Applies stored settings, then picks up changes saved through another instance. Callers need not await it:
// the first pass runs in the background so a slow database cannot stall boot.
export function startExternalCommsConfigSync(): Promise<void> {
  const started = globalState.chorusExternalConfigSync;
  if (started) return started.booting ?? Promise.resolve();
  const timer = setInterval(() => { for (const extension of listProviderModules()) void sync(extension); }, SYNC_MS);
  timer.unref();
  const state: NonNullable<typeof globalState.chorusExternalConfigSync> = globalState.chorusExternalConfigSync = { timer, providers: new Map() };
  return state.booting = Promise.all(listProviderModules().map(boot)).then(() => { state.booting = undefined; });
}
