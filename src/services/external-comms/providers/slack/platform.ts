import { createHash } from "node:crypto";
import type { ExternalChannelProvider, ExternalIdKind } from "../../provider";
import { CELL_END, CODE, tablesToLists } from "./table";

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

// Comments have no length limit, so none of these patterns may take quadratic time.
// `chorus_slack.py` in symbolik-devai has a copy of these rules for code: change both.
/** The opening fence of a code block, also in a quote or a list item. */
const FENCE = /^(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*(`{3,}(?!`)(?!.*`)|~{3,}(?!~)(?!.*~))/;
/** Text between two equally long runs of backticks: on one line, or in one paragraph for three or more. */
const INLINE_CODE = /(?<!`)(`{1,2})(?!`)[^\n]*?(?<!`)\1(?!`)|(?<!`)(`{3,8})(?!`)(?:(?!\n[ \t\r]*\n)[\s\S])*?(?<!`)\2(?!`)/g;
/** A fence after other text on its line. Only used without the inline code of that line. */
const LATE_FENCE = /(?<!`)`{3,8}(?!`)(?=\s*$)/;
/** A closing fence with text after it. Letters directly after it would make it an opening one. */
const FENCE_BEFORE_TEXT = /^[ \t>]*(`{3,}|~{3,})(?![\w`~])/;
// The text in brackets can hold one more pair of brackets, and an address one pair of parentheses.
const BRACKETS = String.raw`\[((?:[^[\]\r\n]|\[[^[\]\r\n]*\])*)\]`;
const CHORUS_MENTION = new RegExp(String.raw`@${BRACKETS}\((?:agent|user):[^()\r\n]+\)`, "g");
const USER_MENTION = new RegExp(String.raw`@${BRACKETS}\(external:([^()\r\n]*)\)`, "g");
const LINK = new RegExp(String.raw`${BRACKETS}\((https?:\/\/(?:[^\s()|\uE000]|\([^\s()|\uE000]*\))+)\)`, "g");

const BOLD = /\*\*(?=\S)((?:[^*\n\uE001]|\*(?!\*))+?)(?<=\S)\*\*/g;

const withoutMarkup = (text: string) =>
  text.replace(USER_MENTION, "@$1").replace(LINK, (match, label: string) => label || match).replace(BOLD, "$1");

function proseToSlack(markdown: string, mentions: boolean): string {
  // Inline code is taken out first and put back unchanged, so bold and links can go around it.
  const codes: string[] = [];
  const withoutCode = markdown.replace(/[\uE000\uE001]/g, "").replace(INLINE_CODE, code => `\uE000${codes.push(code) - 1}\uE000`);
  // A list leaves out the first column name and cuts long ones, so a mention there would not ping.
  const pings = (line: string) => mentions && line.search(USER_MENTION) >= 0;
  const text = escape(tablesToLists(withoutCode, codes, withoutMarkup, pings));
  return (mentions ? text.replace(USER_MENTION, (_, _name, id: string) => userMention(id)) : text)
    // Bold inside a heading would nest, because Slack shows both as single asterisks.
    .replace(/^#{1,6}[ \t]+(\S.*)$/gm, (_, heading: string) => "*" + heading.replace(/\*\*/g, "").trimEnd() + "*")
    .replace(BOLD, "*$1*")
    .replaceAll(CELL_END, "")
    .replace(LINK, (match, label: string, url: string) => label ? "<" + url + "|" + label + ">" : match)
    .replace(CODE, (_, index: string) => escape(codes[Number(index)]));
}

/** Where a code block starts in this line, if one does. A late fence counts only when a closing one follows. */
function openingFence(line: string, isClosedLater: (fence: string) => boolean): { fence: string; start: number } | undefined {
  const fence = FENCE.exec(line)?.[1];
  if (fence) return { fence, start: 0 };
  const late = LATE_FENCE.exec(line.replace(INLINE_CODE, ""))?.[0];
  if (late && isClosedLater(late)) return { fence: late, start: line.lastIndexOf(late) };
}

/** The length of the part of this line that still belongs to the code block, if the block ends here. */
function closingLength(line: string, fence: string): number | undefined {
  const [part, mark] = FENCE_BEFORE_TEXT.exec(line) ?? [];
  if (part && mark?.startsWith(fence)) return part.length;
  if (line.trimEnd().endsWith(fence)) return line.length;
}

const SESSION_LINE = /^(?:Claude-Session|Codex-Session|Session-Origin):\s*\S/;

/** Agents end a comment with lines that name their session. They mean nothing to a reader in Slack. */
function withoutSessionLines(prose: string): string {
  const lines = prose.split("\n");
  let kept = lines.length;
  for (let index = lines.length - 1; index >= 0; index--) {
    if (SESSION_LINE.test(lines[index])) kept = index;
    else if (lines[index].trim()) break;
  }
  return kept === lines.length ? prose : lines.slice(0, kept).join("\n").trimEnd();
}

/** Convert Markdown to Slack mrkdwn: Chorus mentions become names, and code keeps its own Markdown. */
export function slackText(content: string, { mentions = false } = {}): string {
  const text = content.replace(CHORUS_MENTION, "@$1");
  let converted = "";
  let prose = "";
  let block = "";
  let fence: string | undefined;
  let position = 0;
  for (const line of text.split(/(?<=\n)/)) {
    position += line.length;
    if (fence) {
      const end = closingLength(line, fence);
      block += line.slice(0, end);
      if (end === undefined) continue;
      converted += escape(block);
      block = "";
      fence = undefined;
      prose = line.slice(end);
      continue;
    }
    const opening = openingFence(line, mark => text.includes(mark, position));
    prose += line.slice(0, opening?.start);
    if (!opening) continue;
    converted += proseToSlack(prose, mentions);
    prose = "";
    block = line.slice(opening.start);
    fence = opening.fence;
  }
  const shown = withoutSessionLines(prose);
  // A text that has nothing but session lines stays. A block that is never closed runs to the end of the text.
  return converted + proseToSlack(converted || shown ? shown : prose, mentions) + escape(block);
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
