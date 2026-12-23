import type { Nodes, Root, Strong, Table } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { ApiError } from "@/lib/api-handler";

/** Limit for one post to a channel. DMs follow the maxMessageLength setting. */
export const CHANNEL_MESSAGE_LENGTH = 4_000;
/** Slack splits a message whose text is longer than this. */
export const SLACK_TEXT_LIMIT = 4_000;
/** Link addresses count here, but not in the visible length. */
const MAX_MARKDOWN_LENGTH = 12_000;
const MAX_TABLE_COLUMNS = 20;
const MAX_TABLE_ROWS = 100;

/** What a tool result says about the Slack version of a post. */
export interface SlackPostInfo {
  length: number;
  limit: number;
  changes: string[];
}

export class SlackPostTooLongError extends ApiError {
  constructor(readonly problem: string, advice: string, details: { length: number; limit: number }) {
    super("VALIDATION_ERROR", `${problem} ${advice}`, 422, details);
    this.name = "SlackPostTooLongError";
  }
}

const parser = unified().use(remarkParse).use(remarkGfm);
const number = (value: number) => value.toLocaleString("en-US");

const SEPARATORS: Partial<Record<Nodes["type"], string>> = {
  root: "\n", blockquote: "\n", list: "\n", listItem: "\n", footnoteDefinition: "\n", table: "\n", tableRow: " ",
};

function visible(node: Nodes): string {
  if (node.type === "break") return "\n";
  if (node.type === "image") return node.alt ?? "";
  if ("value" in node) return node.value;
  return "children" in node ? node.children.map(visible).join(SEPARATORS[node.type] ?? "") : "";
}

/** Length of what a person reads: mentions as names, links as labels and tables as their cell text. */
export function visibleLength(markdown: string): number {
  // Slack's own <url|label> links are not Markdown.
  return visible(parser.parse(markdown.replace(/<https?:[^|>\s]+\|([^>\n]+)>/g, "$1"))).length;
}

/** Measures a post, and refuses one that is over the limit. */
export function requireSlackLength(markdown: string, limit: number, advice: string): number {
  if (markdown.length > MAX_MARKDOWN_LENGTH) {
    throw new SlackPostTooLongError(
      `This Slack message has ${number(markdown.length)} characters with its link addresses, and Slack takes ${number(MAX_MARKDOWN_LENGTH)}.`,
      advice, { length: markdown.length, limit },
    );
  }
  const length = visibleLength(markdown);
  if (length > limit) {
    throw new SlackPostTooLongError(
      `This Slack message has ${number(length)} characters, and the limit is ${number(limit)}.`, advice, { length, limit },
    );
  }
  return length;
}

function find<Type extends Nodes["type"]>(node: Nodes, type: Type): Extract<Nodes, { type: Type }>[] {
  const own = node.type === type ? [node as Extract<Nodes, { type: Type }>] : [];
  return "children" in node ? [...own, ...node.children.flatMap(child => find(child, type))] : own;
}

function replaceNodes<Node extends Nodes>(source: string, nodes: Node[], replacement: (node: Node) => string): string {
  return nodes.reduceRight((text, node) =>
    text.slice(0, node.position!.start.offset) + replacement(node) + text.slice(node.position!.end.offset), source);
}

function tableProblem(table: Table): string | undefined {
  const columns = Math.max(...table.children.map(row => row.children.length));
  if (columns > MAX_TABLE_COLUMNS) return `Table with ${columns} columns`;
  if (table.children.length > MAX_TABLE_ROWS) return `Table with ${table.children.length} rows`;
}

const oversizedTables = (markdown: string) => find(parser.parse(markdown), "table").filter(tableProblem);

/** Replaces each table Slack can't show with a line that links to Chorus. */
export function linkLargeTables(markdown: string, url?: string): { markdown: string; changes: string[] } {
  const tables = oversizedTables(markdown);
  return {
    markdown: replaceNodes(markdown, tables, table =>
      tableProblem(table) + ": " + (url ? `[open in Chorus](${url})` : "open in Chorus")),
    changes: tables.map(table => tableProblem(table) + " replaced with a link"),
  };
}

/** For posts Chorus keeps no copy of, so there is nothing to link to. */
export function refuseLargeTables(markdown: string): void {
  const [table] = oversizedTables(markdown);
  if (table) {
    throw new ApiError("VALIDATION_ERROR", `${tableProblem(table)}: Slack shows at most ${MAX_TABLE_COLUMNS} columns and ` +
      `${MAX_TABLE_ROWS} rows. Nothing was sent. Send a smaller table, or a link to it.`, 422);
  }
}

export const escapeSlack = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Slack shows raw asterisks around bold text with code in it, so the bold ends before the code and starts again after it.
function splitBoldAroundCode(markdown: string): string {
  const mixed = find(parser.parse(markdown), "strong").filter(node => node.children.some(child => child.type === "inlineCode"));
  return replaceNodes(markdown, mixed, (node: Strong) => node.children.map(child => {
    const source = markdown.slice(child.position!.start.offset, child.position!.end.offset);
    return child.type === "inlineCode" || !/[\p{L}\p{N}]/u.test(source) ? source : source.replace(/\S(?:[\s\S]*\S)?/, "**$&**");
  }).join(""));
}

const SLACK_TOKEN = /(<(?:[@#!][^>\n]+|https?:[^>\s][^>\n]*)>)/;

/** Convert Markdown to Slack mrkdwn: mentions become names, and code keeps its own Markdown. */
export function slackText(markdown: string, { keepTokens = false } = {}): string {
  const named = splitBoldAroundCode(markdown).replace(/@\[([^\]\r\n]*)\]\((?:agent|user):[^)]+\)/g, "@$1");
  // Only the posting tools may send Slack's own mentions and links. In a comment they are plain text.
  const text = keepTokens
    ? named.split(SLACK_TOKEN).map((part, index) => index % 2 ? part : escapeSlack(part)).join("")
    : escapeSlack(named);
  return text.split(/(```[\s\S]*?```|`[^`\n]+`)/).map((part, index) => index % 2 ? part : part
    // Bold inside a heading would nest, because Slack shows both as single asterisks.
    .replace(/^#{1,6}[ \t]+(\S.*)$/gm, (_, heading: string) => {
      const title = heading.replace(/\*\*/g, "").trimEnd();
      return "*" + title + "*" + (heading.endsWith(" ") ? " " : "");
    })
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "*$1*")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)|]+)\)/g, "<$2|$1>")).join("");
}

/** The longest start that `fits`, cut after a block, or after a word when the first block is already too long. */
export function shortenMarkdown(markdown: string, fits: (part: string) => boolean): string {
  const longest = (count: number, part: (size: number) => string) => {
    let [low, high] = [0, count];
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (fits(part(middle))) low = middle; else high = middle - 1;
    }
    return part(low);
  };
  const root: Root = parser.parse(markdown);
  const blocks = root.children;
  const start = longest(blocks.length, size => size ? markdown.slice(0, blocks[size - 1].position!.end.offset) : "");
  if (start || !blocks.length) return start;
  // Plain text, so that the cut can't leave a code block or a link open.
  const text = visible(blocks[0]);
  return longest(text.length, size => text.slice(0, size).replace(/\s+\S*$/, "") + "…");
}
