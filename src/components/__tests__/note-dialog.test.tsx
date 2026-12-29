// @vitest-environment jsdom

import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { NoteDialogContent } from "@/components/ui/note-dialog";
import { Textarea } from "@/components/ui/textarea";

function Example({ disabled = false }: { disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button>Open</Button></DialogTrigger>
      <NoteDialogContent
        confirmRef={confirmRef}
        footer={<Button ref={confirmRef} disabled={disabled}>Confirm</Button>}
      >
        <DialogTitle>Note dialog</DialogTitle>
        <DialogDescription>Optional context for the action</DialogDescription>
        <Textarea aria-label="Context" />
      </NoteDialogContent>
    </Dialog>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("preserves the title, description, first Tab, focus trap and Escape", async () => {
  const user = userEvent.setup();
  render(<Example disabled />);
  const trigger = screen.getByRole("button", { name: "Open" });
  await user.click(trigger);
  const dialog = screen.getByRole("dialog", {
    name: "Note dialog",
    description: "Optional context for the action",
  });
  expect(document.activeElement).toBe(dialog);
  const textbox = within(dialog).getByRole("textbox");
  await user.tab();
  expect(document.activeElement).toBe(textbox);
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close" }));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

it("guards the opening activation at each mount and preserves editing keys", () => {
  render(<Example />);
  const trigger = screen.getByRole("button", { name: "Open" });
  for (const key of ["Enter", " "]) {
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Confirm" });
    const textbox = within(dialog).getByRole("textbox");
    expect(document.activeElement).toBe(confirm);
    expect(fireEvent.keyDown(textbox, { key: "Enter", repeat: true })).toBe(true);
    expect(fireEvent.keyUp(textbox, { key: "Enter" })).toBe(true);
    expect(fireEvent.keyDown(confirm, { key, repeat: true })).toBe(false);
    fireEvent.keyDown(confirm, { key: "ArrowDown" });
    const otherKey = key === "Enter" ? " " : "Enter";
    expect(fireEvent.keyDown(confirm, { key: otherKey })).toBe(true);
    expect(fireEvent.keyDown(confirm, { key, repeat: true })).toBe(false);
    expect(fireEvent.keyUp(confirm, { key })).toBe(false);
    expect(fireEvent.keyUp(confirm, { key: otherKey })).toBe(true);
    expect(fireEvent.keyDown(confirm, { key: "Enter" })).toBe(true);
    expect(fireEvent.keyUp(confirm, { key: "Enter" })).toBe(true);
    fireEvent.keyDown(confirm, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  }
});

it("tracks viewport resize and scroll only while open, and falls back when zoomed", async () => {
  const viewport = Object.assign(new EventTarget(), {
    height: 844,
    offsetTop: 0,
    scale: 1,
  });
  const add = vi.spyOn(viewport, "addEventListener");
  const remove = vi.spyOn(viewport, "removeEventListener");
  vi.stubGlobal("visualViewport", viewport);
  render(<Example />);
  expect(add).not.toHaveBeenCalled();

  for (let opening = 1; opening <= 2; opening++) {
    Object.assign(viewport, { height: 844, offsetTop: 0, scale: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.style.getPropertyValue("--visible-height")).toBe("844px");
    expect(add).toHaveBeenCalledTimes(opening * 2);
    const textbox = within(dialog).getByRole("textbox");
    const scrollIntoView = vi.fn();
    Object.assign(textbox, { scrollIntoView });
    act(() => textbox.focus());

    Object.assign(viewport, { height: 400, offsetTop: 45 });
    act(() => {
      viewport.dispatchEvent(new Event("resize"));
      viewport.dispatchEvent(new Event("scroll"));
    });
    await waitFor(() => expect(dialog.style.getPropertyValue("--visible-height")).toBe("400px"));
    expect(dialog.style.getPropertyValue("--visible-top")).toBe("45px");
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

    viewport.scale = 2;
    act(() => viewport.dispatchEvent(new Event("resize")));
    await waitFor(() => expect(dialog.style.getPropertyValue("--visible-height")).toBe(""));
    expect(dialog.style.getPropertyValue("--visible-top")).toBe("");
    fireEvent.keyDown(textbox, { key: "Escape" });
    expect(remove).toHaveBeenCalledTimes(opening * 2);
  }
});

it("reveals the caret in both scroll areas when the keyboard leaves a shorter body", async () => {
  const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 });
  vi.stubGlobal("visualViewport", viewport);
  render(<Example />);
  fireEvent.click(screen.getByRole("button", { name: "Open" }));

  const textbox = screen.getByRole<HTMLTextAreaElement>("textbox");
  const area = textbox.parentElement!.parentElement!;
  const range = document.createRange();
  Object.assign(range, { getBoundingClientRect: () => new DOMRect(0, 945, 0, 24) });
  vi.spyOn(document, "createRange").mockReturnValue(range);
  Object.assign(textbox.style, { lineHeight: "24px", padding: "8px" });
  Object.defineProperties(textbox, {
    clientHeight: { value: 80 },
    clientTop: { value: 1 },
    scrollHeight: { value: 976 },
    getBoundingClientRect: { value: () => new DOMRect(0, 40, 300, 82) },
    scrollIntoView: { value: vi.fn() },
  });
  Object.defineProperty(area, "getBoundingClientRect", { value: () => new DOMRect(0, 42, 300, 36) });
  textbox.scrollTop = 880;
  act(() => textbox.focus());

  viewport.height = 130;
  act(() => viewport.dispatchEvent(new Event("resize")));
  await waitFor(() => expect(textbox.scrollTop).toBe(897));
  expect(area.scrollTop).toBe(35);
});

it("opens without VisualViewport and scrolls the body from the footer", () => {
  vi.stubGlobal("visualViewport", undefined);
  render(<Example />);
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  const dialog = screen.getByRole("dialog");
  const confirm = within(dialog).getByRole("button", { name: "Confirm" });
  expect(document.activeElement).toBe(confirm);
  expect(dialog.style.getPropertyValue("--visible-height")).toBe("");
  const area = within(dialog).getByRole("textbox").parentElement!.parentElement!;
  const scrollBy = vi.fn();
  Object.defineProperties(area, {
    clientHeight: { value: 300 },
    scrollHeight: { value: 900 },
    scrollBy: { value: scrollBy },
  });
  expect(fireEvent.keyDown(confirm, { key: "ArrowDown" })).toBe(false);
  expect(fireEvent.keyDown(confirm, { key: "PageDown" })).toBe(false);
  expect(scrollBy.mock.calls).toEqual([[{ top: 40 }], [{ top: 300 }]]);
});
