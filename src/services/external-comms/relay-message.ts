import { SLACK_TEXT_LIMIT, escapeSlack, linkLargeTables, shortenMarkdown, slackText, visibleLength } from "./slack-format";

const PATHS: Record<string, string> = { task: "tasks", idea: "dashboard", proposal: "proposals", document: "documents" };

export function entityUrl({ type, uuid, projectUuid }: { type: string; uuid: string; projectUuid: string }): string | undefined {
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
  const name = escapeSlack(agentName);
  const title = escapeSlack(target.title.replace(/\s+/g, " ").trim());
  const url = entityUrl(target);
  return "*" + name + "* on " + target.type + " " + (url ? "<" + escapeSlack(url) + "|" + title + ">" : title) + ":\n\n"
    + body + "\n\n_Reply in this thread to answer " + name + "._";
}

/** The text of one mention DM. Over the limit, it is shortened and links to the full post. */
export function relayText(
  { markdown: source, isShortVersion, limit, url, reminder, wrap = body => body }: {
    markdown: string; isShortVersion: boolean; limit: number; url?: string; reminder?: string; wrap?: (body: string) => string;
  },
): string {
  const { markdown } = linkLargeTables(source, url);
  const fullPost = url ? "<" + escapeSlack(url) + "|Read the full post in Chorus>" : "The full post is in Chorus.";
  const render = (part: string, partial: boolean) => wrap(
    [slackText(part), partial && fullPost, reminder].filter(Boolean).join("\n\n"));
  const whole = render(markdown, isShortVersion);
  if (visibleLength(markdown) <= limit && whole.length <= SLACK_TEXT_LIMIT) return whole;
  return render(shortenMarkdown(markdown, part =>
    visibleLength(part) <= limit && render(part, true).length <= SLACK_TEXT_LIMIT), true);
}
