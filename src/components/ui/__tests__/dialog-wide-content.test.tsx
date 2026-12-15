// @vitest-environment jsdom
//
// Wide-content containment for the shared dialogs. jsdom does no layout, so these
// pin the class contract: a shrinkable grid track, break-anywhere wrapping, `pre`
// scrolling, close-control clearance, and unchanged widths.

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  ScrollableDialog,
  ScrollableDialogTitle,
} from "@/components/ui/scrollable-dialog";

const CONTAINMENT = [
  "grid-cols-[minmax(0,1fr)]",
  "wrap-anywhere",
  "[&_pre]:overflow-x-auto",
  "[&_pre]:max-w-full",
];

function slot(name: string): HTMLElement {
  const el = document.querySelector(`[data-slot="${name}"]`);
  if (!el) throw new Error(`${name} not rendered`);
  return el as HTMLElement;
}

function classes(el: HTMLElement): string[] {
  return el.className.split(/\s+/).filter(Boolean);
}

function renderDialog(
  contentProps: Partial<React.ComponentProps<typeof DialogContent>> = {},
) {
  render(
    <Dialog open>
      <DialogContent {...contentProps}>
        <DialogHeader>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Description</DialogDescription>
        </DialogHeader>
        <pre>{"x".repeat(200)}</pre>
        <DialogFooter>
          <button type="button">OK</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>,
  );
}

function renderAlert(
  contentProps: Partial<React.ComponentProps<typeof AlertDialogContent>> = {},
) {
  render(
    <AlertDialog open>
      <AlertDialogContent {...contentProps}>
        <AlertDialogHeader>
          <AlertDialogTitle>Title</AlertDialogTitle>
          <AlertDialogDescription>Description</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <button type="button">OK</button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>,
  );
}

function renderScrollable(
  props: Partial<React.ComponentProps<typeof ScrollableDialog>> = {},
) {
  render(
    <ScrollableDialog
      open
      onOpenChange={() => {}}
      header={<ScrollableDialogTitle>Title</ScrollableDialogTitle>}
      footer={<button type="button">OK</button>}
      {...props}
    >
      <p>body</p>
    </ScrollableDialog>,
  );
}

describe("wide-content containment", () => {
  afterEach(() => cleanup());

  it("DialogContent carries the containment classes", () => {
    renderDialog();
    const c = classes(slot("dialog-content"));
    for (const cls of CONTAINMENT) expect(c).toContain(cls);
  });

  it("AlertDialogContent carries the containment classes", () => {
    renderAlert();
    const c = classes(slot("alert-dialog-content"));
    for (const cls of CONTAINMENT) expect(c).toContain(cls);
  });

  it("ScrollableDialogContent inherits the containment classes and its body has min-w-0", () => {
    renderScrollable();
    const content = slot("dialog-content");
    const c = classes(content);
    for (const cls of CONTAINMENT) expect(c).toContain(cls);
    const body = content.querySelector(":scope > .overflow-y-auto") as HTMLElement;
    expect(classes(body)).toContain("min-w-0");
    expect(classes(body)).toContain("min-h-0");
  });

  it("does not force normal wrapping on pre blocks, so a caller's pre-wrap pre keeps its own wrapping", () => {
    renderDialog();
    expect(classes(slot("dialog-content"))).not.toContain("[&_pre]:wrap-normal");
    cleanup();
    renderAlert();
    expect(classes(slot("alert-dialog-content"))).not.toContain("[&_pre]:wrap-normal");
  });

  it("header and footer text rows can shrink (min-w-0)", () => {
    renderDialog();
    expect(classes(slot("dialog-header"))).toContain("min-w-0");
    expect(classes(slot("dialog-footer"))).toContain("min-w-0");
    cleanup();
    renderAlert();
    expect(classes(slot("alert-dialog-header"))).toContain("min-w-0");
    expect(classes(slot("alert-dialog-footer"))).toContain("min-w-0");
  });
});

describe("close-control clearance", () => {
  afterEach(() => cleanup());

  const CLEARANCE = "[&_[data-slot=dialog-title]]:pr-6";

  it("reserves right padding on the title when the close button is shown", () => {
    renderDialog();
    expect(classes(slot("dialog-content"))).toContain(CLEARANCE);
    expect(slot("dialog-close")).toBeTruthy();
  });

  it("does not reserve it when the close button is hidden", () => {
    renderDialog({ showCloseButton: false });
    expect(classes(slot("dialog-content"))).not.toContain(CLEARANCE);
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
  });

  it("keeps the clearance for ScrollableDialog, whose header overrides padding", () => {
    renderScrollable();
    expect(classes(slot("dialog-content"))).toContain(CLEARANCE);
  });
});

describe("widths are unchanged", () => {
  afterEach(() => cleanup());

  it("DialogContent keeps its default width classes", () => {
    renderDialog();
    const c = classes(slot("dialog-content"));
    for (const cls of ["w-full", "max-w-[calc(100%-2rem)]", "sm:max-w-lg"]) {
      expect(c).toContain(cls);
    }
  });

  it("AlertDialogContent keeps its default and size width classes", () => {
    renderAlert();
    const c = classes(slot("alert-dialog-content"));
    for (const cls of [
      "w-full",
      "max-w-[calc(100%-2rem)]",
      "data-[size=sm]:max-w-xs",
      "data-[size=default]:sm:max-w-lg",
    ]) {
      expect(c).toContain(cls);
    }
  });

  it("a caller max-w-* wins over the default on DialogContent", () => {
    renderDialog({ className: "sm:max-w-[400px]" });
    const c = classes(slot("dialog-content"));
    expect(c).toContain("sm:max-w-[400px]");
    expect(c).not.toContain("sm:max-w-lg");
    expect(c).toContain("max-w-[calc(100%-2rem)]");
  });

  it("a caller max-w-* wins over the default on AlertDialogContent", () => {
    renderAlert({ className: "max-w-[calc(100%-1rem)]" });
    const c = classes(slot("alert-dialog-content"));
    expect(c).toContain("max-w-[calc(100%-1rem)]");
    expect(c).not.toContain("max-w-[calc(100%-2rem)]");
  });

  it("a caller sm:max-w-* on ScrollableDialog still wins", () => {
    renderScrollable({ className: "sm:max-w-[400px]" });
    const c = classes(slot("dialog-content"));
    expect(c).toContain("sm:max-w-[400px]");
    expect(c).not.toContain("sm:max-w-lg");
  });

  it("introduces no width-growth classes", () => {
    renderDialog();
    renderAlert();
    for (const name of ["dialog-content", "alert-dialog-content"]) {
      const joined = classes(slot(name)).join(" ");
      expect(joined).not.toMatch(/(^|\s)(w-(fit|max|auto|screen)|min-w-(?!0)|max-w-(none|screen|\d+xl))/);
      expect(joined).not.toMatch(/vw\]/);
    }
  });
});
