import { slackSettingsFromEnv, type SlackSettings } from "./config/slack-config";

// Effective settings the running Slack code reads. Before any DB-backed config is applied they come straight from env.
const globalState = globalThis as typeof globalThis & { chorusSlackSettings?: SlackSettings };

export function slackSettings(): SlackSettings {
  return globalState.chorusSlackSettings ?? slackSettingsFromEnv();
}

export function applySlackSettings(settings: SlackSettings): void {
  globalState.chorusSlackSettings = settings;
}

export function resetSlackSettings(): void {
  delete globalState.chorusSlackSettings;
}
