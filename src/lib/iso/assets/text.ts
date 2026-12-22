const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

/** First `max` grapheme clusters of `text`, so an emoji sequence is never cut in half. */
export function clipGraphemes(text: string, max: number): string {
  const parts = segmenter ? Array.from(segmenter.segment(text), (s) => s.segment) : Array.from(text);
  return parts.length > max ? parts.slice(0, max).join("") : text;
}
