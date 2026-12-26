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
