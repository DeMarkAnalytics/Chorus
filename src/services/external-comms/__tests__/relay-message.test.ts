import { afterEach, describe, expect, it, vi } from "vitest";
import { slackPlatform, slackText } from "../providers/slack/platform";
import * as messages from "../relay-message";
import { PRODUCT_NAME } from "@/lib/brand";

type Target = Parameters<typeof messages.approvalRequestMessage>[2];
const relayMessage = (agentName: string, target: Target, content: string) =>
  messages.relayMessage(slackPlatform, { agentName, target, content, inThread: false });
const approvalRequestMessage = messages.approvalRequestMessage.bind(null, slackPlatform);
const pendingSummaryMessage = messages.pendingSummaryMessage.bind(null, slackPlatform);
const noticeReplyFeedback = messages.noticeReplyFeedback.bind(null, slackPlatform.text);

afterEach(() => vi.unstubAllEnvs());

describe("slackText", () => {
  it.each([
    ["mentions", "@[Admin](user:u1) and @[Bob](agent:a1?cwd=%2Fw&host=h) hi", "@Admin and @Bob hi"],
    ["bold", "**Two decisions:** keep **a**, drop **b c**", "*Two decisions:* keep *a*, drop *b c*"],
    ["headings", "## Fix **this** now\ntext\n# Top", "*Fix this now*\ntext\n*Top*"],
    ["a heading with code", "## Fix `a**b**` now", "*Fix `a**b**` now*"],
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
      "*Bob* on task <http://chorus.test:8637/projects/p1/tasks/t1?tab=activity|Fix &lt;b&gt; &amp; | c>:\n\nbody\n\n_Reply in this thread to answer Bob._",
    );
  });

  it("opens the comment's tab from the pointer to the full comment on a task", () => {
    vi.stubEnv("NEXTAUTH_URL", "https://chorus.test");
    const url = "https://chorus.test/projects/p1/tasks/t1?tab=activity";
    const long = "Text ".repeat(slackPlatform.capabilities.maxTextLength);
    expect(relayMessage("Bob", target, long).split("<" + url + "|")).toHaveLength(3);
    expect(messages.relayMessage(slackPlatform, { agentName: "Bob", target, content: long, inThread: true }))
      .toContain("<" + url + `|Read the full comment in ${PRODUCT_NAME}>`);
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

describe("user notices", () => {
  const target = { type: "task", uuid: "t1", projectUuid: "p1", title: "<b>\n c" };

  it("links a request's task without a tab, because the request is on Overview", () => {
    vi.stubEnv("NEXTAUTH_URL", "https://chorus.test");
    expect(approvalRequestMessage("Bob", target, "Go?")).toContain("<https://chorus.test/projects/p1/tasks/t1|");
  });

  it("keeps the text usable without a Chorus URL", () => {
    vi.stubEnv("NEXTAUTH_URL", undefined);
    expect(approvalRequestMessage("Bob", target, "Go?"))
      .toBe("*Bob* needs a decision on task &lt;b&gt; c:\n\n> Go?\n\nAnswer on the Pending page");
    expect(noticeReplyFeedback()).toBe(`A reply here doesn't answer a request. Answer on the Pending page in ${PRODUCT_NAME}.`);
  });

  it.each([
    ["https://evil.test/a.b?c=1", "https:\u200b//evil.\u200btest/a.\u200bb?c=1"],
    ["www.evil.test and a@evil.test", "www.\u200bevil.\u200btest and a@evil.\u200btest"],
    ["evil\u3002test", "evil\u3002\u200btest"],
    ["http://evil", "http:\u200b//evil"],
    ["Merge? Yes. Now: go.", "Merge? Yes. Now: go."],
  ])("keeps Slack from linking %s", (text, shown) => {
    expect(approvalRequestMessage(text, target, text)).toContain("*" + shown + "* needs");
    expect(approvalRequestMessage("Bob", target, text)).toContain("> " + shown + "\n");
    expect(pendingSummaryMessage([{ question: text, agentName: text, age: "now" }], 0)).toContain("• " + shown + " (" + shown + ", now)");
  });

  it("writes a summary of one request, without a name or other items", () => {
    vi.stubEnv("NEXTAUTH_URL", "https://chorus.test");
    expect(pendingSummaryMessage([{ question: "<!here>?", age: "1 day ago" }], 0)).toBe(
      "*1 approval request is waiting for your answer*\n• &lt;!here&gt;? (1 day ago)\n\n<https://chorus.test/pending|Open the Pending page>",
    );
    expect(pendingSummaryMessage([{ question: "Go?", agentName: "<Bob>", age: "1 day ago" }], 1))
      .toContain("• Go? (&lt;Bob&gt;, 1 day ago)\nAlso waiting: 1 other item\n");
  });
});

describe("the platform's text limit", () => {
  const target = { type: "task", uuid: "t1", projectUuid: "p1", title: "T".repeat(300) };
  const name = "N".repeat(300);
  const write = (platform: Parameters<typeof messages.relayMessage>[0]): [string, string][] => [
    ["first mention", messages.relayMessage(platform, { agentName: name, target, content: "```\n" + "& ".repeat(900), inThread: false, note: "Note" })],
    ["next mention", messages.relayMessage(platform, { agentName: name, target, content: "Text ".repeat(900), inThread: true })],
    ["request", messages.approvalRequestMessage(platform, name, target, "Q".repeat(300))],
    ["summary", messages.pendingSummaryMessage(platform, Array(12).fill({ question: "Q".repeat(300), agentName: name, age: "2 days" }), 1)],
  ];

  it.each([1, 30, 60, 100, 200, 400, 800, 1_500])("holds for every message at %i characters", (maxTextLength) => {
    vi.stubEnv("NEXTAUTH_URL", "https://chorus.example.test");
    for (const agentIdentity of [true, false]) {
      for (const [message, text] of write({ ...slackPlatform, capabilities: { ...slackPlatform.capabilities, agentIdentity, maxTextLength } })) {
        expect(text.length, message).toBeLessThanOrEqual(maxTextLength);
        expect(text.length, message).toBeGreaterThan(0);
      }
    }
  });

  it("keeps the links when only the agent's name is too long, and points to Chorus when nothing else fits", () => {
    vi.stubEnv("NEXTAUTH_URL", "https://chorus.example.test");
    const request = (maxTextLength: number) => messages.approvalRequestMessage(
      { ...slackPlatform, capabilities: { ...slackPlatform.capabilities, maxTextLength } }, name, { ...target, title: "Item" }, "Go?");
    expect(request(250)).toMatch(/^\*N+…\* needs a decision on task [^]*> Go\?[^]*\/pending\|/);
    expect(request(100)).toBe(`Open ${PRODUCT_NAME} to read a message that is too long to show here`);
  });
});
