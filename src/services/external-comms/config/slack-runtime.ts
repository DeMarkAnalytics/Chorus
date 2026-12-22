import { startExternalComms } from "../index";
import { SlackTokenRejected, verifySlackTokens } from "../slack";
import { applySlackSettings, slackSettings } from "../slack-settings";
import { ConfigReloadError, registerConfigRuntime, type ProviderConfigRuntime } from "./runtime";
import { slackSettingsFromValues } from "./slack-config";

const slackRuntime: ProviderConfigRuntime = {
  async prepare(next, previous, companyUuid) {
    const settings = { ...slackSettingsFromValues(next), companyUuid };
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
        const old = slackSettings();
        applySlackSettings(settings);
        try {
          startExternalComms();
        } catch (error) {
          // Do not leave settings active that the runner could not start with.
          applySlackSettings(old);
          throw error;
        }
      },
      discard() {},
    };
  },
};

registerConfigRuntime("slack", slackRuntime);
