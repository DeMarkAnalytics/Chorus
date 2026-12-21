import { startExternalComms } from "../index";
import { SlackTokenRejected, verifySlackTokens } from "../slack";
import { applySlackSettings } from "../slack-settings";
import { ConfigReloadError, registerConfigRuntime, type ProviderConfigRuntime } from "./runtime";
import { slackSettingsFromValues } from "./slack-config";

export const slackRuntime: ProviderConfigRuntime = {
  async prepare(next, previous) {
    const settings = slackSettingsFromValues(next);
    const before = slackSettingsFromValues(previous);
    const credentialsChanged = settings.appToken !== before.appToken || settings.botToken !== before.botToken || !before.enabled;
    // Only check tokens that would actually be used, and only when they differ from the ones already running.
    if (settings.enabled && credentialsChanged && settings.appToken && settings.botToken) {
      try {
        await verifySlackTokens({ appToken: settings.appToken, botToken: settings.botToken });
      } catch (error) {
        if (error instanceof SlackTokenRejected) {
          throw new ConfigReloadError(error.message, { [error.field]: error.message });
        }
        throw new ConfigReloadError("Could not reach Slack to verify the tokens");
      }
    }
    return {
      commit() {
        applySlackSettings(settings);
        startExternalComms();
      },
      discard() {},
    };
  },
};

registerConfigRuntime("slack", slackRuntime);
