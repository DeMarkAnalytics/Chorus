const PATHS: Record<string, string> = { task: "tasks", idea: "dashboard", proposal: "proposals", document: "documents" };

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

function chorusUrl(path: string | undefined): string | undefined {
  const origin = process.env.NEXTAUTH_URL;
  // "localhost:8637" and "mailto:x" also parse, but new URL(path, origin) throws on them.
  if (!origin || !URL.canParse(origin) || !/^https?:$/.test(new URL(origin).protocol)) return;
  return path && new URL(path, origin).href;
}

const oneLine = (text: string) => escape(text.replace(/\s+/g, " ").trim());
const link = (url: string | undefined, label: string) => url ? "<" + escape(url) + "|" + label + ">" : label;

/** Agent text on one line. The zero-width spaces stop Slack from turning web addresses into links. */
const withoutLinks = (text: string) => oneLine(text).replace(/[.\u3002\uff0e\uff61](?=[\p{L}\p{N}])|:(?=\/\/)/gu, "$&\u200b");

interface MessageTarget { type: string; uuid: string; projectUuid: string; title: string }

function entityLink({ type, uuid, projectUuid, title }: MessageTarget): string {
  const path = type === "schedule" ? "/schedules" : PATHS[type] && "/projects/" + projectUuid + "/" + PATHS[type] + "/" + uuid;
  return link(chorusUrl(path), oneLine(title));
}

const pendingLink = (label: string) => link(chorusUrl("/pending"), label);

/** The first DM of a thread says what the comment is about. Later ones continue under it. */
export function relayMessage(
  agentName: string,
  target: MessageTarget,
  body: string,
): string {
  const name = escape(agentName);
  return "*" + name + "* on " + target.type + " " + entityLink(target) + ":\n\n"
    + body + "\n\n_Reply in this thread to answer " + name + "._";
}

export function approvalRequestMessage(agentName: string, target: MessageTarget, question: string): string {
  return "*" + withoutLinks(agentName) + "* needs a decision on " + target.type + " " + entityLink(target) + ":\n\n> "
    + withoutLinks(question) + "\n\n" + pendingLink("Answer on the Pending page");
}

const SUMMARY_LIMIT = 10;

/** `requests` are oldest first. */
export function pendingSummaryMessage(
  requests: { question: string; agentName?: string; age: string }[], otherItems: number,
): string {
  const count = requests.length;
  const more = count - SUMMARY_LIMIT;
  return [
    "*" + count + (count === 1 ? " approval request is" : " approval requests are") + " waiting for your answer*",
    ...requests.slice(0, SUMMARY_LIMIT).map(({ question, agentName, age }) =>
      "• " + withoutLinks(question) + " (" + (agentName ? withoutLinks(agentName) + ", " : "") + age + ")"),
    ...(more > 0 ? ["and " + more + " more"] : []),
    ...(otherItems > 0 ? ["Also waiting: " + otherItems + " other " + (otherItems === 1 ? "item" : "items")] : []),
    "",
    pendingLink("Open the Pending page"),
  ].join("\n");
}

export function noticeReplyFeedback(): string {
  return "A reply here doesn't answer a request. " + pendingLink("Answer on the Pending page") + " in Chorus.";
}
