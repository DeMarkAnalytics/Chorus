import { neutralizeMentions } from "@/lib/mention-format";
import { oneLine } from "@/lib/one-line";

const MAX_LENGTH = 100;

/**
 * The name of a check or a reviewer. Outsiders can choose it and agents read it: on one line, not too long, without a mention, and
 * without the start of one, which the next name in a list could complete.
 */
export const hostName = (name: string): string => [...neutralizeMentions(oneLine(name)).replaceAll("@[", "@(").trim()].slice(0, MAX_LENGTH).join("");

const PLAIN_IN_MARKDOWN = /^(?!.*(?:www\.|\]\())[\p{L}\p{N} .,()[\]/+-]*$/iu;

/** The same for a text that is shown as Markdown: a name that could be a link, an image or other formatting becomes code. */
export function hostNameInMarkdown(name: string): string {
  const text = hostName(name);
  return PLAIN_IN_MARKDOWN.test(text) ? text : `\`${text.replaceAll("`", "'")}\``;
}
