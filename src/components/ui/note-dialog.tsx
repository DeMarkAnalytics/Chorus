"use client";

import { useLayoutEffect, useRef, type ComponentProps, type ReactNode, type RefObject } from "react";
import { DialogContent, DialogFooter } from "@/components/ui/dialog";
import { useVisibleViewport } from "@/hooks/use-visible-viewport";
import { cn } from "@/lib/utils";

type NoteDialogContentProps = Omit<ComponentProps<typeof DialogContent>, "onOpenAutoFocus" | "ref"> & {
  confirmRef: RefObject<HTMLButtonElement | null>;
  footer: ReactNode;
};

export function NoteDialogContent({ children, className, confirmRef, footer, ...props }: NoteDialogContentProps) {
  const contentRef = useRef<HTMLDivElement>(null);

  return (
    <DialogContent
      {...props}
      ref={contentRef}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        const confirm = confirmRef.current;
        const target = confirm && !confirm.disabled ? confirm : contentRef.current;
        target?.focus({ preventScroll: true });
      }}
      className={cn(
        "flex max-h-[calc(var(--visible-height,100dvh)-2rem)] flex-col gap-0 overflow-hidden p-0 transition-none",
        "top-[calc(var(--visible-top,0px)+var(--visible-height,100dvh)/2)]",
        "[&>[data-slot=dialog-close]]:bg-background! [&>[data-slot=dialog-close]]:opacity-100",
        "[&>[data-slot=dialog-close]>svg]:opacity-70 [&>[data-slot=dialog-close]:hover>svg]:opacity-100",
        className,
      )}
    >
      <NoteDialogBody footer={footer}>{children}</NoteDialogBody>
    </DialogContent>
  );
}

// Resizing a field-sizing textarea can clip its caret without changing scrollTop.
function revealTextareaCaret(textarea: HTMLTextAreaElement) {
  if (textarea.scrollHeight <= textarea.clientHeight) return;

  const computed = getComputedStyle(textarea);
  const mirror = document.createElement("div");
  Object.assign(mirror.style, {
    position: "fixed",
    top: "0",
    left: "0",
    visibility: "hidden",
    pointerEvents: "none",
    boxSizing: "border-box",
    width: `${textarea.clientWidth}px`,
    padding: computed.padding,
    font: computed.font,
    letterSpacing: computed.letterSpacing,
    textIndent: computed.textIndent,
    textTransform: computed.textTransform,
    direction: computed.direction,
    tabSize: computed.tabSize,
    whiteSpace: computed.whiteSpace,
    overflowWrap: computed.overflowWrap,
    wordBreak: computed.wordBreak,
  });
  // Keep the last row measurable when the value ends in a line break.
  const text = document.createTextNode(textarea.value + "\u200b");
  mirror.append(text);
  textarea.after(mirror);

  const caret = document.createRange();
  caret.setStart(text, textarea.selectionDirection === "backward" ? textarea.selectionStart : textarea.selectionEnd);
  caret.collapse(true);
  const lineTop = caret.getBoundingClientRect().top - mirror.getBoundingClientRect().top;
  mirror.remove();

  const lineBottom = lineTop + parseFloat(computed.lineHeight);
  const bottom = textarea.scrollTop + textarea.clientHeight - parseFloat(computed.paddingBottom);
  if (lineBottom > bottom) textarea.scrollTop += lineBottom - bottom;
  else if (lineTop < textarea.scrollTop) textarea.scrollTop = lineTop;
}

// Radix mounts this body for each opening, even when the parent dialog stays mounted.
function NoteDialogBody({ children, footer }: { children: ReactNode; footer: ReactNode }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const visible = useVisibleViewport();
  const height = visible?.height;
  const top = visible?.top;

  useLayoutEffect(() => {
    const content = scrollRef.current?.parentElement;
    if (!content) return;
    if (top === undefined) content.style.removeProperty("--visible-top");
    else content.style.setProperty("--visible-top", `${top}px`);
  }, [top]);

  useLayoutEffect(() => {
    const area = scrollRef.current;
    if (!area) return;
    const content = area.parentElement;
    if (!content) return;

    if (height === undefined) content.style.removeProperty("--visible-height");
    else content.style.setProperty("--visible-height", `${height}px`);

    const active = document.activeElement;
    if (active instanceof HTMLTextAreaElement && area.contains(active)) {
      active.scrollIntoView({ block: "nearest" });
      revealTextareaCaret(active);
    }
  }, [height]);

  useLayoutEffect(() => {
    const area = scrollRef.current;
    if (!area) return;
    const content = area.parentElement;
    if (!content) return;

    let fresh = false;
    function guardOpeningKey(event: KeyboardEvent) {
      if (event.type === "keydown" && !event.repeat) fresh = true;
      const target = event.target;
      if (target instanceof HTMLElement && (target.matches("textarea, input") || target.isContentEditable)) return;

      if (!fresh && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
      }
    }

    const scrollOnKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      // Inside the body, let the browser scroll and let text controls move the caret.
      if (event.target instanceof Node && area.contains(event.target)) return;
      if (area.scrollHeight <= area.clientHeight) return;

      const distance = {
        ArrowUp: -40,
        ArrowDown: 40,
        PageUp: -area.clientHeight,
        PageDown: area.clientHeight,
      }[event.key];
      if (typeof distance !== "number") return;
      event.preventDefault();
      area.scrollBy({ top: distance });
    };

    content.addEventListener("keydown", guardOpeningKey, true);
    content.addEventListener("keyup", guardOpeningKey, true);
    content.addEventListener("keydown", scrollOnKey);
    return () => {
      content.removeEventListener("keydown", guardOpeningKey, true);
      content.removeEventListener("keyup", guardOpeningKey, true);
      content.removeEventListener("keydown", scrollOnKey);
    };
  }, []);

  return (
    <>
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 px-6 pt-6 pb-4 [&_textarea]:max-h-[max(80px,calc(var(--visible-height,100dvh)-14rem))] [&_textarea]:overflow-y-auto">
          {children}
        </div>
      </div>
      <DialogFooter className="shrink-0 px-6 pb-6">{footer}</DialogFooter>
    </>
  );
}
