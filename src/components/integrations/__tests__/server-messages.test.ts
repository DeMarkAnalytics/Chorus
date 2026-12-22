import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import zh from "../../../../messages/zh.json";
import { problemText } from "../server-messages";

const t = createTranslator({ locale: "zh", messages: zh, namespace: "integrations", onError: error => { throw error; } }) as unknown as Parameters<typeof problemText>[2];

describe("problemText", () => {
  it("translates by code, whatever the message says", () => {
    expect(problemText({ code: "slack.required" }, "Reworded on the server", t)).toBe("启用 Slack 时必填");
    expect(problemText({ code: "tooLong", params: { max: 512 } }, "Reworded on the server", t)).toBe("最多 512 个字符");
  });
  it("shows the API's message for an unknown or missing code", () => {
    expect(problemText({ code: "slack.brandNew" }, "Something new", t)).toBe("Something new");
    expect(problemText(undefined, "Must be a string", t)).toBe("Must be a string");
  });
});
