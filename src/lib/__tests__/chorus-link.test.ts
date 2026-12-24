import { describe, expect, it } from "vitest";
import { chorusPath, httpOrigin, isAppPage } from "@/lib/chorus-link";

const currentUrl = "http://aluminum-falcon:8637/projects/p1/tasks?panel=t1";
const publicOrigin = "https://chorus.example.test";
const path = (href: string | undefined, origin: string | undefined = publicOrigin) =>
  chorusPath(href, { currentUrl, publicOrigin: origin });

describe("chorusPath", () => {
  it.each([
    ["/projects/p2?tab=a#top", "/projects/p2?tab=a#top"],
    ["documents/d1", "/projects/p1/documents/d1"],
    ["http://aluminum-falcon:8637/projects/p2", "/projects/p2"],
    ["HTTP://ALUMINUM-FALCON:8637/projects/p2", "/projects/p2"],
    ["https://chorus.example.test/projects/p2?x=1#y", "/projects/p2?x=1#y"],
    ["https://chorus.example.test", "/"],
    ["?panel=t2", "/projects/p1/tasks?panel=t2"],
    ["/api/references/r1", "/api/references/r1"],
  ])("accepts %s", (href, expected) => expect(path(href)).toBe(expected));

  it("keeps a bare section link on the current page", () => {
    expect(path("#notes")).toBe("/projects/p1/tasks?panel=t1#notes");
  });

  it.each([
    "//other.example",
    "//other.example/projects/p2",
    "/\\other.example",
    "\\\\other.example",
    "http://aluminum-falcon.other.example:8637/projects/p2",
    "http://aluminum-falcon:8637.other.example/projects/p2",
    "http://aluminum-falcon:8637@other.example/projects/p2",
    "http://aluminum-falcon/projects/p2",
    "https://aluminum-falcon:8637/projects/p2",
    "https://chorus.example.test.other.example/",
    "http://chorus.example.test/projects/p2",
    // Without its origin this path would be read as another host.
    "http://aluminum-falcon:8637//other.example/x",
  ])("treats %s as external", (href) => expect(path(href)).toBeNull());

  it.each(["mailto:a@b.c", "javascript:alert(1)", "data:text/html,x", "ftp://aluminum-falcon:8637/x", "ref:abc",
    "blob:http://aluminum-falcon:8637/x", "streamdown:incomplete-link", "http://", "", "  ", undefined])(
    "never accepts %s", (href) => expect(path(href)).toBeNull());

  it.each([undefined, "", "not an address", "null"])("matches only the current origin when the public address is %s", (origin) => {
    const match = (href: string) => chorusPath(href, { currentUrl, publicOrigin: origin });
    expect(match("https://chorus.example.test/projects/p2")).toBeNull();
    expect(match("http://aluminum-falcon:8637/projects/p2")).toBe("/projects/p2");
    expect(match("/projects/p2")).toBe("/projects/p2");
  });
});

it("httpOrigin accepts only http and https addresses", () => {
  expect(httpOrigin("https://chorus.example.test/base?x")).toBe("https://chorus.example.test");
  for (const value of [undefined, "", "chorus.example.test", "ftp://chorus.example.test"]) {
    expect(httpOrigin(value)).toBeUndefined();
  }
});

it("isAppPage separates pages from API routes and files", () => {
  for (const page of ["/", "/projects/p1?file=a.png#b.c", "/apis", "#notes", "?panel=a.b"]) expect(isAppPage(page)).toBe(true);
  for (const other of ["/api", "/api/references/r1", "/skill/SKILL.md", "/chorus-icon.png?x", "/_next/x"]) expect(isAppPage(other)).toBe(false);
});
