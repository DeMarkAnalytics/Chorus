import logger from "@/lib/logger";
import { startExternalComms } from "../index";
import { applySlackSettings } from "../slack-settings";
import { loadSlackSettings, slackConfigUpdatedAt } from "./service";
import "./slack-runtime";

const log = logger.child({ module: "external-comms.config-sync" });
const SYNC_MS = 10_000;
const globalState = globalThis as typeof globalThis & { chorusExternalConfigSync?: { timer: NodeJS.Timeout; appliedAt: number } };

async function sync(): Promise<void> {
  const state = globalState.chorusExternalConfigSync!;
  try {
    // A cheap read first: decrypting and validating is only needed once the row has changed.
    if (await slackConfigUpdatedAt() === state.appliedAt) return;
    const loaded = await loadSlackSettings();
    if (!loaded) return;
    state.appliedAt = loaded.updatedAt;
    applySlackSettings(loaded.settings);
    startExternalComms();
  } catch {
    log.warn("Could not read Slack configuration and will retry");
  }
}

// Applies stored settings at boot, then picks up changes saved through another instance.
export async function startExternalCommsConfigSync(): Promise<void> {
  if (globalState.chorusExternalConfigSync) return;
  const timer = setInterval(() => void sync(), SYNC_MS);
  timer.unref();
  globalState.chorusExternalConfigSync = { timer, appliedAt: -1 };
  await sync();
  // With nothing stored the env-only settings apply, exactly as before.
  startExternalComms();
}
