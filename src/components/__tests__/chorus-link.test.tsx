// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import React, { useState } from "react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../messages/en.json";

const mocks = vi.hoisted(() => ({ push: vi.fn(), publicOrigin: undefined as string | undefined }));

vi.mock("next/link", () => import("@/__test-utils__/next-link"));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/contexts/auth-context", () => ({ useOptionalAuth: () => ({ publicOrigin: mocks.publicOrigin }) }));
vi.mock("@/lib/streamdown-plugins", () => ({ streamdownPluginsFor: () => ({}), streamdownControls: {} }));

import { linkPush } from "@/__test-utils__/next-link";
import { ChorusLink } from "@/components/chorus-link";
import { MarkdownContent } from "@/components/markdown-content";
import { IdeaReferencesContent } from "@/app/(dashboard)/projects/[uuid]/dashboard/idea-references-panel";
import { LinkWindowProvider, UnsentTextProvider, useUnsentText } from "@/contexts/unsent-text-context";
import { ReferenceTitleLink } from "@/components/reference-title-link";

const text = en.unsentText;
const intl = (children: React.ReactNode) => <NextIntlClientProvider locale="en" messages={en}>{children}</NextIntlClientProvider>;
const app = (children: React.ReactNode) => render(intl(<UnsentTextProvider>{children}</UnsentTextProvider>));

function Box({ label = "box" }: { label?: string }) {
  const [value, setValue] = useState("");
  useUnsentText(value);
  return <>
    <textarea aria-label={label} value={value} onChange={(event) => setValue(event.target.value)} />
    <button onClick={() => setValue("")}>send {label}</button>
  </>;
}
const dialog = () => screen.queryByRole("alertdialog");
const type = (value: string, label = "box") => fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** Whether the page kept the browser's own handling of the click. */
function clickKeepsDefault(element: HTMLElement, init: MouseEventInit) {
  const event = createEvent.click(element, init);
  fireEvent(element, event);
  return !event.defaultPrevented;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.publicOrigin = undefined;
  window.history.replaceState(null, "", "/projects/p1/tasks?panel=t1");
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("ChorusLink", () => {
  it("is a real same-tab link that does not prefetch", () => {
    app(<ChorusLink href="/projects/p2">go</ChorusLink>);
    const link = screen.getByRole("link", { name: "go" });
    expect(link).toHaveAttribute("href", "/projects/p2");
    expect(link).not.toHaveAttribute("target");
    expect(link).toHaveAttribute("data-prefetch", "false");
    fireEvent.click(link);
    expect(linkPush).toHaveBeenCalledExactlyOnceWith("/projects/p2");
  });

  it("works without the provider", () => {
    render(<ChorusLink href="/projects/p2">go</ChorusLink>);
    fireEvent.click(screen.getByRole("link"));
    expect(linkPush).toHaveBeenCalledOnce();
  });

  it("uses a plain link for addresses that are not pages, and asks there too", () => {
    app(<><Box /><ChorusLink href="/api/x">file</ChorusLink></>);
    const link = screen.getByRole("link");
    expect(link).not.toHaveAttribute("data-prefetch");
    expect(link).not.toHaveAttribute("target");
    type("draft");
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      expect(clickKeepsDefault(link, init)).toBe(true);
    }
    expect(dialog()).toBeNull();
    expect(clickKeepsDefault(link, {})).toBe(false);
    expect(dialog()).toBeInTheDocument();
  });
});

