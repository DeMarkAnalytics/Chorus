import type { ConfigField, FieldErrors, ProviderConfigDeclaration } from "./schema";
import { effectiveValues, resolveFields } from "./schema";

export const DAY_MS = 24 * 60 * 60 * 1_000;
const UUID = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const ENTITY = new RegExp(`^(?:task|idea):${UUID}$`, "i");
export const DEFAULT_SUBSCRIPTION_WINDOW_MS = 14 * DAY_MS;
const entityHint = "Use task:<uuid> or idea:<uuid>";

export interface WatchdogThresholds {
  errorWindowMs: number;
  shortSessionMs: number;
  retryMinMs: number;
  retryMaxMs: number;
  errorStormCount: number;
  shortSessionLimit: number;
}

export interface SlackSettings {
  // The workspace the saved settings are bound to (the row's company); env and the default DM entity still take precedence.
  companyUuid?: string;
  enabled: boolean;
  appToken?: string;
  botToken?: string;
  adminUserId?: string;
  defaultDmEntity?: string;
  opsEntity?: string;
  subscriptionWindowMs: number;
  watchdog: WatchdogThresholds;
}

export const DEFAULT_WATCHDOG: WatchdogThresholds = {
  errorWindowMs: 300_000,
  shortSessionMs: 30_000,
  retryMinMs: 5_000,
  retryMaxMs: 60_000,
  errorStormCount: 20,
  shortSessionLimit: 3,
};

const field = (section: string, key: string, type: ConfigField["type"], extra: Partial<ConfigField> = {}): ConfigField => ({
  key, type, section: `integrations.slack.sections.${section}`, labelKey: `integrations.slack.${key}.label`, helpKey: `integrations.slack.${key}.help`, ...extra,
});

export const SLACK_FIELDS: ConfigField[] = [
  field("general", "enabled", "bool", { default: false, envVar: "EXTERNAL_COMMS_SLACK_ENABLED" }),
  field("general", "adminUserId", "string", { envVar: "EXTERNAL_COMMS_SLACK_ADMIN_USER_ID", pattern: /^[UW][A-Z0-9]+$/, patternHint: "Use a Slack member ID such as U0123ABCD" }),
  field("general", "defaultDmEntity", "string", { envVar: "EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", pattern: ENTITY, patternHint: entityHint }),
  field("general", "opsEntity", "string", { envVar: "EXTERNAL_COMMS_SLACK_OPS_ENTITY", pattern: ENTITY, patternHint: entityHint }),
  // Env is in days (EXTERNAL_COMMS_SUBSCRIPTION_QUIET_DAYS); the value is milliseconds.
  field("watchdog", "subscriptionWindow", "duration", {
    default: DEFAULT_SUBSCRIPTION_WINDOW_MS, min: 60 * 60 * 1_000, max: 365 * DAY_MS,
    envVar: "EXTERNAL_COMMS_SUBSCRIPTION_QUIET_DAYS", fromEnv: raw => Number(raw) * DAY_MS,
  }),
  field("watchdog", "watchdogErrorWindow", "duration", { default: DEFAULT_WATCHDOG.errorWindowMs, min: 10_000, max: 3_600_000 }),
  field("watchdog", "watchdogErrorStorm", "number", { default: DEFAULT_WATCHDOG.errorStormCount, min: 1, max: 1_000, integer: true }),
  field("watchdog", "watchdogShortSession", "duration", { default: DEFAULT_WATCHDOG.shortSessionMs, min: 1_000, max: 600_000 }),
  field("watchdog", "watchdogShortSessionLimit", "number", { default: DEFAULT_WATCHDOG.shortSessionLimit, min: 1, max: 100, integer: true }),
  field("watchdog", "watchdogRetryMin", "duration", { default: DEFAULT_WATCHDOG.retryMinMs, min: 1_000, max: 600_000 }),
  field("watchdog", "watchdogRetryMax", "duration", { default: DEFAULT_WATCHDOG.retryMaxMs, min: 1_000, max: 3_600_000 }),
  // Slack member ID -> Chorus user UUID. Backed by ExternalUserIdentity.
  field("identity", "identityMap", "map", {
    table: true, default: {}, mapValue: "user",
    keyPattern: /^[UW][A-Z0-9]{2,32}$/, patternHint: "Use a Slack member ID such as U0123ABCD", valuePattern: new RegExp(`^${UUID}$`, "i"),
  }),
  // Printable ASCII only: the Slack client logs the whole token when it is not a valid header value.
  field("tokens", "botToken", "secret", { envVar: "SLACK_BOT_TOKEN", pattern: /^xoxb-[\x21-\x7e]+$/, patternHint: "Bot tokens start with xoxb-" }),
  field("tokens", "appToken", "secret", { envVar: "SLACK_APP_TOKEN", pattern: /^xapp-[\x21-\x7e]+$/, patternHint: "App-level tokens start with xapp-" }),
];

function validateSlack(values: Record<string, unknown>): FieldErrors {
  const errors: FieldErrors = {};
  if (typeof values.watchdogRetryMin === "number" && typeof values.watchdogRetryMax === "number" &&
      values.watchdogRetryMin > values.watchdogRetryMax) {
    errors.watchdogRetryMax = "Must be at least the minimum retry delay";
  }
  if (values.enabled === true) {
    for (const key of ["adminUserId", "appToken", "botToken"]) {
      // An undecryptable stored secret (a symbol) is not a usable token.
      if (typeof values[key] !== "string" || values[key] === "") errors[key] = "Required while Slack is enabled";
    }
  }
  return errors;
}

export const SLACK_DECLARATION: ProviderConfigDeclaration = {
  id: "slack",
  fields: SLACK_FIELDS,
  validate: validateSlack,
};

const optionalString = (value: unknown) => typeof value === "string" && value !== "" ? value : undefined;

export function slackSettingsFromValues(values: Record<string, unknown>): SlackSettings {
  const number = (key: string, fallback: number) => typeof values[key] === "number" ? values[key] as number : fallback;
  return {
    enabled: values.enabled === true,
    appToken: optionalString(values.appToken),
    botToken: optionalString(values.botToken),
    adminUserId: optionalString(values.adminUserId),
    defaultDmEntity: optionalString(values.defaultDmEntity),
    opsEntity: optionalString(values.opsEntity),
    subscriptionWindowMs: number("subscriptionWindow", DEFAULT_SUBSCRIPTION_WINDOW_MS),
    watchdog: {
      errorWindowMs: number("watchdogErrorWindow", DEFAULT_WATCHDOG.errorWindowMs),
      shortSessionMs: number("watchdogShortSession", DEFAULT_WATCHDOG.shortSessionMs),
      retryMinMs: number("watchdogRetryMin", DEFAULT_WATCHDOG.retryMinMs),
      retryMaxMs: number("watchdogRetryMax", DEFAULT_WATCHDOG.retryMaxMs),
      errorStormCount: number("watchdogErrorStorm", DEFAULT_WATCHDOG.errorStormCount),
      shortSessionLimit: number("watchdogShortSessionLimit", DEFAULT_WATCHDOG.shortSessionLimit),
    },
  };
}

export function slackSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): SlackSettings {
  return slackSettingsFromValues(effectiveValues(resolveFields(SLACK_DECLARATION, { values: {}, secrets: {} }, env)));
}
