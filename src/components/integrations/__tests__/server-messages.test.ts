import { describe, expect, it } from "vitest";
import en from "../../../../messages/en.json";
import { SLACK_DECLARATION, SLACK_FIELDS } from "@/services/external-comms/config/slack-config";
import { validateField } from "@/services/external-comms/config/schema";
import { translateServerMessage } from "../server-messages";

const translate = (message: string) => translateServerMessage(message, (key, values) => `[${key}${values ? `:${Object.values(values)}` : ""}]`);

describe("translateServerMessage", () => {
  it("knows every hint and cross-field message the Slack schema can return", () => {
    const messages = [
      ...SLACK_FIELDS.flatMap(field => field.patternHint ?? []),
      ...Object.values(SLACK_DECLARATION.validate!({ enabled: true, watchdogRetryMin: 2, watchdogRetryMax: 1 })),
      validateField(SLACK_FIELDS.find(field => field.key === "opsEntity")!, "x".repeat(600))!,
      validateField(SLACK_FIELDS.find(field => field.key === "identityMap")!, { bad: "x" })!,
      validateField(SLACK_FIELDS.find(field => field.key === "identityMap")!, { U0ABC123: "x" })!,
      validateField(SLACK_FIELDS.find(field => field.key === "identityMap")!, { ["U".repeat(600)]: "x" })!,
      validateField(SLACK_FIELDS.find(field => field.key === "identityMap")!, Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`U0${i}`, "x"])))!,
    ];
    expect(messages.length).toBeGreaterThan(8);
    for (const message of messages) {
      const key = /^\[serverErrors\.(\w+)/.exec(translate(message))?.[1];
      expect(key, message).toBeDefined();
      expect(en.integrations.serverErrors).toHaveProperty(key!);
    }
  });
  it("passes arguments on and leaves unknown messages alone", () => {
    expect(translate("User abc is not an active user in this workspace")).toBe("[serverErrors.userInactive:abc]");
    expect(translate("Something new")).toBe("Something new");
  });
});
