// @vitest-environment jsdom
// Text from an agent beside answer buttons: outside links name their host and nothing loads from outside.
// The Markdown parser, sanitizer and renderer are real.
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../messages/en.json";
import { CollapsibleMarkdown } from "@/components/collapsible-markdown";
import { hostOf, WithOutsideHost } from "@/components/outside-host";

vi.mock("next/link", () => import("@/__test-utils__/next-link"));

const wrapper = ({ children }: { children: ReactNode }) => (
  <NextIntlClientProvider locale="en" messages={en}>{children}</NextIntlClientProvider>
);
const show = (text: string, guardOutside = true) =>
  render(<CollapsibleMarkdown content={text} guardOutside={guardOutside} />, { wrapper }).container;
const hosts = () => screen.queryAllByTestId("outside-host").map((host) => host.textContent);
/** Every address the browser would request to draw this. */
const loads = (root: ParentNode) =>
  [...root.querySelectorAll("[src], [srcset], [poster], image, use")].map((node) => node.getAttribute("src") ?? node.getAttribute("srcset") ?? node.outerHTML);

beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("WithOutsideHost", () => {
  it.each([
    ["Pull request", "https://github.com/a/b/pull/1", "(github.com) "],
    ["github.com/a/b", "https://evil.example/x", "(evil.example) "],
    ["https://github.com", "https://github.com.evil.example/", "(github.com.evil.example) "],
    ["https://github.com@evil.example/", "https://github.com@evil.example/", "(evil.example) "],
    ["https://g\u0456thub.com/", "https://g\u0456thub.com/", "(xn--gthub-n2e.com) "],
    ["Local", "http://localhost:3000/x", "(localhost:3000) "],
    ["https://github.com/a", "https://github.com/a", "(github.com) "],
    ["www.example.com", "http://www.example.com", "(www.example.com) "],
    ["github.com/a", "//evil.example/x", "(evil.example) "],
    ["github.com/a", "irc://evil.example/x", "(evil.example) "],
    ["Mail", "mailto:a@example.com", null],
    ["Broken", "http://", null],
  ])("%s -> %s", (label, url, expected) => {
    render(<WithOutsideHost url={url}>{label}</WithOutsideHost>);
    expect(screen.queryByTestId("outside-host")?.textContent ?? null).toBe(expected);
  });

  it("shows the end of a long host, and keeps the label apart from the text around it", () => {
    const { container } = render(<WithOutsideHost url={`https://github.com.${"a".repeat(60)}.evil.example/`}>x</WithOutsideHost>);
    expect(container.textContent).toMatch(/^\(…a+\.evil\.example\) x$/);
    expect(container.querySelector(":scope > bdi > bdi")?.textContent).toBe("x");
  });

  it("has no host for an address without one", () => {
    expect(["javascript:alert(1)", "data:text/html,x", undefined].map(hostOf)).toEqual(["", "", ""]);
  });
});

