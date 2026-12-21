import logger from "@/lib/logger";
import { startExternalComms } from "../index";
import { applySlackSettings, slackSettingsGeneration } from "../slack-settings";
import { slackSettingsFromEnv } from "./slack-config";
import { loadSlackSettings, slackConfigUpdatedAt } from "./service";
import "./slack-runtime";

const log = logger.child({ module: "external-comms.config-sync" });
const SYNC_MS = 10_000;
const globalState = globalThis as typeof globalThis & {
  chorusExternalConfigSync?: { timer: NodeJS.Timeout; appliedAt: number; running?: Promise<void> };
};

async function syncOnce(): Promise<void> {
  const state = globalState.chorusExternalConfigSync!;
  const generation = slackSettingsGeneration();
  const previous = state.appliedAt;
  try {
    // A cheap read first: decrypting and validating is only needed once the row has changed.
    const updatedAt = await slackConfigUpdatedAt();
    if (updatedAt === previous) return;
    // An invalid row is recorded too, so it is logged once rather than every tick.
    state.appliedAt = updatedAt;
    const loaded = await loadSlackSettings();
    // A save through this instance landed while we were reading; its settings are newer.
    if (slackSettingsGeneration() !== generation) {
      // Newer local settings won; re-read next tick in case the row has moved on again.
      state.appliedAt = previous;
      return;
    }
    // An unusable stored row falls back to env and defaults rather than leaving earlier settings running.
    applySlackSettings(loaded?.settings ?? slackSettingsFromEnv());
    startExternalComms();
  } catch {
    state.appliedAt = previous;
    log.warn("Could not read Slack configuration and will retry");
  }
}

function sync(): Promise<void> {
  const state = globalState.chorusExternalConfigSync!;
  return state.running ??= syncOnce().finally(() => { state.running = undefined; });
}

// Applies stored settings, then picks up changes saved through another instance. Callers need not await it:
// the first pass runs in the background so a slow database cannot stall boot.
export function startExternalCommsConfigSync(): Promise<void> {
  if (globalState.chorusExternalConfigSync) return globalState.chorusExternalConfigSync.running ?? Promise.resolve();
  const timer = setInterval(() => void sync(), SYNC_MS);
  timer.unref();
  globalState.chorusExternalConfigSync = { timer, appliedAt: -1 };
  // With nothing stored the env-only settings apply, exactly as before.
  return sync().finally(() => {
    try {
      startExternalComms();
    } catch {
      log.error("Could not start Slack external communications");
    }
  });
}
