import { describe, expect, it } from "vitest";
import { agentEmoji, slackPlatform } from "../platform";

describe("agentEmoji", () => {
  it("is stable, and handles an empty name", () => {
    expect(agentEmoji("Bender")).toMatch(/^:[a-z_]+:$/);
    expect(agentEmoji("Bender")).toBe(agentEmoji("Bender"));
    expect(agentEmoji("")).toMatch(/^:[a-z_]+:$/);
  });

  it("gives different agents different emoji", () => {
    expect(new Set(Array.from({ length: 50 }, (_, index) => agentEmoji(`Agent ${index}`))).size).toBeGreaterThan(8);
  });
});

describe("Slack message IDs", () => {
  const { messageTime, positionAt } = slackPlatform;

  it("give the time of a message to the millisecond", () => {
    expect(messageTime("1700000001.123456").toISOString()).toBe("2023-11-14T22:13:21.123Z");
    expect(messageTime("1700000001").toISOString()).toBe("2023-11-14T22:13:21.000Z");
    expect(messageTime("not a timestamp").getTime()).toBeNaN();
  });

  it("start after the position of their own time, and before a later one", () => {
    const id = "1700000001.123456";
    expect(positionAt(messageTime(id))).toBe("1700000001");
    expect(positionAt(messageTime(id)) < id).toBe(true);
    expect(positionAt(new Date(+messageTime(id) + 1_000)) > id).toBe(true);
  });
});

it("knows a direct message by its channel ID", async () => {
  expect(await slackPlatform.isDirectMessage("D012")).toBe(true);
  expect(await slackPlatform.isDirectMessage("C012")).toBe(false);
});
