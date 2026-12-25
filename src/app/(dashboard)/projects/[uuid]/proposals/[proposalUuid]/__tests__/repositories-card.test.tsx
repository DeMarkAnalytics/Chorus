// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../../messages/en.json";
import ja from "../../../../../../../../messages/ja.json";
import ko from "../../../../../../../../messages/ko.json";
import zh from "../../../../../../../../messages/zh.json";

const mocks = vi.hoisted(() => ({ change: vi.fn(), read: vi.fn(), checklist: vi.fn(), live: { event: null as null | (() => Promise<void>) } }));
vi.mock("../actions", () => ({ changeProposalRepositoryAction: mocks.change, getProposalRepositoriesAction: mocks.read }));
vi.mock("@/components/design-links/api", () => ({ notifyProposalDesignChanged: mocks.checklist }));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityEvent: (_type: string, _uuid: string, onEvent: () => Promise<void>) => { mocks.live.event = onEvent; },
}));

import { RepositoriesCard } from "../repositories-card";

const repository = (repo: string) => ({ hostId: "github", repo, url: `https://github.com/${repo}` });
const WEB = repository("acme/web");
const API = repository("acme/api");

type Props = Partial<React.ComponentProps<typeof RepositoriesCard>>;
const card = (props: Props = {}, [locale, messages]: [string, object] = ["en", en]) => (
  <NextIntlClientProvider locale={locale} messages={messages as typeof en}>
    <RepositoriesCard proposalUuid="p1" repositories={[WEB, API]} status="draft" canEditProject basedOnIdea {...props} />
  </NextIntlClientProvider>
);
const names = () => screen.queryAllByRole("listitem").map((row) => row.textContent);
const input = () => screen.getByRole("textbox", { name: "Repository" });

beforeEach(() => { vi.resetAllMocks(); });
afterEach(cleanup);

describe("Repositories card", () => {
  it("adds a repository and keeps the focus for the next one", async () => {
    mocks.change.mockResolvedValue({ success: true, repositories: [WEB, API, repository("acme/ios")] });
    render(card());
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    await userEvent.type(input(), "acme/ios{Enter}");
    expect(mocks.change).toHaveBeenCalledExactlyOnceWith("p1", "add", "acme/ios");
    expect(names()).toEqual(["acme/web", "acme/api", "acme/ios"]);
    expect(input()).toHaveValue("");
    expect(input()).toHaveFocus();
  });

  it("keeps what is typed while the list is being saved", async () => {
    let saved = (_result: unknown) => {};
    mocks.change.mockReturnValue(new Promise((resolve) => { saved = resolve; }));
    render(card());
    await userEvent.type(input(), "acme/ios{Enter}");
    await userEvent.clear(input());
    await userEvent.type(input(), "acme/next");
    await act(async () => saved({ success: true, repositories: [WEB, API, repository("acme/ios")] }));
    expect(names()).toContain("acme/ios");
    expect(input()).toHaveValue("acme/next");
  });

  it("removes a repository by its link", async () => {
    mocks.change.mockResolvedValue({ success: true, repositories: [API] });
    render(card());
    await userEvent.click(screen.getByRole("button", { name: "Remove acme/web" }));
    expect(mocks.change).toHaveBeenCalledExactlyOnceWith("p1", "remove", WEB.url);
    expect(names()).toEqual(["acme/api"]);
  });

  it("explains a refusal at the input, keeps the text, and clears the message on the next change", async () => {
    mocks.change.mockResolvedValue({ success: false, error: "Only repositories on GitHub can be listed." });
    render(card());
    await userEvent.type(input(), "gitlab.com/acme/tools{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Only repositories on GitHub can be listed.");
    expect(input()).toHaveValue("gitlab.com/acme/tools");
    expect(input()).toBeInvalid();
    expect(input()).toHaveAccessibleDescription("Only repositories on GitHub can be listed.");
    expect(names()).toEqual(["acme/web", "acme/api"]);
    await userEvent.type(input(), "x");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(input()).toBeValid();
  });

  it("says so when the request fails", async () => {
    mocks.change.mockRejectedValue(new Error("offline"));
    render(card());
    await userEvent.type(input(), "acme/ios{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("The list could not be saved. Try again.");
  });

  it.each([
    ["an approver of a pending proposal", { status: "pending" }, "The list can change only while the proposal is a draft."],
    ["an approved proposal", { status: "approved" }, "The list can change only while the proposal is a draft."],
    ["a viewer of a draft", { canEditProject: false }, "The repositories this proposal changes. Approval copies them to the idea."],
  ])("is read only for %s", (_name, props, text) => {
    render(card(props));
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([WEB.url, API.url]);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("does not promise a copy for a proposal based on documents", () => {
    render(card({ basedOnIdea: false }));
    expect(screen.getByText("The repositories this proposal changes.")).toBeInTheDocument();
  });

  it("shows a change by someone else, and the latest read wins", async () => {
    const reads: ((list: unknown) => void)[] = [];
    mocks.read.mockImplementation(() => new Promise((resolve) => reads.push(resolve)));
    render(card());
    const events = [mocks.live.event!(), mocks.live.event!()];
    await act(async () => { reads[1]([API]); reads[0]([WEB]); await Promise.all(events); });
    expect(names()).toEqual(["acme/api"]);
  });

  it("keeps the list when it can no longer be read", async () => {
    mocks.read.mockResolvedValue(null);
    render(card());
    await act(() => mocks.live.event!());
    expect(names()).toEqual(["acme/web", "acme/api"]);
  });

  it("takes the list of a page that was loaded again", () => {
    const { rerender } = render(card());
    rerender(card({ repositories: [API] }));
    expect(names()).toEqual(["acme/api"]);
  });

  it("refreshes the checklist only when the list becomes empty or stops being empty", async () => {
    mocks.change.mockResolvedValueOnce({ success: true, repositories: [API] }).mockResolvedValueOnce({ success: true, repositories: [] });
    render(card());
    await userEvent.click(screen.getByRole("button", { name: "Remove acme/web" }));
    expect(mocks.checklist).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Remove acme/api" }));
    await waitFor(() => expect(mocks.checklist).toHaveBeenCalledOnce());
    expect(screen.getByText(/A proposal that changes no repository can leave this empty/)).toBeInTheDocument();
  });

  it.each(Object.entries({ en, zh, ja, ko }))("has its texts in %s", (locale, messages) => {
    const texts = messages.proposals.repositories;
    const { container } = render(card({ repositories: [] }, [locale, messages]));
    for (const text of [texts.title, texts.empty, texts.help, texts.add]) expect(within(container).getByText(text)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: texts.inputLabel })).toHaveAttribute("placeholder", texts.placeholder);
    if (locale !== "en") expect(texts.help).not.toBe(en.proposals.repositories.help);
  });
});
