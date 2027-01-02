import { PRODUCT_NAME } from "@/lib/brand";
import { withTaskTab } from "@/lib/task-panel-tab";
import type { ExternalChannelProvider, ProviderText } from "./provider";

const PATHS: Record<string, string> = { task: "tasks", idea: "dashboard", proposal: "proposals", document: "documents" };

/** What decides how a message is written. */
type Platform = Pick<ExternalChannelProvider, "capabilities" | "text">;

function chorusUrl(path: string | undefined): string | undefined {
  const origin = process.env.NEXTAUTH_URL;
  // "localhost:8637" and "mailto:x" also parse, but new URL(path, origin) throws on them.
  if (!origin || !URL.canParse(origin) || !/^https?:$/.test(new URL(origin).protocol)) return;
  return path && new URL(path, origin).href;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const link = (text: ProviderText, url: string | undefined, label: string) => url ? text.link(url, label) : label;
const pendingLink = (text: ProviderText, label: string) => link(text, chorusUrl("/pending"), label);

interface MessageTarget { type: string; uuid: string; projectUuid: string; title: string }

function entityUrl({ type, uuid, projectUuid }: MessageTarget): string | undefined {
  return chorusUrl(type === "schedule" ? "/schedules" : PATHS[type] && "/projects/" + projectUuid + "/" + PATHS[type] + "/" + uuid);
}

/** A comment on a task is on its Activity tab. */
function commentUrl(target: MessageTarget): string | undefined {
  const url = entityUrl(target);
  return url && target.type === "task" ? withTaskTab(url, "mentioned") : url;
}

function clip(text: string, length: number): string {
  if (text.length <= length) return text;
  return text.slice(0, length).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

/** The text, or a short pointer to Chorus when the platform would refuse the text for its length. */
export function withinLimit({ capabilities: { maxTextLength }, text }: Platform, markup: string): string {
  return markup.length <= maxTextLength ? markup
    : clip(text.literal(`Open ${PRODUCT_NAME} to read a message that is too long to show here`), maxTextLength - 1);
}

/** Writes the message with its long parts cut to the same length, as long as the platform allows. */
function fit<Parts extends string[]>(platform: Platform, parts: [...Parts], write: (parts: Parts, shortened: boolean) => string): string {
  const { maxTextLength } = platform.capabilities;
  const full = write(parts, false);
  if (full.length <= maxTextLength) return full;
  const shortened = (length: number) => write(parts.map(part => clip(part, length)) as Parts, true);
  let fits = 0;
  let tooLong = Math.max(...parts.map(part => part.length));
  while (tooLong - fits > 1) {
    const length = Math.floor((fits + tooLong) / 2);
    if (shortened(length).length <= maxTextLength) fits = length;
    else tooLong = length;
  }
  // The parts that are never cut, such as links, can be too long on their own.
  return withinLimit(platform, shortened(fits));
}

/** Puts the agent's name above text that the platform cannot show as written by the agent. */
export function withAuthor({ capabilities, text }: Platform, agentName: string, markup: string): string {
  return capabilities.agentIdentity ? markup : text.bold(text.literal(oneLine(agentName))) + "\n" + markup;
}

interface Relay {
  agentName: string;
  /** Missing when the item was deleted. */
  target?: MessageTarget | null;
  /** The comment, in Markdown. */
  content: string;
  /** Follows an earlier message about the same item. */
  inThread: boolean;
  note?: string;
}

/** The message that starts a conversation says what the comment is about. Later ones in its thread do not. */
export function relayMessage(platform: Platform, { agentName, target, content, inThread, note }: Relay): string {
  const { capabilities, text } = platform;
  return fit(platform, [content, oneLine(target?.title ?? ""), agentName], ([content, title, agentName], shortened) => {
    // An open code block would swallow the lines after it.
    const closed = shortened && content.split("```").length % 2 === 0 ? content + "\n```" : content;
    const rest = shortened && target && link(text, commentUrl(target), `Read the full comment in ${PRODUCT_NAME}`);
    const body = [text.body(closed), rest, note].filter(Boolean).join("\n\n");
    if (!target || inThread) return withAuthor(platform, agentName, body);
    const name = text.literal(agentName);
    const where = capabilities.directMessageThreads ? "in this thread" : "to this message";
    return text.bold(name) + " on " + target.type + " " + link(text, commentUrl(target), text.literal(title)) + ":\n\n"
      + body + "\n\n" + text.italic("Reply " + where + " to answer " + name + ".");
  });
}

export function approvalRequestMessage(platform: Platform, agentName: string, target: MessageTarget, question: string): string {
  const { text } = platform;
  return fit(platform, [oneLine(question), oneLine(target.title), oneLine(agentName)], ([question, title, name]) =>
    text.bold(text.literalWithoutLinks(name)) + " needs a decision on " + target.type + " "
      + link(text, entityUrl(target), text.literal(title)) + ":\n\n"
      + text.quote(text.literalWithoutLinks(question)) + "\n\n" + pendingLink(text, "Answer on the Pending page"));
}

export function pullRequestReadyMessage(platform: Platform, { repo, number, url }: { repo: string; number: number; url: string | null }, idea: MessageTarget): string {
  const { text } = platform;
  return fit(platform, [oneLine(idea.title), oneLine(repo)], ([title, repo]) =>
    link(text, url ?? undefined, text.literalWithoutLinks("PR #" + number + " in " + repo)) + " can be merged.\n\n"
      + "Idea: " + link(text, entityUrl(idea), text.literal(title)) + "\n\n" + pendingLink(text, "Open the Pending page"));
}

const SUMMARY_LIMIT = 10;

/** `requests` are oldest first. */
export function pendingSummaryMessage(
  platform: Platform, requests: { question: string; agentName?: string; age: string }[], otherItems: number,
): string {
  const { text } = platform;
  const count = requests.length;
  const more = count - SUMMARY_LIMIT;
  const listed = requests.slice(0, SUMMARY_LIMIT);
  return fit(platform, listed.flatMap(({ question, agentName = "" }) => [oneLine(question), oneLine(agentName)]), parts => [
    text.bold(count + (count === 1 ? " approval request is" : " approval requests are") + " waiting for your answer"),
    ...listed.map(({ agentName, age }, index) => "• " + text.literalWithoutLinks(parts[index * 2])
      + " (" + (agentName ? text.literalWithoutLinks(parts[index * 2 + 1]) + ", " : "") + age + ")"),
    ...(more > 0 ? ["and " + more + " more"] : []),
    ...(otherItems > 0 ? ["Also waiting: " + otherItems + " other " + (otherItems === 1 ? "item" : "items")] : []),
    "",
    pendingLink(text, "Open the Pending page"),
  ].join("\n"));
}

/** `service` is the name of the messaging service. */
export function deployNote(service: string): string {
  return "Note: to approve a deploy, answer in " + PRODUCT_NAME + ". A " + service + " reply doesn't count.";
}

export function noticeReplyFeedback(text: ProviderText): string {
  return "A reply here doesn't answer a request. " + pendingLink(text, "Answer on the Pending page") + " in " + PRODUCT_NAME + ".";
}
