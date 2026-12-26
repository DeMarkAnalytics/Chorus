/** Copies a text, also on a plain http address, where browsers have no `navigator.clipboard`. Call it from a click. Throws when nothing was copied. */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    if (!copySelection(text)) throw new Error("The text could not be copied");
  }
}

// Selects without moving the focus: a dialog that keeps the focus inside would take it back before the copy.
function copySelection(text: string): boolean {
  const span = document.createElement("span");
  span.textContent = text;
  span.style.cssText = "position:fixed;top:0;opacity:0;white-space:pre;user-select:text;-webkit-user-select:text";
  const plainTextOnly = (event: ClipboardEvent) => {
    event.clipboardData?.setData("text/plain", text);
    event.preventDefault();
  };
  document.body.append(span);
  const selection = document.getSelection();
  try {
    selection?.selectAllChildren(span);
    document.addEventListener("copy", plainTextOnly, { once: true, capture: true });
    return document.execCommand("copy");
  } finally {
    document.removeEventListener("copy", plainTextOnly, { capture: true });
    selection?.removeAllRanges();
    span.remove();
  }
}
