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

function entityUrl({ type, uuid, projectUuid }: { type: string; uuid: string; projectUuid: string }): string | undefined {
  const origin = process.env.NEXTAUTH_URL;
  // "localhost:8637" and "mailto:x" also parse, but new URL(path, origin) throws on them.
  if (!origin || !URL.canParse(origin) || !/^https?:$/.test(new URL(origin).protocol)) return;
  const path = type === "schedule" ? "/schedules" : PATHS[type] && "/projects/" + projectUuid + "/" + PATHS[type] + "/" + uuid;
  return path && new URL(path, origin).href;
}

/** The first DM of a thread says what the comment is about. Later ones continue under it. */
export function relayMessage(
  agentName: string,
  target: { type: string; uuid: string; projectUuid: string; title: string },
  body: string,
): string {
  const name = escape(agentName);
  const title = escape(target.title.replace(/\s+/g, " ").trim());
  const url = entityUrl(target);
  return "*" + name + "* on " + target.type + " " + (url ? "<" + escape(url) + "|" + title + ">" : title) + ":\n\n"
    + body + "\n\n_Reply in this thread to answer " + name + "._";
}
