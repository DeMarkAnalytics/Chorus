import { neutralizeMentions } from "@/lib/mention-format";
import { oneLine } from "@/lib/one-line";

const MAX_LENGTH = 100;

/** The name of a check or a reviewer. Outsiders can choose it and agents read it: on one line, without a mention, and not too long. */
export const hostName = (name: string): string => [...neutralizeMentions(oneLine(name)).trim()].slice(0, MAX_LENGTH).join("");
