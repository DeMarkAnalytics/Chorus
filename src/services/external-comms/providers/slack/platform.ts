import { createHash } from "node:crypto";
import type { ExternalChannelProvider } from "../../provider";

const timestampPattern = /^(\d{1,13})(?:\.(\d{1,6}))?$/;

/** When a Slack timestamp was made. An invalid date when it is not a Slack timestamp. */
export function slackTime(ts: string): Date {
  const [, seconds, fraction = ""] = timestampPattern.exec(ts) ?? [];
  return new Date(Number(seconds) * 1000 + Number(fraction.padEnd(3, "0").slice(0, 3)));
}

export const isSlackDm = (channel: string) => channel.startsWith("D");

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Convert a Chorus comment to Slack mrkdwn: mentions become names, and code keeps its own Markdown. */
export function slackText(content: string): string {
  const text = escape(content.replace(/@\[([^\]\r\n]*)\]\((?:agent|user):[^)]+\)/g, "@$1"));
  return text.split(/(```[\s\S]*?```|`[^`\n]+`)/).map((part, index) => index % 2 ? part : part
    // Bold inside a heading would nest, because Slack shows both as single asterisks.
    .replace(/^#{1,6}[ \t]+(\S.*)$/gm, (_, heading: string) => {
      const title = heading.replace(/\*\*/g, "").trimEnd();
      return "*" + title + "*" + (heading.endsWith(" ") ? " " : "");
    })
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "*$1*")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)|]+)\)/g, "<$2|$1>")).join("");
}

const AGENT_EMOJI = [
  ":robot_face:", ":rocket:", ":mushroom:", ":doughnut:", ":clipboard:", ":owl:",
  ":octopus:", ":penguin:", ":turtle:", ":bee:", ":cactus:", ":four_leaf_clover:",
  ":crystal_ball:", ":telescope:", ":satellite:", ":whale:", ":tiger:", ":koala:",
  ":sunflower:", ":maple_leaf:", ":pineapple:", ":guitar:", ":snowflake:", ":gem:",
];

/** The icon for an agent without an image URL, picked from its name. */
export function agentEmoji(name: string): string {
  const hash = createHash("sha256").update(name).digest().readUInt32BE(0);
  return AGENT_EMOJI[hash % AGENT_EMOJI.length];
}

/** The parts of the Slack provider that need no connection. */
export const slackPlatform = {
  capabilities: {
    directMessageThreads: true,
    agentIdentity: true,
    sendReceipts: true,
    // chat.postMessage cuts longer text off.
    maxTextLength: 40_000,
  },
  text: {
    body: slackText,
    literal: escape,
    // The zero-width spaces stop Slack from turning web addresses into links.
    literalWithoutLinks: text => escape(text).replace(/[.\u3002\uff0e\uff61](?=[\p{L}\p{N}])|:(?=\/\/)/gu, "$&\u200b"),
    bold: markup => "*" + markup + "*",
    italic: markup => "_" + markup + "_",
    link: (url, label) => "<" + escape(url) + "|" + label + ">",
    quote: markup => "> " + markup,
    errorMark: ":x:",
  },
  isDirectMessage: async channel => isSlackDm(channel),
  messageTime: slackTime,
  positionAt: date => String(Math.floor(+date / 1_000)),
} satisfies Pick<ExternalChannelProvider, "capabilities" | "text" | "isDirectMessage" | "messageTime" | "positionAt">;