describe("unsent text", () => {
  it.each([["empty", ""], ["only spaces", " \n\t "]])("does not ask when the box is %s", (_name, value) => {
    app(<><Box /><ChorusLink href="/projects/p2">go</ChorusLink></>);
    type(value);
    fireEvent.click(screen.getByRole("link"));
    expect(dialog()).toBeNull();
    expect(linkPush).toHaveBeenCalledOnce();
  });

  it("does not ask once the text was sent or its box is gone", () => {
    const view = app(<><Box /><ChorusLink href="/projects/p2">go</ChorusLink></>);
    type("draft");
    fireEvent.click(screen.getByText("send box"));
    fireEvent.click(screen.getByRole("link"));
    expect(linkPush).toHaveBeenCalledTimes(1);
    type("draft");
    view.rerender(intl(<UnsentTextProvider><ChorusLink href="/projects/p2">go</ChorusLink></UnsentTextProvider>));
    fireEvent.click(screen.getByRole("link"));
    expect(dialog()).toBeNull();
    expect(linkPush).toHaveBeenCalledTimes(2);
  });

  it("Stay keeps the text and returns focus to the link", async () => {
    app(<><Box /><ChorusLink href="/projects/p2">go</ChorusLink></>);
    type("draft");
    fireEvent.click(screen.getByRole("link"));
    expect(screen.getByRole("alertdialog", { name: text.title })).toHaveTextContent(text.description);
    await userEvent.click(screen.getByRole("button", { name: text.stay }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(screen.getByLabelText("box")).toHaveValue("draft");
    await waitFor(() => expect(screen.getByRole("link")).toHaveFocus());
    expect(linkPush).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("Open link goes to the page through the router that shows the loading bar", async () => {
    app(<><Box /><ChorusLink href="/projects/p2?x=1#y">go</ChorusLink></>);
    type("draft");
    fireEvent.click(screen.getByRole("link"));
    await userEvent.click(screen.getByRole("button", { name: text.openLink }));
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith("/projects/p2?x=1#y");
    await waitFor(() => expect(dialog()).toBeNull());
  });

  it.each([
    ["only the hash changes", "/projects/p1/tasks?panel=t1#notes", false],
    ["the link is a bare section link", "#notes", false],
    ["only ?panel= changes", "/projects/p1/tasks?panel=t2", true],
    ["only the path changes", "/projects/p1/documents?panel=t1", true],
  ])("when %s", (_name, href, asks) => {
    app(<><Box /><ChorusLink href={href}>go</ChorusLink></>);
    type("draft");
    fireEvent.click(screen.getByRole("link"));
    expect(!!dialog()).toBe(asks);
    expect(linkPush).toHaveBeenCalledTimes(asks ? 0 : 1);
  });

  it("leaves Ctrl, Cmd and Shift clicks to the browser", () => {
    app(<><Box /><ChorusLink href="/projects/p2">go</ChorusLink></>);
    type("draft");
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      expect(clickKeepsDefault(screen.getByRole("link"), init)).toBe(true);
    }
    expect(dialog()).toBeNull();
  });

  it("stops the loading bar for a link drawn before the user typed", () => {
    app(<><Box /><Box label="other" /><ChorusLink href="/projects/p2">go</ChorusLink></>);
    const links = screen.getAllByRole("link");
    links.forEach((link) => expect(link).not.toHaveAttribute("data-prevent-progress"));
    type("draft");
    type("draft", "other");
    links.forEach((link) => expect(link).toHaveAttribute("data-prevent-progress", "true"));
    type("");
    links.forEach((link) => expect(link).toHaveAttribute("data-prevent-progress", "true"));
    type("", "other");
    links.forEach((link) => expect(link).not.toHaveAttribute("data-prevent-progress"));
  });

  it("never starts the loading bar for a file, which may download and leave the page open", () => {
    app(<ChorusLink href="/install.sh">file</ChorusLink>);
    expect(screen.getByRole("link")).toHaveAttribute("data-prevent-progress", "true");
  });
});

describe("links in a window above the page", () => {
  const close = vi.fn();
  const windowed = (href: string) => app(<>
    <Box label="page box" />
    <LinkWindowProvider onLeave={close}><Box label="chat box" /><ChorusLink href={href}>go</ChorusLink></LinkWindowProvider>
  </>);

  it("closes the window when a page opens, also for the current address", () => {
    windowed("/projects/p2");
    fireEvent.click(screen.getByRole("link"));
    expect(close).toHaveBeenCalledOnce();
    cleanup();
    windowed("/projects/p1/tasks?panel=t1");
    fireEvent.click(screen.getByRole("link"));
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("keeps the window for a section link and for a click that opens a new tab", () => {
    windowed("#fn-1");
    type("draft", "chat box");
    fireEvent.click(screen.getByRole("link"));
    cleanup();
    windowed("/projects/p2");
    fireEvent.click(screen.getByRole("link"), { ctrlKey: true });
    expect(close).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  it("asks for chat text even when the address stays the same, and closes only after Open link", async () => {
    windowed("/projects/p1/tasks?panel=t1");
    type("draft", "chat box");
    fireEvent.click(screen.getByRole("link"));
    expect(dialog()).toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: text.openLink }));
    expect(close).toHaveBeenCalledOnce();
  });

  it("asks for text on the page only when the page changes", () => {
    windowed("/projects/p1/tasks?panel=t1");
    type("draft", "page box");
    fireEvent.click(screen.getByRole("link"));
    expect(dialog()).toBeNull();
    cleanup();
    windowed("/projects/p2");
    type("draft", "page box");
    fireEvent.click(screen.getByRole("link"));
    expect(dialog()).toBeInTheDocument();
  });
});

describe("Chorus links in formatted text", () => {
  const markdown = (children: string, props?: Partial<React.ComponentProps<typeof MarkdownContent>>) =>
    intl(<UnsentTextProvider><MarkdownContent {...props}>{children}</MarkdownContent></UnsentTextProvider>);

  it("opens paths, the current address and the public address in the same tab", () => {
    mocks.publicOrigin = "https://chorus.example.test";
    render(markdown(`[a](/projects/a) [b](${window.location.origin}/projects/b) [c](https://chorus.example.test/projects/c) https://chorus.example.test/projects/d`));
    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/projects/a", "/projects/b", "/projects/c", "/projects/d"]);
    links.forEach((link) => expect(link).not.toHaveAttribute("target"));
    fireEvent.click(links[2]);
    expect(linkPush).toHaveBeenCalledExactlyOnceWith("/projects/c");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ignores a target written in raw HTML", () => {
    render(markdown('<a href="/projects/a" target="_blank">raw</a>'));
    expect(screen.getByRole("link", { name: "raw" })).not.toHaveAttribute("target");
  });

  it("points footnote links at their own note and back, also with two texts on the page", () => {
    render(<>{markdown("Claim[^1]\n\n[^1]: Proof one")}{markdown("Claim[^1]\n\n[^1]: Proof two")}</>);
    const target = (link: HTMLElement) => document.getElementById(link.getAttribute("href")!.slice(1));
    const [forward, back, otherForward, otherBack] = screen.getAllByRole("link");
    expect(target(forward)).toHaveTextContent("Proof one");
    expect(target(back)).toBe(forward);
    expect(target(otherForward)).toHaveTextContent("Proof two");
    expect(target(otherBack)).toBe(otherForward);
    expect(forward).not.toHaveAttribute("target");
    expect(back).toHaveAccessibleName("Back to reference 1");
  });

  it("keeps a caller's own link for a Chorus address", () => {
    render(markdown("[own](/projects/a)", { components: { a: ({ children, href }) => <a href={href} data-custom-link>{children}</a> } }));
    expect(screen.getByRole("link", { name: "own" })).toHaveAttribute("data-custom-link");
    expect(screen.getByRole("link", { name: "own" })).not.toHaveAttribute("data-prefetch");
  });

  it.each([
    ["an inline link", (id: string) => `See [task](/projects/${id}) now`],
    ["a bare address", (id: string) => `See ${window.location.origin}/projects/${id}`],
    ["an address with brackets", (id: string) => `See [task](/projects/(a)${id})`],
    ["an address after a space", (id: string) => `See [task]( /projects/${id} )`],
    ["an address in angle brackets", (id: string) => `See [task](</projects/a)${id}>)`],
    ["a raw HTML link", (id: string) => `See <a href="/projects/${id}">task</a>`],
    ["a link definition", (id: string) => `> [r]: /projects/${id}\n>\n> See [task][r]`],
  ])("updates %s when only its address changes and the length stays the same", async (_name, source) => {
    const view = render(markdown(source("aaaa")));
    expect(screen.getByRole("link").getAttribute("href")).toMatch(/aaaa$/);
    await act(async () => view.rerender(markdown(source("bbbb"))));
    expect(screen.getByRole("link").getAttribute("href")).toMatch(/bbbb$/);
  });

  it("keeps the focus on a citation that turns out to be a Chorus link", async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; })));
    const uuid = "550e8400-e29b-41d4-a716-446655440000";
    render(markdown(`[1](ref:${uuid})`));
    act(() => screen.getByRole("link").focus());
    await act(async () => finish(new Response(JSON.stringify({ success: true, data: { uuid, title: "Page", type: "docs", url: `${window.location.origin}/projects/a`, notes: null } }))));
    await waitFor(() => expect(screen.getByRole("link")).toHaveAttribute("href", "/projects/a"));
    expect(screen.getByRole("link")).toHaveFocus();
  });

  it("hydrates an absolute Chorus link without a mismatch", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const content = intl(<ReferenceTitleLink url={`${window.location.origin}/projects/a`} title="ref" />);
    const container = document.createElement("div");
    container.innerHTML = renderToString(content);
    expect(container.querySelector("a")).toHaveAttribute("target", "_blank");
    const onRecoverableError = vi.fn();
    const root = await act(async () => hydrateRoot(container, content, { onRecoverableError }));
    expect(container.querySelector("a")).toHaveAttribute("href", "/projects/a");
    expect(container.querySelector("a")).not.toHaveAttribute("target");
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    act(() => root.unmount());
    errors.mockRestore();
  });
});

