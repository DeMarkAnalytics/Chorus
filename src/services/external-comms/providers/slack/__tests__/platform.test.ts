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

it.each([
  ["conversation", ["C0123ABCD", "G012", "D012"], ["U012", "c012", "general", ""]],
  ["message", ["1765850000.000001"], ["1765850000", "1765850000.1", "now"]],
  ["user", ["U0123ABCD", "W012"], ["C012", "bill"]],
] as const)("knows the format of a %s ID", (kind, valid, invalid) => {
  for (const id of valid) expect(slackPlatform.idProblem(kind, id), id).toBeUndefined();
  for (const id of invalid) expect(slackPlatform.idProblem(kind, id), id).toMatch(/^a Slack .* such as /);
});

describe("a mention of a Slack user", () => {
  const { body } = slackPlatform.text;

  it("pings only when mentions are allowed", () => {
    const text = "**@[Bill & W](external:U012)** hi";
    expect(body(text, { mentions: true })).toBe("*<@U012>* hi");
    expect(body(text)).toBe("*@[Bill &amp; W](external:U012)* hi");
  });

  it("stays text in code", () => {
    expect(body("`@[Bill](external:U012)`", { mentions: true })).toBe("`@[Bill](external:U012)`");
  });

  it.each(["!channel", "", "u012", "U012|x> <!here"])("refuses the ID %j", id => {
    expect(() => body(`@[Bill](external:${id})`, { mentions: true })).toThrow("Invalid mention: use a Slack member ID such as U0123ABCD");
  });
});
