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

  describe("a table", () => {
    const table = (...rows: string[]) => ["| Task | Owner | State |", "|---|:-:|--:|", ...rows].join("\n");

    it("becomes a list with one line per row", () => {
      expect(body(`Before\n\n${table("| T1 | Ann | done |", "| T2 | Ben | open |")}\n\nAfter`)).toBe(
        "Before\n\n• *T1* · Owner: Ann · State: done\n• *T2* · Owner: Ben · State: open\n\nAfter",
      );
    });

    it.each([
      ["a link", "| [T1](https://a.test/x_(1)) | [Ben](https://b.test/y) | |", "• *<https://a.test/x_(1)|T1>* · Owner: <https://b.test/y|Ben>"],
      ["bold text", "| **T1** | **Ben** *B* | a **b** |", "• *T1* · Owner: *Ben* *B* · State: a *b*"],
      ["an italic first cell", "| *T1* | *Ben* | |", "• *T1* · Owner: *Ben*"],
      ["a partly italic first cell", "| *T1* now *a* | Ben | |", "• *T1* now *a* · Owner: Ben"],
      ["a partly bold first cell", "| **T1** now | Ben | |", "• *T1* now · Owner: Ben"],
      ["bold and italic text as outside a table", "| ***T1*** | Ben | |", `• ${body("***T1***")} · Owner: Ben`],
      ["a path pattern in the first cell", "| src/**/*.ts | Ben | |", "• src/**/*.ts · Owner: Ben"],
      ["a pattern at the start", "| **/*.test.ts | Ben | |", "• **/*.test.ts · Owner: Ben"],
      ["patterns in several cells", "| src/**/*.ts | lib/**/*.ts | a/**/b |", "• src/**/*.ts · Owner: lib/**/*.ts · State: a/**/b"],
      ["two patterns", "| *.ts,*.js | Ben | |", "• *.ts,*.js · Owner: Ben"],
      ["calls", "| count(*) / sum(*) | Ben | |", "• count(*) / sum(*) · Owner: Ben"],
      ["addresses", "| *:80,*:443 | Ben | |", "• *:80,*:443 · Owner: Ben"],
      ["a power", "| 2**10 | Ben | |", "• 2**10 · Owner: Ben"],
      ["a product", "| 2*3*4 | Ben | |", "• 2*3*4 · Owner: Ben"],
      ["a pattern in inline code", "| `src/**/*.ts` | Ben | |", "• *`src/**/*.ts`* · Owner: Ben"],
      ["inline code", "| `T1` | ``a ` b`` | `**x**` |", "• *`T1`* · Owner: ``a ` b`` · State: `**x**`"],
      ["pipes", "| a\\|b | `c\\|d` | `e|f` |", "• *a|b* · Owner: `c|d` · State: `e|f`"],
      ["a Chorus mention", "| T1 | @[Max](agent:11111111-1111-4111-8111-111111111111) | <!here> & |", "• *T1* · Owner: @Max · State: &lt;!here&gt; &amp;"],
      ["empty cells", "| | Ben | |", "• Owner: Ben"],
      ["fewer cells", "| T1 |", "• *T1*"],
      ["more cells", "| T1 | Ben | open | extra |", "• *T1* · Owner: Ben · State: open · extra"],
      ["no outer pipes", "T1 | Ben | open", "• *T1* · Owner: Ben · State: open"],
    ])("keeps %s in a cell", (_, row, line) => {
      expect(body(table(row))).toBe(line);
    });

    it("keeps asterisks in a column name and its value", () => {
      expect(body("| Package | Matches src/** |\n|---|---|\n| core | lib/**/*.ts |")).toBe("• *core* · Matches src/**: lib/**/*.ts");
      expect(body("| A | **B** |\n|---|---|\n| a | **b** |")).toBe("• *a* · *B*: *b*");
    });

    it("pings a mentioned user", () => {
      expect(body(table("| T1 | @[Ben](external:U012) | |"), { mentions: true })).toBe("• *T1* · Owner: <@U012>");
    });

    it("stays as typed when a column name mentions a user, so that each mention pings", () => {
      const long = "reviews and signs off the release and its notes";
      const rows = "| - | - |\n| - | - |\n| a | b |";
      for (const names of ["@[Ben](external:U012) | Owner", "Task | @[Ben](external:U012)", `Task | @[Ben](external:U012) ${long}`]) {
        const text = `| ${names} |\n|---|---|\n${rows}\n\nAfter`;
        expect(body(text, { mentions: true })).toBe(text.replace("@[Ben](external:U012)", "<@U012>"));
        expect(body(`${text}\n\n${table("| T1 | Ann | |")}`, { mentions: true })).toMatch(/\nAfter\n\n• \*T1\* · Owner: Ann$/);
        expect(() => body(text.replace("U012", "ben"), { mentions: true })).toThrow("Invalid mention");
      }
      expect(body(`| Task | @[Ben](external:U012) ${long} |\n|---|---|\n| a | b |`)).toBe(`• *a* · @Ben ${long}: b`);
      expect(body("| Task | `@[Ben](external:U012)` |\n|---|---|\n| a | b |", { mentions: true })).toBe("• *a* · `@[Ben](external:U012)`: b");
    });

    it("skips an empty row, and works without a column name, with one column and with Windows line ends", () => {
      expect(body(table("| | | |", "| T1 | | |"))).toBe("• *T1*");
      expect(body("| | |\n|-|-|\n| a | b |")).toBe("• *a* · b");
      expect(body("| Name |\n|---|\n| a |")).toBe("• *a*");
      expect(body("| A | B |\r\n|---|---|\r\n| a | b |\r\n\r\nAfter")).toBe("• *a* · B: b\n\r\nAfter");
      expect(body("- item\n  | A | B |\n  |---|---|\n  | a | b |")).toBe("- item\n  • *a* · B: b");
    });

    it("ends at the next block or at a line without a pipe", () => {
      for (const next of ["", "text", "# Head", "> a | b", "- a | b", "1. a | b", "```\n| a | b |\n```"]) {
        expect(body(`${table("| T1 | | |")}\n${next}`)).toBe(`• *T1*\n${body(next)}`);
      }
    });

    it.each([
      ["lines with pipes only", "a | b\nc | d"],
      ["a separator row with another number of cells", "| a | b |\n|---|\n| c | d |"],
      ["no data rows", "| a | b |\n|---|---|"],
      ["a rule under text with a pipe", "a | b\n---\nc | d"],
      ["a fence", "```\n| a | b |\n|---|---|\n| c | d |\n```"],
      ["a fence that is never closed", "```\n| a | b |\n|---|---|\n| c | d |"],
      ["indented code", "Text:\n\n    | a | b |\n    |---|---|\n    | c | d |"],
    ])("stays as typed: %s", (_, text) => {
      expect(body(text)).toBe(text);
    });

    it("cuts a repeated column name to 60 characters, without its markup", () => {
      const name = "n".repeat(60);
      const lineFor = (column: string) => body(`| A | ${column} |\n|---|---|\n| a | b |`);
      expect(lineFor(name)).toBe(`• *a* · ${name}: b`);
      expect(lineFor(`${name}n`)).toBe(`• *a* · ${"n".repeat(59)}…: b`);
      expect(lineFor("`" + name + "`")).toBe(`• *a* · ${name}: b`);
      expect(lineFor(`**[Owner](https://a.test/${name})**`)).toBe("• *a* · Owner: b");
      expect(lineFor(`[Owner](https://a.test/A_(b)/${name})`)).toBe("• *a* · Owner: b");
      expect(lineFor(`Cost (USD) [1], see [rates](https://a.test/${name})`)).toBe("• *a* · Cost (USD) [1], see rates: b");
      expect(lineFor(`src/**/*.ts [docs](https://a.test/${name})`)).toBe("• *a* · src/**/*.ts docs: b");
      expect(lineFor(`src/**/*.ts ${name}`)).toBe(`• *a* · src/**/*.ts ${"n".repeat(47)}…: b`);
      expect(lineFor(`[Rates [USD]](https://a.test/${name})`)).toBe("• *a* · Rates [USD]: b");
      expect(lineFor(`@[Ben [Ops]](external:U012) ${name}`)).toBe(`• *a* · @Ben [Ops] ${"n".repeat(48)}…: b`);
      expect(lineFor("Matches `src/**/*.ts` but not `lib/**/*.ts` or `a[i](x)` in it")).toBe("• *a* · Matches src/**/*.ts but not lib/**/*.ts or a[i](x) in it: b");
      expect(lineFor(`*${name}*`)).toBe(`• *a* · ${name}: b`);
      expect(lineFor(`[](https://a.test/${name})`)).toBe(`• *a* · [](https://a.test/${"n".repeat(41)}…: b`);
      expect(lineFor(`**${name}n**`)).toBe(`• *a* · ${"n".repeat(59)}…: b`);
      expect(lineFor("&".repeat(61))).toBe(`• *a* · ${"&amp;".repeat(59)}…: b`);
      expect(lineFor("n".repeat(58) + "😀😀")).toBe(`• *a* · ${"n".repeat(58)}…: b`);
    });
  });

  describe("session lines", () => {
    const lines = "Claude-Session: 11111111-1111-4111-8111-111111111111\nSession-Origin: dev@devbox";

    it.each([
      ["at the end", `Done.\n\n${lines}`],
      ["with empty lines around and between them", `Done.\n\n\nCodex-Session: https://a.test/1\n \n${lines}\n\n`],
      ["with Windows line ends", "Done.\r\n\r\nClaude-Session: a\r\nSession-Origin: b\r\n"],
      ["directly under the text", "Done.\nCodex-Session: a"],
    ])("are hidden %s", (_, text) => {
      expect(body(text)).toBe("Done.");
    });

    it.each([
      ["before other text", `${lines}\n\nDone.`],
      ["inside a line", "The last line is Claude-Session: a"],
      ["in a quote", "Done.\n> Claude-Session: a"],
      ["in code", `Done.\n\`\`\`\n${lines}\n\`\`\``],
      ["in code that is never closed", `Done.\n\`\`\`\nx\n${lines}`],
      ["without a value", "Done.\n\nClaude-Session:"],
      ["as the whole text", lines],
      ["as the whole text, with empty lines", `\n${lines}\n`],
    ])("stay %s", (_, text) => {
      expect(body(text)).toBe(text.replace(/^>/gm, "&gt;"));
    });

    it("are hidden after a code block", () => {
      expect(body(`\`\`\`\na\n\`\`\`\n\n${lines}`)).toBe("```\na\n```");
      expect(body(`Done. \`\`\`a\`\`\`\n${lines}\n`)).toBe("Done. ```a```");
    });

    it("hides only the last ones", () => {
      expect(body(`Claude-Session: a\nDone.\n\n${lines}`)).toBe("Claude-Session: a\nDone.");
    });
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

  it("converts a very long table, and one with a very long column name, in linear time and size", () => {
    const rows = "| a | b |\n".repeat(20_000);
    for (const name of ["B", "B".repeat(200_000), "`" + "B|".repeat(100_000) + "`", `[B](https://a.test/${"b".repeat(200_000)})`, "](".repeat(100_000), "` x" + "`".repeat(200_000) + " x`"]) {
      const text = `| A | ${name} |\n|---|---|\n${rows}`;
      expectQuick(text);
      expect(body(text).length).toBeLessThan(20_000 * 80);
    }
    for (const unit of ["Claude-Session: a\n", "Claude-Session:\n", " \n", "| ", "a | b\n", "| a |\n|---|\n", "|-", "\\|"]) expectQuick(unit.repeat(200_000 / unit.length));
    const wide = "| a ".repeat(50_000) + "|\n";
    expectQuick(wide + "|---".repeat(50_000) + "|\n" + wide);
  });

  it("converts runs of backticks that never match quickly", () => {
    expectQuick(Array.from({ length: 2_000 }, (_, index) => "`".repeat(index + 1) + "a").join(""));
    expectQuick(Array.from({ length: 2_000 }, (_, index) => "a" + "`".repeat(2_003 - index) + "\n").join(""));
  });
});
