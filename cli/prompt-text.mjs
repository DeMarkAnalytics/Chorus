// Helpers for text that people and agents wrote, before it goes into a prompt.

const LINE_BREAKS = /[\n\v\f\r\u0085\u2028\u2029]+/g;

/** Keep the text on one line, so it cannot add lines to the prompt. */
export const oneLine = (value) => `${value}`.replace(LINE_BREAKS, " ");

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
