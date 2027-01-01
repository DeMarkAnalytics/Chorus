import { neutralizeMentions } from "@/lib/mention-format";
import { oneLine } from "@/lib/one-line";

const MAX_LENGTH = 100;

/**
 * The name of a check or a reviewer. Outsiders can choose it and agents read it: on one line, not too long, without a mention, and
 * without the start of one, which the next name in a list could complete.
 */
export const hostName = (name: string): string => [...neutralizeMentions(oneLine(name)).replaceAll("@[", "@(").trim()].slice(0, MAX_LENGTH).join("");
