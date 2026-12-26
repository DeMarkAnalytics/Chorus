// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "../copy-text";

const withClipboard = (value: unknown) => Object.defineProperty(navigator, "clipboard", { configurable: true, value });
/** jsdom has no `execCommand`. This one copies like a browser: the listeners first, then the selection. */
const withExecCommand = (works: boolean) => {
  const copied: { selected: string; plain: string | undefined; focus: Element | null }[] = [];
  document.execCommand = vi.fn(() => {
    if (!works) return false;
    const data = new Map<string, string>();
    const event = Object.assign(new Event("copy", { bubbles: true, cancelable: true }), { clipboardData: { setData: (type: string, text: string) => data.set(type, text) } });
    document.body.dispatchEvent(event);
    copied.push({ selected: String(document.getSelection()), plain: data.get("text/plain"), focus: document.activeElement });
    return true;
  });
  return copied;
};

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(document, "execCommand");
  document.body.innerHTML = "";
});

describe("copyText", () => {
  it("uses the clipboard where the browser has one", async () => {
    const writeText = vi.fn(async () => {});
    withClipboard({ writeText });
    const copied = withExecCommand(true);
    await copyText("idea/a");
    expect(writeText).toHaveBeenCalledExactlyOnceWith("idea/a");
    expect(copied).toEqual([]);
  });

  it("writes both native clipboard formats before reporting success", async () => {
    class ClipboardItemStub {
      constructor(readonly formats: Record<string, Blob>) {}
    }
    vi.stubGlobal("ClipboardItem", ClipboardItemStub);

    let finishWrite!: () => void;
    const write = vi.fn((_items: ClipboardItemStub[]) => new Promise<void>((resolve) => {
      finishWrite = resolve;
    }));
    withClipboard({ write });
    const fallback = withExecCommand(true);
    const plain = "Item,Count\nAlpha,42";
    const html = "<table><tr><td>Alpha</td><td>42</td></tr></table>";
    const completed = vi.fn();
    const result = copyText(plain, { html, fallbackOnError: false }).then(completed);

    expect(write).toHaveBeenCalledTimes(1);
    const [items] = write.mock.calls[0];
    expect(items).toHaveLength(1);
    const { formats } = items[0];
    expect(Object.keys(formats)).toEqual(["text/plain", "text/html"]);

    for (const [type, text] of [["text/plain", plain], ["text/html", html]]) {
      const blob = formats[type];
      expect(blob.type).toBe(type);
      const contents = await new Promise<string | ArrayBuffer | null>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsText(blob);
      });
      expect(contents).toBe(text);
    }

    expect(completed).not.toHaveBeenCalled();
    finishWrite();
    await result;
    expect(completed).toHaveBeenCalledTimes(1);
    expect(fallback).toEqual([]);
  });

  it.each([["has none", undefined], ["refuses", { writeText: async () => { throw new Error("denied"); } }]])("copies a selection where the browser %s, and keeps the focus", async (_name, clipboard) => {
    withClipboard(clipboard);
    const copied = withExecCommand(true);
    document.body.innerHTML = "<button>Copy</button>";
    const button = document.querySelector("button")!;
    button.focus();
    await copyText("idea/a  b");
    expect(copied).toEqual([{ selected: "idea/a  b", plain: "idea/a  b", focus: button }]);
    // Nothing stays behind: no element, no selection, and a later copy is the person's own.
    expect(document.body.innerHTML).toBe("<button>Copy</button>");
    expect(String(document.getSelection())).toBe("");
    const later = new Event("copy", { cancelable: true, bubbles: true });
    document.body.dispatchEvent(later);
    expect(later.defaultPrevented).toBe(false);
  });

  it("throws when nothing was copied", async () => {
    withClipboard(undefined);
    withExecCommand(false);
    await expect(copyText("idea/a")).rejects.toThrow("could not be copied");
    expect(document.body.innerHTML).toBe("");
  });
});