describe("guarded Markdown links", () => {
  it("names the host of each link that leaves Chorus, and of none that stays", () => {
    show("[Pull request](https://github.com/a/b) and [**bold**](https://evil.example/x), [a task](/projects/p/tasks/t), https://example.com/y");
    expect(hosts()).toEqual(["(github.com) ", "(evil.example) ", "(example.com) "]);
  });

  it("covers a link written as HTML", () => {
    show('<a href="https://one.example/">one</a>');
    expect(hosts()).toEqual(["(one.example) "]);
  });

  it.each(["/.//evil.example/x", ".//evil.example/x"])("names the host of %s, which leaves Chorus without a scheme", (url) => {
    show(`[github.com/a](${url})`);
    expect(hosts()).toEqual(["(evil.example) "]);
  });

  it("puts the host before the label, so the edge of the collapsed box cannot hide only the host", () => {
    const root = show("See [github.com/a](https://evil.example/x).");
    expect(root.textContent?.trim()).toBe("See (evil.example) github.com/a.");
  });

  it("keeps the host and its label together, at the top of the line", () => {
    const root = show('<p dir="rtl"><a href="https://evil.example/x">github.com/a</a> <a href="https://github.com/">x</a></p>');
    const pairs = [...root.querySelectorAll("bdi[dir=ltr]")];
    expect(pairs.map((pair) => pair.textContent)).toEqual(["(evil.example) github.com/a", "(github.com) x"]);
    for (const pair of pairs) {
      expect(pair.className).toMatch(/^inline-block max-w-full align-top .*\[data-streamdown=link\]\]:align-top$/);
      expect(pair.querySelector("[data-testid=outside-host]")?.className).toContain("align-top");
    }
  });

  describe("citations", () => {
    const REF = "11111111-1111-4111-8111-111111111111";
    const cite = (url: string, guardOutside = true) => {
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, data: { uuid: REF, type: "url", title: "T", url, notes: null } })));
      return show(`[github.com](ref:${REF})`, guardOutside);
    };
    const ready = (root: ParentNode) => waitFor(() => expect(root.querySelector("[data-citation-state=ready]")).not.toBeNull());

    it("names the host of the page a citation opens", async () => {
      const root = cite("https://evil.example/x");
      await ready(root);
      expect(hosts()).toEqual(["(evil.example) "]);
      expect(root.querySelector("[data-citation-state]")?.closest("bdi")).not.toBeNull();
    });

    it("names none for a citation of a Chorus page, or in other text", async () => {
      await ready(cite(`${window.location.origin}/projects/p`));
      expect(hosts()).toEqual([]);
      cleanup();
      const plain = cite("https://evil.example/x", false);
      await ready(plain);
      expect(hosts()).toEqual([]);
      expect(plain.querySelector("bdi")).toBeNull();
    });
  });

  it("changes nothing for other text", () => {
    const root = show("[Pull request](https://github.com/a/b) ![shot](https://img.example/a.png)", false);
    expect(hosts()).toEqual([]);
    expect(loads(root)).toEqual(["https://img.example/a.png"]);
  });
});

describe("guarded Markdown images", () => {
  it.each([
    ["Markdown", "![A chart](https://img.example/a.png)"],
    ["HTML", '<img src="https://img.example/a.png" alt="A chart">'],
  ])("draws an outside image as a link that names it and its host (%s)", (_name, text) => {
    const root = show(text);
    expect(loads(root)).toEqual([]);
    expect(root.textContent).toContain("Image not loaded: A chart");
  });

  it("names the host of an image and works without a description", () => {
    const root = show("![](https://img.example/a.png)");
    expect(root.textContent).toContain("(img.example) Image not loaded");
    expect(loads(root)).toEqual([]);
  });

  it("drops the outside sources of a <picture>", () => {
    const root = show('<picture><source srcset="https://img.example/wide.png"><img src="/shots/a.png" alt="Own"></picture>');
    expect(loads(root)).toEqual(["/shots/a.png"]);
  });

  it("keeps one link when the image is inside a link", () => {
    const root = show("[![Build](https://img.example/badge.svg)](https://ci.example/run)");
    expect(loads(root)).toEqual([]);
    expect(root.querySelectorAll("[data-streamdown=link]")).toHaveLength(1);
    expect(hosts()).toEqual(["(ci.example) "]);
  });

  it("keeps a link to a Chorus page around an outside image as the only link", () => {
    const root = show("[![Build](https://img.example/badge.svg)](/projects/p/tasks/t)");
    expect(loads(root)).toEqual([]);
    expect(root.querySelectorAll("a, button")).toHaveLength(1);
    expect(root.querySelector("a")?.textContent).toBe("Image not loaded: Build");
  });

  it("still draws an image from this server, and makes an address without a scheme one of its own", () => {
    expect(loads(show("![Own](/shots/a.png)"))).toEqual(["/shots/a.png"]);
    cleanup();
    expect(loads(show("![Other](//img.example/a.png)"))).toEqual(["/a.png"]);
  });

  it("keeps a diagram as its source, because a diagram can load images", () => {
    const root = show('```mermaid\nflowchart LR\n  A@{ img: "https://img.example/a.png" }\n```');
    expect(root.querySelector("[data-streamdown=mermaid-block]")).toBeNull();
    expect(root.querySelector("[data-streamdown=code-block]")).not.toBeNull();
  });
});
