import { slackSettingsFromEnv, type SlackSettings } from "./config/slack-config";

// Effective settings the running Slack code reads. Before any DB-backed config is applied they come straight from env.
const globalState = globalThis as typeof globalThis & { chorusSlackSettings?: SlackSettings; chorusSlackSettingsGeneration?: number };

export function slackSettings(): SlackSettings {
  return globalState.chorusSlackSettings ?? slackSettingsFromEnv();
}

// Bumped on every apply, so a poll that read the database before a local save can tell its result is stale.
export const slackSettingsGeneration = () => globalState.chorusSlackSettingsGeneration ?? 0;

// Workspace Slack serves: the env binding, else the one the saved settings are bound to.
export const slackCompanyUuid = () => process.env.EXTERNAL_COMMS_SLACK_COMPANY_UUID || slackSettings().companyUuid || undefined;

export function applySlackSettings(settings: SlackSettings): void {
  globalState.chorusSlackSettings = settings;
  globalState.chorusSlackSettingsGeneration = slackSettingsGeneration() + 1;
}

export function resetSlackSettings(): void {
  delete globalState.chorusSlackSettings;
}
