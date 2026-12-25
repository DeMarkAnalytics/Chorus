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

  it.each([
    ["one backtick", "`@[Bill](external:U012)`"],
    ["two backticks around one", "``a ` @[Bill](external:U012)``"],
    ["a fence", "```\n@[Bill](external:U012)\n```"],
    ["a longer fence around a fence", "````\n```\n@[Bill](external:U012)\n```\n@[Bill](external:U012)\n````"],
    ["a tilde fence", "~~~md\n@[Bill](external:U012)\n~~~"],
    ["a fence with its own marks inside a line", "```js\nconst s = \"```\";\n@[Bill](external:U012)\n```"],
    ["a fence in a list", "- ~~~\n  @[Bill](external:U012)\n  ~~~"],
    ["a fence in a quote", "> ```\n> @[Bill](external:U012)\n> ```"],
    ["a fence that is never closed", "```\n@[Bill](external:<externalUserId>)\n\nmore"],
  ])("stays text in %s, and pings before it", (_, code) => {
    const shown = code.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    expect(body(`@[Bill](external:U012)\n${code}`, { mentions: true })).toBe(`<@U012>\n${shown}`);
  });

  it("pings after code, and beside a backtick that opens nothing", () => {
    expect(body("```\na\n```\n`b` @[Bill](external:U012)", { mentions: true })).toBe("```\na\n```\n`b` <@U012>");
    expect(body("```a``` @[Bill](external:U012)", { mentions: true })).toBe("```a``` <@U012>");
    expect(body("it` @[Bill](external:U012)", { mentions: true })).toBe("it` <@U012>");
  });

  it.each([
    ["a stray fence mark before a block", "The ``` was missing.\n\n```diff\n+x\n```\n\n"],
    ["a block that contains fence marks", "```sh\ngrep -n '```' README.md\n```\n\n"],
    ["a block in a list", "- ~~~\n  x\n  ~~~\n"],
    ["a block closed at the end of a line", "```a\nb```\n"],
    ["a block that opens after text", "Output: ```\nx\n\ny\n```\n"],
    ["a block that opens after code", "`a` and ```\nx\n```\n"],
    ["text beside the closing fence", "```\nx\n``` done, "],
    ["a line that only ends in a fence mark", "Type ```\n"],
    ["a block with Windows line ends", "```\r\nx\r\n```\r\n"],
  ])("pings after %s", (_, before) => {
    expect(body(`${before}**Ready** @[Bill](external:U012)`, { mentions: true })).toBe(`${before}*Ready* <@U012>`);
  });

  it("shows the name of an agent that is pinned to a long folder", () => {
    const pin = `11111111-1111-4111-8111-111111111111?cwd=${encodeURIComponent("/home/dev/work".repeat(50))}&host=devbox`;
    expect(body(`@[Bob](agent:${pin}) hi`)).toBe("@Bob hi");
  });

  it("works for a name with brackets", () => {
    expect(body("@[Bill [Ops]](external:U012)", { mentions: true })).toBe("<@U012>");
    expect(body("@[Bill [Ops]](user:22222222-2222-4222-8222-222222222222)")).toBe("@Bill [Ops]");
  });

  it.each(["!channel", "", "u012", "U012|x> <!here"])("refuses the ID %j", id => {
    expect(() => body(`@[Bill](external:${id})`, { mentions: true })).toThrow("Invalid mention: use a Slack member ID such as U0123ABCD");
  });
});

describe("Markdown for Slack", () => {
  const { body } = slackPlatform.text;

  it.each([
    ["[Foo](https://a.test/Foo_(bar)) (see)", "<https://a.test/Foo_(bar)|Foo> (see)"],
    ["([Foo](https://a.test/x))", "(<https://a.test/x|Foo>)"],
    ["[see [1]](https://a.test/x)", "<https://a.test/x|see [1]>"],
    ["**`a`** and **b `c**` d**", "*`a`* and *b `c**` d*"],
    ["## The `a` step", "*The `a` step*"],
    ["[`a`](https://a.test/x)", "<https://a.test/x|`a`>"],
    ["@[`a`](agent:x) `b` \uE0000\uE000", "@`a` `b` 0"],
    ["**a*b** and **c**", "*a*b* and *c*"],
    ["[](https://a.test/x)", "[](https://a.test/x)"],
  ])("converts %s", (markdown, markup) => {
    expect(body(markdown)).toBe(markup);
  });

  const expectQuick = (text: string) => {
    const started = performance.now();
    body(text);
    expect(performance.now() - started).toBeLessThan(2_000);
  };

  // A comment has no length limit, so no pattern may take quadratic time.
  it.each(["@[", "[", "@[a](user:", "@[a](external:", "[a](https://a.test/(", "**a ", "`` ` ", "~~~~ ", "[[a]"])("converts a long run of %j quickly", unit => {
    expectQuick(unit.repeat(200_000 / unit.length));
  });

  it("converts runs of backticks that never match quickly", () => {
    expectQuick(Array.from({ length: 2_000 }, (_, index) => "`".repeat(index + 1) + "a").join(""));
    expectQuick(Array.from({ length: 2_000 }, (_, index) => "a" + "`".repeat(2_003 - index) + "\n").join(""));
  });
});
