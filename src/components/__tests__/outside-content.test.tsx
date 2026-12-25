// @vitest-environment jsdom
// Text from an agent beside answer buttons: outside links name their host and nothing loads from outside.
// The Markdown parser, sanitizer and renderer are real.
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../messages/en.json";
import { CollapsibleMarkdown } from "@/components/collapsible-markdown";
import { hostOf, OutsideHost } from "@/components/outside-host";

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

describe("OutsideHost", () => {
  it.each([
    ["Pull request", "https://github.com/a/b/pull/1", " (github.com)"],
    ["github.com/a/b", "https://evil.example/x", " (evil.example)"],
    ["https://github.com", "https://github.com.evil.example/", " (github.com.evil.example)"],
    ["https://github.com@evil.example/", "https://github.com@evil.example/", " (evil.example)"],
    ["https://g\u0456thub.com/", "https://g\u0456thub.com/", " (xn--gthub-n2e.com)"],
    ["Local", "http://localhost:3000/x", " (localhost:3000)"],
    ["https://github.com/a", "https://github.com/a", null],
    ["www.example.com", "http://www.example.com", null],
    ["Mail", "mailto:a@example.com", null],
    ["Broken", "http://", null],
  ])("%s -> %s", (label, url, expected) => {
    render(<OutsideHost url={url} label={label} />);
    expect(screen.queryByTestId("outside-host")?.textContent ?? null).toBe(expected);
  });

  it("has no host for anything but http and https", () => {
    expect(["javascript:alert(1)", "data:text/html,x", undefined].map(hostOf)).toEqual(["", "", ""]);
  });
});

describe("guarded Markdown links", () => {
  it("names the host of each link that leaves Chorus, and of none that stays", () => {
    show("[Pull request](https://github.com/a/b) and [**bold**](https://evil.example/x), [a task](/projects/p/tasks/t), https://example.com/y");
    expect(hosts()).toEqual([" (github.com)", " (evil.example)"]);
  });

  it("covers a link written as HTML", () => {
    show('<a href="https://one.example/">one</a>');
    expect(hosts()).toEqual([" (one.example)"]);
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
    expect(root.textContent).toContain("Image not loaded (img.example)");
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
    expect(hosts()).toEqual([" (ci.example)"]);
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