describe("references", () => {
  const uuid = "550e8400-e29b-41d4-a716-446655440000";
  const reference = (url: string) => ({ uuid, title: "Evidence", type: "docs", url, notes: null, targetType: "idea", targetUuid: uuid });

  it("lists a Chorus page as a same-tab link and another site as before", () => {
    const list = [reference(`${window.location.origin}/projects/a`), { ...reference("https://example.com/x"), uuid: "2", title: "Other" }];
    render(intl(<IdeaReferencesContent references={list as never} isLoading={false} />));
    const own = screen.getByRole("link", { name: "Evidence" });
    expect(own).toHaveAttribute("href", "/projects/a");
    expect(own).not.toHaveAttribute("target");
    expect(own.querySelector("svg")).toBeNull();
    const other = screen.getByRole("link", { name: "Other" });
    expect(other).toHaveAttribute("target", "_blank");
    expect(other).toHaveAttribute("rel", "noopener noreferrer");
    expect(other.querySelector("svg")).not.toBeNull();
  });

  it("opens a citation of a Chorus page in the same tab and says so", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: true, data: reference(`${window.location.origin}/projects/a`) }))));
    render(intl(<MarkdownContent>{`[1](ref:${uuid})`}</MarkdownContent>));
    const link = await screen.findByRole("link", { name: `Evidence — ${en.references.citationOpenHere}` });
    expect(link).toHaveAttribute("href", "/projects/a");
    expect(link).not.toHaveAttribute("target");
    fireEvent.click(link);
    expect(linkPush).toHaveBeenCalledExactlyOnceWith("/projects/a");
  });
});
