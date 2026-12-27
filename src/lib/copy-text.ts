interface CopyTextOptions {
  html?: string;
  fallbackOnError?: boolean;
}

/** Copies text and optional HTML from a user gesture, including on plain HTTP. */
export async function copyText(text: string, { html, fallbackOnError = true }: CopyTextOptions = {}): Promise<void> {
  const clipboard = navigator.clipboard;
  const canWrite = html === undefined
    ? typeof clipboard?.writeText === "function"
    : typeof clipboard?.write === "function" && typeof ClipboardItem !== "undefined";

  if (canWrite) {
    try {
      if (html === undefined) {
        await clipboard.writeText(text);
      } else {
        await clipboard.write([new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        })]);
      }
      return;
    } catch (error) {
      if (!fallbackOnError) throw error;
    }
  }

  if (!copySelection(text, html)) throw new Error("The text could not be copied");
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
