import { describe, expect, it } from "vitest";
import {
  SlackPostTooLongError, linkLargeTables, refuseLargeTables, requireSlackLength, shortenMarkdown, slackText, visibleLength,
} from "../slack-format";

const row = (cells: number, text = "x") => "|" + ` ${text} |`.repeat(cells);
const table = (columns: number, rows: number) =>
  [row(columns, "h"), row(columns, "---"), ...Array.from({ length: rows - 1 }, () => row(columns))].join("\n");

describe("visibleLength", () => {
  it.each([
    ["a mention as its name", "@[Bob](agent:a1?cwd=%2Fw&host=h) hi", "@Bob hi"],
    ["a link as its label", "see [PR 1](https://chorus.test/a/very/long/address)", "see PR 1"],
    ["a Slack link as its label", "see <https://chorus.test/long|PR 1>", "see PR 1"],
    ["a bare link as its address", "see https://chorus.test/a", "see https://chorus.test/a"],
    ["bold, headings and code without their marks", "## Fix **this** `now`", "Fix this now"],
    ["a table as its cells", "| a | b |\n| --- | --- |\n| c | **d** |", "a b\nc d"],
    ["a list as its items", "- one\n- two", "one\ntwo"],
    ["a code block as its lines", "```ts\nconst a = 1;\n```", "const a = 1;"],
  ])("counts %s", (_case, markdown, read) => {
    expect(visibleLength(markdown)).toBe(read.length);
  });
});

describe("requireSlackLength", () => {
  it("accepts a post at the limit and refuses one over it", () => {
    expect(requireSlackLength("a".repeat(1500), 1500, "Shorten it.")).toBe(1500);
    expect(() => requireSlackLength("a".repeat(1501), 1500, "Shorten it."))
      .toThrow("This Slack message has 1,501 characters, and the limit is 1,500. Shorten it.");
  });

  it("refuses Markdown that Slack can't take because of its link addresses", () => {
    const post = `[a](https://chorus.test/${"x".repeat(12_000)})`;
    expect(visibleLength(post)).toBe(1);
    expect(() => requireSlackLength(post, 1500, "Shorten it.")).toThrow(SlackPostTooLongError);
  });
});

describe("tables Slack can't show", () => {
  it.each([[20, 100], [1, 2]])("keeps a table of %i columns and %i rows", (columns, rows) => {
    const post = table(columns, rows);
    expect(linkLargeTables(post, "https://chorus.test/t")).toEqual({ markdown: post, changes: [] });
    expect(() => refuseLargeTables(post)).not.toThrow();
  });

  it.each([[21, 2, "Table with 21 columns"], [2, 101, "Table with 101 rows"]])(
    "replaces or refuses a table of %i columns and %i rows", (columns, rows, name) => {
      const post = `Before\n\n${table(columns, rows)}\n\nBetween\n\n${table(2, 2)}\n\nAfter`;
      expect(linkLargeTables(post, "https://chorus.test/t")).toEqual({
        markdown: `Before\n\n${name}: [open in Chorus](https://chorus.test/t)\n\nBetween\n\n${table(2, 2)}\n\nAfter`,
        changes: [`${name} replaced with a link`],
      });
      expect(linkLargeTables(post).markdown).toContain(`${name}: open in Chorus\n`);
      expect(() => refuseLargeTables(post)).toThrow(name);
    });

  it("leaves a table inside a code block alone", () => {
    const post = "```\n" + table(21, 2) + "\n```";
    expect(linkLargeTables(post).markdown).toBe(post);
  });
});

describe("slackText", () => {
  it.each([
    ["in the middle", "**Confirm the 19 `design.pen` items** now", "*Confirm the 19* `design.pen` *items* now"],
    ["at the end", "**Change `a`:** done", "*Change* `a`: done"],
    ["alone", "**`a`** done", "`a` done"],
    ["next to other bold", "**x** and **y `z`**", "*x* and *y* `z`"],
  ])("ends bold text before inline code: %s", (_case, markdown, expected) => {
    expect(slackText(markdown)).toBe(expected);
  });

  // Same structure as the comment that showed both problems: a long table and bold text with code in it.
  it("formats a post with a table and bold text around code", () => {
    const post = "@[Ana](user:u1) **Please confirm the 2 items below.**\n\n## Stay behind (2)\n\n" +
      "| ID | Name | Why |\n|---|---|---|\n| `aB1` | Card - List | Replaced by `cD2`. **Not** used. |\n| `eF3` | Card - Old | Same. |\n\n" +
      "**The one I'm least sure about is `gH4`.** Say so. **Not on `main` yet**";
    expect(slackText(post)).toBe("@Ana *Please confirm the 2 items below.*\n\n*Stay behind (2)*\n\n" +
      "| ID | Name | Why |\n|---|---|---|\n| `aB1` | Card - List | Replaced by `cD2`. *Not* used. |\n| `eF3` | Card - Old | Same. |\n\n" +
      "*The one I'm least sure about is* `gH4`. Say so. *Not on* `main` *yet*");
    expect(linkLargeTables(post)).toEqual({ markdown: post, changes: [] });
  });

  it("keeps Slack's own mentions and links only for the posting tools", () => {
    const post = "<@U0123> <#C0123> <!here> <https://chorus.test/a?b=1&c=2|PR> a < b";
    expect(slackText(post, { keepTokens: true })).toBe("<@U0123> <#C0123> <!here> <https://chorus.test/a?b=1&c=2|PR> a &lt; b");
    expect(slackText(post)).not.toContain("<");
  });
});

describe("shortenMarkdown", () => {
  const fits = (limit: number) => (part: string) => visibleLength(part) <= limit;

  it("cuts after the last block that fits", () => {
    expect(shortenMarkdown("One\n\n- two\n- three\n\nFour", fits(13))).toBe("One\n\n- two\n- three");
  });

  it("cuts a long first block after a word, as plain text", () => {
    expect(shortenMarkdown("**one** two three four", fits(12))).toBe("one two…");
    expect(shortenMarkdown("```\none two three\n```", fits(9))).toBe("one two…");
  });

  it("keeps a post that fits", () => {
    expect(shortenMarkdown("One\n\nTwo", fits(100))).toBe("One\n\nTwo");
  });
});
