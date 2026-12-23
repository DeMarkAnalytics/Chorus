import { afterEach, describe, expect, it, vi } from "vitest";
import { relayMessage, relayText } from "../relay-message";
import { slackText } from "../slack-format";

afterEach(() => vi.unstubAllEnvs());

describe("slackText", () => {
  it.each([
    ["mentions", "@[Admin](user:u1) and @[Bob](agent:a1?cwd=%2Fw&host=h) hi", "@Admin and @Bob hi"],
    ["bold", "**Two decisions:** keep **a**, drop **b c**", "*Two decisions:* keep *a*, drop *b c*"],
    ["headings", "## Fix **this** now\ntext\n# Top", "*Fix this now*\ntext\n*Top*"],
    ["a heading with code", "## Fix `a**b**` now", "*Fix* `a**b**` now"],
    ["links", "see [PR #1](https://github.test/a?b=1&c=2)", "see <https://github.test/a?b=1&amp;c=2|PR #1>"],
    ["links that are not HTTP", "[x](javascript:alert)", "[x](javascript:alert)"],
    ["Slack control characters", "a < b & <!channel>", "a &lt; b &amp; &lt;!channel&gt;"],
    ["code", "`**x**`\n```\n# no\n[a](https://b.test)\n```", "`**x**`\n```\n# no\n[a](https://b.test)\n```"],
    ["issue numbers and lists", "#12 is open\n- 2 ** 3 ** 4", "#12 is open\n- 2 ** 3 ** 4"],
  ])("converts %s", (_case, input, expected) => {
    expect(slackText(input)).toBe(expected);
  });
});

describe("relayMessage", () => {
  const target = { type: "task", uuid: "t1", projectUuid: "p1", title: "Fix <b> & |\n c" };

  it("names the entity and links it on an HTTP Chorus URL", () => {
    vi.stubEnv("NEXTAUTH_URL", "http://chorus.test:8637");
    expect(relayMessage("Bob", target, "body")).toBe(
      "*Bob* on task <http://chorus.test:8637/projects/p1/tasks/t1|Fix &lt;b&gt; &amp; | c>:\n\nbody\n\n_Reply in this thread to answer Bob._",
    );
  });

  it.each([
    ["idea", "/projects/p1/dashboard/t1"], ["proposal", "/projects/p1/proposals/t1"],
    ["document", "/projects/p1/documents/t1"], ["schedule", "/schedules"],
  ])("links a %s", (type, path) => {
    vi.stubEnv("NEXTAUTH_URL", "https://chorus.test");
    expect(relayMessage("Bob", { ...target, type }, "body")).toContain("<https://chorus.test" + path + "|");
  });

  it.each([
    undefined, "not a url", "localhost:8637", "javascript:alert(1)", "mailto:admin@chorus.test", "ftp://chorus.test",
  ])("names the entity without a link when the Chorus URL is %s", origin => {
    vi.stubEnv("NEXTAUTH_URL", origin);
    expect(relayMessage("Bob", target, "body")).toMatch(/^\*Bob\* on task Fix &lt;b&gt; &amp; \| c:\n/);
  });
});

describe("relayText", () => {
  const url = "https://chorus.test/projects/p1/tasks/t1";
  const link = `<${url}|Read the full post in Chorus>`;
  const base = { isShortVersion: false, limit: 500, url };

  it("sends a post within the limit unchanged, without a link", () => {
    expect(relayText({ ...base, markdown: "**Done**" })).toBe("*Done*");
  });

  it("links a short version to the full post, before the deploy reminder", () => {
    expect(relayText({ ...base, markdown: "Short", isShortVersion: true, reminder: "Not an approval" }))
      .toBe(`Short\n\n${link}\n\nNot an approval`);
    expect(relayText({ ...base, markdown: "Short", isShortVersion: true, url: undefined })).toBe("Short\n\nThe full post is in Chorus.");
  });

  it("shortens a queued post at a paragraph break when the limit is lower now", () => {
    const paragraph = "word ".repeat(60).trim();
    const text = relayText({ ...base, markdown: [paragraph, paragraph, "Last"].join("\n\n"), wrap: body => `Bob:\n\n${body}` });
    expect(text).toBe(`Bob:\n\n${paragraph}\n\n${link}`);
  });

  it("stays under the length at which Slack splits a message", () => {
    const text = relayText({ ...base, limit: 10_000, markdown: Array(20).fill("<".repeat(100)).join("\n\n") });
    expect(text.length).toBeLessThanOrEqual(4_000);
    expect(text).toContain(link);
  });
});
