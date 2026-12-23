// What an edit form saves: only the fields the user changed. The form also sends the values it loaded,
// and the server refuses a change to a value that someone else changed in the meantime.

/** The text to save, or undefined when the user left it as loaded. Whitespace around a text is not a change. */
export function changedText(loaded: string | null | undefined, typed: string): string | null | undefined {
  const text = typed.trim();
  return text === (loaded ?? "").trim() ? undefined : text || null;
}

/** Whether a save was refused because the item changed after the form loaded it. */
export function isChangedSinceLoaded(result: object): boolean {
  return "reason" in result && result.reason === "changedSinceLoaded";
}
