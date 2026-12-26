// Helpers for text that people and agents wrote, before it goes into a prompt.

const LINE_BREAKS = /[\n\v\f\r\u0085\u2028\u2029]+/g;

/** Keep the text on one line, so it cannot add lines to the prompt. */
export const oneLine = (value) => `${value}`.replace(LINE_BREAKS, " ");

// Everything but the visible ASCII characters without the backtick. A branch name, a repository and an address are made of those:
// no white space, no control character, and no character outside ASCII, which can be invisible.
const NOT_CODE_TEXT = /[^\x21-\x5f\x61-\x7e]/;

/**
 * A branch name, a repository or an address, for a code span in a prompt. The text ends at the first character that none of
 * them has. A value that someone recorded can then add no line and no sentence to the prompt, and it cannot end the span.
 * "" when nothing is left, and for a value that is no text.
 */
export const codeText = (value) => (typeof value === "string" ? value : "").split(NOT_CODE_TEXT, 1)[0];

/** Quote every line, for text whose line breaks matter, such as a review note. */
export const quoteLines = (value) => `> ${`${value}`.replace(LINE_BREAKS, "\n> ")}`;

/**
 * The approver's note from a `proposal_approved` message (`Proposal "<title>" has been approved. Note: <note>`),
 * or null. The title is skipped, because it can contain "Note: " itself.
 */
export function approvalNote(message, title) {
  const text = typeof message === "string" ? message : "";
  const subject = `Proposal "${title}"`;
  const at = text.indexOf("Note: ", text.startsWith(subject) ? subject.length : 0);
  return at < 0 ? null : text.slice(at + "Note: ".length);
}
