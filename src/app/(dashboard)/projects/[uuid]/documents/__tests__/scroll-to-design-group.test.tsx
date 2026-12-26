// @vitest-environment jsdom
// The address of a design card names a group (`#designs-…`). After a reload, or when that address is opened directly,
// the page scrolls there itself, because the dashboard draws its content after the browser has looked for the group.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

const scrolled = vi.fn<(id: string) => void>();
// Each test is a browser page that has just loaded.
const load = async () => (await import("../scroll-to-design-group")).ScrollToDesignGroup;
const groups = (Scroll: React.ComponentType) => (
  <>
    <Scroll />
    <section id="designs-proposal-p1" />
    <section id="designs-document-d1" />
    <section id="notes" />
  </>
);

beforeEach(() => {
  vi.resetModules();
  scrolled.mockClear();
  // jsdom has no layout, so it has no scrollIntoView.
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled(this.id); };
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("ScrollToDesignGroup", () => {
  it("scrolls to the group in the address when the page has just loaded", async () => {
    window.history.replaceState(null, "", "/projects/p/documents?type=design#designs-document-d1");
    render(groups(await load()));
    expect(scrolled.mock.calls).toEqual([["designs-document-d1"]]);
  });

  it("does nothing without a group in the address, or for a group that is not on the page", async () => {
    render(groups(await load()));
    expect(scrolled).not.toHaveBeenCalled();
    cleanup();

    vi.resetModules();
    window.history.replaceState(null, "", "/projects/p/documents?type=design#designs-proposal-gone");
    render(groups(await load()));
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("ignores an address it can't read, such as a mistyped \"%\"", async () => {
    for (const hash of ["#%", "#designs-proposal-%E0%A4%A", "#50%"]) {
      vi.resetModules();
      window.history.replaceState(null, "", `/projects/p/documents?type=design${hash}`);
      const Scroll = await load();
      expect(() => render(groups(Scroll))).not.toThrow();
      cleanup();
    }
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("leaves another kind of anchor to the browser", async () => {
    window.history.replaceState(null, "", "/projects/p/documents?type=design#notes");
    render(groups(await load()));
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("scrolls once: a later list, as after \"Retry\", keeps the reader's place", async () => {
    const Scroll = await load();
    window.history.replaceState(null, "", "/projects/p/documents?type=design#designs-proposal-p1");
    render(groups(Scroll));
    cleanup();
    window.history.replaceState(null, "", "/projects/p/documents?type=design#designs-document-d1");
    render(groups(Scroll));
    expect(scrolled.mock.calls).toEqual([["designs-proposal-p1"]]);
  });

  it("does not scroll later to a group when the first list had none in its address", async () => {
    const Scroll = await load();
    render(groups(Scroll));
    cleanup();
    window.history.replaceState(null, "", "/projects/p/documents?type=design#designs-document-d1");
    render(groups(Scroll));
    expect(scrolled).not.toHaveBeenCalled();
  });
});
