/** Copies a text, also on a plain http address, where browsers have no `navigator.clipboard`. Call it from a click. Throws when nothing was copied. */
export async function copyText(text: string, html?: string): Promise<void> {
  try {
    if (html === undefined) {
      await navigator.clipboard.writeText(text);
    } else {
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      })]);
    }
  } catch {
    if (!copySelection(text, html)) throw new Error("The text could not be copied");
  }
}

// Selects without moving the focus: a dialog that keeps the focus inside would take it back before the copy.
function copySelection(text: string, html?: string): boolean {
  const span = document.createElement("span");
  span.textContent = text;
  span.style.cssText = "position:fixed;top:0;opacity:0;white-space:pre;user-select:text;-webkit-user-select:text";
  let wroteHtml = false;
  const writeClipboardData = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    if (html !== undefined) {
      event.clipboardData.setData("text/html", html);
      wroteHtml = true;
    }
    event.preventDefault();
  };
  document.body.append(span);
  const selection = document.getSelection();
  try {
    selection?.selectAllChildren(span);
    document.addEventListener("copy", writeClipboardData, { once: true, capture: true });
    return document.execCommand("copy") && (html === undefined || wroteHtml);
  } finally {
    document.removeEventListener("copy", writeClipboardData, { capture: true });
    selection?.removeAllRanges();
    span.remove();
  }
}
