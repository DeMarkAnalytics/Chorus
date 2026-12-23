// What an edit form saves: only the fields the user changed. With a changed title, text or set of criteria
// the form also sends the value it loaded, and the server refuses the change if someone else changed that
// value in the meantime.

/** The text to save, or undefined when the user left it as loaded. Whitespace around a text is not a change. */
export function changedText(loaded: string | null | undefined, typed: string): string | null | undefined {
  const text = typed.trim();
  return text === (loaded ?? "").trim() ? undefined : text || null;
}

/** What an idea edit form sends: the changed title and text, each with the value the form loaded. */
export function ideaEdit(loaded: { title: string; content: string | null }, typedTitle: string, typedContent: string) {
  const title = typedTitle.trim();
  const content = changedText(loaded.content, typedContent);
  const titleChanged = title !== loaded.title;
  if (!titleChanged && content === undefined) return {};
  return {
    ...(titleChanged && { title }),
    ...(content !== undefined && { content }),
    loaded: {
      ...(titleChanged && { title: loaded.title }),
      // A missing text is sent as null, so that it is still compared.
      ...(content !== undefined && { content: loaded.content ?? null }),
    },
  };
}

/** Whether a save was refused because the item changed after the form loaded it. */
export function isChangedSinceLoaded(result: object): boolean {
  return "reason" in result && result.reason === "changedSinceLoaded";
}
