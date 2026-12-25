import { identityMapping } from "../../config/identity";
import { defineProblems, type FieldProblems } from "../../config/problems";
import type { ConfigField, ProviderConfigDeclaration } from "../../config/schema";
import { DAY_MS, DEFAULT_SUBSCRIPTION_WINDOW_MS, DEFAULT_WATCHDOG, type CommonSettings, type ConfigValues } from "../../settings";

const UUID = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const ENTITY = new RegExp(`^(?:task|idea):${UUID}$`, "i");
const HISTORY_START_ENV = "EXTERNAL_COMMS_SLACK_DM_HISTORY_AFTER";

export const slackProblem = defineProblems("slack.", {
  required: "Required while Slack is enabled",
  retryOrder: "Must be at least the minimum retry delay",
  memberFormat: "Use a Slack member ID such as U0123ABCD",
  entityFormat: "Use task:<uuid> or idea:<uuid>",
  entityMissing: "No such task or idea in this workspace",
  botTokenFormat: "Bot tokens start with xoxb-",
  appTokenFormat: "App-level tokens start with xapp-",
  botTokenRejected: "Slack rejected the bot token",
  appTokenRejected: "Slack rejected the app token",
  unreachable: "Could not reach Slack to verify the tokens",
  userMappedTwice: "Each user can map to only one Slack ID",
  userInactive: "User {user} is not an active user in this workspace",
});

/** Slack member ID -> Chorus user UUID. */
export const slackIdentity = identityMapping("slack", {
  pattern: /^[UW][A-Z0-9]{2,32}$/,
  problems: {
    format: slackProblem("memberFormat"),
    mappedTwice: slackProblem("userMappedTwice"),
    inactive: user => slackProblem("userInactive", { user }),
  },
});

const field = (section: string, key: string, type: ConfigField["type"], extra: Partial<ConfigField> = {}): ConfigField => ({
  key, type, section: `integrations.slack.sections.${section}`, labelKey: `integrations.slack.${key}.label`, helpKey: `integrations.slack.${key}.help`, ...extra,
});

export const SLACK_FIELDS: ConfigField[] = [
  field("general", "enabled", "bool", { default: false, envVar: "EXTERNAL_COMMS_SLACK_ENABLED" }),
  field("general", "adminUserId", "string", { envVar: "EXTERNAL_COMMS_SLACK_ADMIN_USER_ID", pattern: /^[UW][A-Z0-9]+$/, patternProblem: slackProblem("memberFormat") }),
  field("general", "defaultDmEntity", "string", { envVar: "EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", pattern: ENTITY, patternProblem: slackProblem("entityFormat") }),
  field("general", "opsEntity", "string", { envVar: "EXTERNAL_COMMS_SLACK_OPS_ENTITY", pattern: ENTITY, patternProblem: slackProblem("entityFormat") }),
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
  field("identity", "identityMap", "map", slackIdentity.field),
  // Printable ASCII only: the Slack client logs the whole token when it is not a valid header value.
  field("tokens", "botToken", "secret", { envVar: "SLACK_BOT_TOKEN", pattern: /^xoxb-[\x21-\x7e]+$/, patternProblem: slackProblem("botTokenFormat") }),
  field("tokens", "appToken", "secret", { envVar: "SLACK_APP_TOKEN", pattern: /^xapp-[\x21-\x7e]+$/, patternProblem: slackProblem("appTokenFormat") }),
];

function validateSlack(values: ConfigValues): FieldProblems {
  const problems: FieldProblems = {};
  if (typeof values.watchdogRetryMin === "number" && typeof values.watchdogRetryMax === "number" &&
      values.watchdogRetryMin > values.watchdogRetryMax) {
    problems.watchdogRetryMax = slackProblem("retryOrder");
  }
  if (values.enabled === true) {
    for (const key of ["adminUserId", "appToken", "botToken"]) {
      // An undecryptable stored secret (a symbol) is not a usable token.
      if (typeof values[key] !== "string" || values[key] === "") problems[key] = slackProblem("required");
    }
  }
  return problems;
}

export const SLACK_DECLARATION: ProviderConfigDeclaration = {
  id: "slack",
  fields: SLACK_FIELDS,
  tables: { identityMap: slackIdentity.table },
  validate: validateSlack,
};

const optionalString = (value: unknown) => typeof value === "string" && value !== "" ? value : undefined;

export function slackTokens(values: ConfigValues) {
  return { appToken: optionalString(values.appToken), botToken: optionalString(values.botToken) };
}

export function slackCommonSettings(values: ConfigValues): CommonSettings {
  const number = (key: string, fallback: number) => typeof values[key] === "number" ? values[key] as number : fallback;
  return {
    enabled: values.enabled === true,
    companyUuid: process.env.EXTERNAL_COMMS_SLACK_COMPANY_UUID || undefined,
    adminUser: optionalString(values.adminUserId),
    defaultDmEntity: optionalString(values.defaultDmEntity),
    opsEntity: optionalString(values.opsEntity),
    subscriptionWindowMs: number("subscriptionWindow", DEFAULT_SUBSCRIPTION_WINDOW_MS),
    historyStart: process.env[HISTORY_START_ENV] || undefined,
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

export function slackStartProblem(values: ConfigValues): string | undefined {
  const { appToken, botToken } = slackTokens(values);
  if (!appToken || !botToken) return "app and bot tokens are required";
  const { historyStart } = slackCommonSettings(values);
  if (historyStart && !/^\d{1,13}(?:\.\d{1,6})?$/.test(historyStart)) return `${HISTORY_START_ENV} must be a Slack timestamp`;
}
