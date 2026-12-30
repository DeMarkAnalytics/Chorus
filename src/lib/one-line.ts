/** Text to quote on one line of generated content, so that it can't start a line of its own. */
export const oneLine = (value: string): string => value.replace(/[\r\n\u2028\u2029]+/g, " ");
