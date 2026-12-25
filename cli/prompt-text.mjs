// Helpers for text that people and agents wrote, before it goes into a prompt.

const LINE_BREAKS = /[\n\v\f\r\u0085\u2028\u2029]+/g;

/** Keep the text on one line, so it cannot add lines to the prompt. */
export const oneLine = (value) => `${value}`.replace(LINE_BREAKS, " ");

/** Quote every line, for text whose line breaks matter, such as a review note. */
export const quoteLines = (value) => `> ${`${value}`.replace(LINE_BREAKS, "\n> ")}`;
