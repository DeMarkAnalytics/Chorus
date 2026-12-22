// The config API reports problems in English. These map its messages to i18n keys under `integrations.serverErrors`;
// a message with no entry is shown as the API sent it.
const MESSAGES: [RegExp, string, string?][] = [
  [/^Required while Slack is enabled$/, "required"],
  [/^Must be at least the minimum retry delay$/, "retryOrder"],
  [/^Use a Slack member ID such as U0123ABCD$/, "slackMember"],
  [/^Use task:<uuid> or idea:<uuid>$/, "entityFormat"],
  [/^No such task or idea in this workspace$/, "entityMissing"],
  [/^App-level tokens start with xapp-$/, "appTokenFormat"],
  [/^Bot tokens start with xoxb-$/, "botTokenFormat"],
  [/^Slack rejected the app token$/, "appTokenRejected"],
  [/^Slack rejected the bot token$/, "botTokenRejected"],
  [/^Could not reach Slack to verify the tokens$/, "slackUnreachable"],
  [/^Each user can map to only one Slack ID$/, "userMappedTwice"],
  [/^User (\S+) is not an active user in this workspace$/, "userInactive", "value"],
  [/^Invalid key: (.+)$/, "invalidKey", "value"],
  [/^Invalid value for (.+)$/, "invalidValue", "value"],
  [/^Must be at most (\d+) characters$/, "tooLong", "value"],
  [/^Must be a whole number$/, "wholeNumber"],
  [/^CHORUS_SECRETS_KEY is not set$/, "secretsKey"],
  [/^Set by the (\S+) environment variable; change it in the deployment environment$/, "envSet", "value"],
  [/^The configuration changed while saving; reload and retry$/, "conflict"],
];

export function translateServerMessage(message: string, t: (key: string, values?: Record<string, string>) => string): string {
  for (const [pattern, key, argument] of MESSAGES) {
    const match = pattern.exec(message);
    if (match) return t(`serverErrors.${key}`, argument ? { [argument]: match[1] } : undefined);
  }
  return message;
}
