import { createHash } from "node:crypto";
import type { ExternalChannelProvider, ExternalIdKind } from "../../provider";

const timestampPattern = /^(\d{1,13})(?:\.(\d{1,6}))?$/;

/** When a Slack timestamp was made. An invalid date when it is not a Slack timestamp. */
export function slackTime(ts: string): Date {
  const [, seconds, fraction = ""] = timestampPattern.exec(ts) ?? [];
  return new Date(Number(seconds) * 1000 + Number(fraction.padEnd(3, "0").slice(0, 3)));
}

export const isSlackDm = (channel: string) => channel.startsWith("D");

export const SLACK_MEMBER_ID = /^[UW][A-Z0-9]+$/;

const ID_FORMATS: Record<ExternalIdKind, [RegExp, string]> = {
  conversation: [/^[CGD][A-Z0-9]+$/, "a Slack conversation ID such as C0123ABCD"],
  message: [/^\d{1,13}\.\d{6}$/, "a Slack message timestamp such as 1765850000.000001"],
  user: [SLACK_MEMBER_ID, "a Slack member ID such as U0123ABCD"],
};

function idProblem(kind: ExternalIdKind, id: string): string | undefined {
  const [pattern, format] = ID_FORMATS[kind];
  return pattern.test(id) ? undefined : format;
}

function userMention(id: string): string {
  const problem = idProblem("user", id);
  if (problem) throw new Error(`Invalid mention: use ${problem}`);
  return "<@" + id + ">";
}

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Convert Markdown to Slack mrkdwn: Chorus mentions become names, and code keeps its own Markdown. */
export function slackText(content: string, { mentions = false } = {}): string {
  const text = escape(content.replace(/@\[([^\]\r\n]*)\]\((?:agent|user):[^)]+\)/g, "@$1"));
  return text.split(/(```[\s\S]*?```|`[^`\n]+`)/).map((part, index) => {
    if (index % 2) return part; // code
    const prose = mentions ? part.replace(/@\[[^\]\r\n]*\]\(external:([^)\r\n]*)\)/g, (_, id: string) => userMention(id)) : part;
    return prose
      // Bold inside a heading would nest, because Slack shows both as single asterisks.
      .replace(/^#{1,6}[ \t]+(\S.*)$/gm, (_, heading: string) => {
        const title = heading.replace(/\*\*/g, "").trimEnd();
        return "*" + title + "*" + (heading.endsWith(" ") ? " " : "");
      })
      .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "*$1*")
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)|]+)\)/g, "<$2|$1>");
  }).join("");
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
  idProblem,
  isDirectMessage: async channel => isSlackDm(channel),
  messageTime: slackTime,
  positionAt: date => String(Math.floor(+date / 1_000)),
} satisfies Pick<ExternalChannelProvider, "capabilities" | "text" | "idProblem" | "isDirectMessage" | "messageTime" | "positionAt">;
