// @vitest-environment jsdom
//
// A same-tab link to the idea that is already open must open its panel fresh, as a link to any other idea does.

import React from "react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ getIdea: vi.fn(), updateIdea: vi.fn(), toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("next/link", () => import("@/__test-utils__/next-link"));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("../actions", () => ({
  getIdeaAction: (...args: unknown[]) => mocks.getIdea(...args),
  getProposalsForIdeaAction: async () => ({ success: true, data: [] }),
  getTasksForProposalAction: async () => ({ success: true, data: [] }),
  getTasksForIdeaAction: async () => ({ success: true, data: [] }),
  getTaskAction: async () => ({ success: false }),
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/actions", () => ({
  updateIdeaAction: (...args: unknown[]) => mocks.updateIdea(...args),
  deleteIdeaAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/elaboration-actions", () => ({
  getElaborationAction: async () => ({ success: false }),
  verifyElaborationAction: vi.fn(),
}));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: () => {}, useRealtimeEntityEvent: () => {} }));
vi.mock("../elaboration-view", () => ({ ElaborationView: () => <input aria-label="state" data-testid="elaboration" /> }));
vi.mock("../proposal-view", () => ({ ProposalView: () => <div /> }));
vi.mock("../overview-timeline", () => ({ OverviewTimeline: () => <input aria-label="state" data-testid="overview" /> }));
vi.mock("../reports-list", () => ({ ReportsList: () => <div /> }));
// Stands for the Sets section: it says how often the panel asked it to come into view.
vi.mock("@/components/task-sets/sets-section", () => ({ SetsSection: ({ bring }: { bring?: number }) => <div data-testid="sets">{`asked ${bring}`}</div> }));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => <div /> }));
vi.mock("../task-list-view", () => ({ TaskListView: () => <div /> }));
vi.mock("../activity-comments-view", () => ({ ActivityCommentsView: () => <div /> }));
vi.mock("../document-panel", () => ({ DocumentPanel: () => <div /> }));
vi.mock("../move-idea-dialog", () => ({ MoveIdeaDialog: () => <div /> }));
vi.mock("../set-parent-dialog", () => ({ SetParentDialog: () => <div /> }));
vi.mock("../new-idea-dialog", () => ({ NewIdeaDialog: () => <div /> }));
vi.mock("@/app/(dashboard)/projects/[uuid]/tasks/task-detail-panel", () => ({ TaskDetailPanel: () => <div /> }));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/assign-idea-modal", () => ({ AssignIdeaModal: () => <div /> }));

// English text by key, so a missing key shows up as the key itself.
vi.mock("next-intl", async () => {
  const messages = (await import("../../../../../../../../messages/en.json")).default as Record<string, unknown>;
  const resolve = (namespace: string, key: string) => {
    const path = `${namespace ? `${namespace}.` : ""}${key}`;
    const value = path.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages);
    return typeof value === "string" ? value : path;
  };
  const cache = new Map<string, (key: string) => string>();
  return {
    useTranslations: (namespace = "") => {
      if (!cache.has(namespace)) cache.set(namespace, (key) => resolve(namespace, key));
      return cache.get(namespace)!;
    },
  };
});

(window as unknown as { matchMedia: unknown }).matchMedia = (query: string) => ({
  matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), onchange: null, dispatchEvent: vi.fn(),
});

import { linkPush } from "@/__test-utils__/next-link";
import { ChorusLink } from "@/components/chorus-link";
import { UnsentTextProvider, useUnsentText } from "@/contexts/unsent-text-context";
import { ProjectAccessProvider } from "@/contexts/project-access-context";
import { IdeaDetailPanel } from "../idea-detail-panel";

const IDEA = "00000000-0000-4000-8000-000000000111";
const PROJECT = "00000000-0000-4000-8000-0000000000aa";
function ideaResponse(over: Record<string, unknown> = {}, requireDesign = true) {
  return {
    success: true as const,
    requireDesign,
    data: {
      uuid: IDEA, title: "Export wizard", content: "body", status: "open", elaborationStatus: null, derivedStatus: "todo", badgeHint: null,
      assignee: null, createdAt: "2026-06-20T00:00:00.000Z", parent: null, parentUuid: null, children: [], descendantUuids: [],
      isContainer: false, includesUi: null, includesUiSetByType: null, ...over,
    },
  };
}

vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));

function Draft({ text }: { text: string }) { useUnsentText(text); return null; }
const address = (query: string) => `/projects/${PROJECT}/dashboard?panel=${IDEA}${query}`;
const go = (href: string) => window.history.replaceState(null, "", href);
const tab = () => new URLSearchParams(window.location.search).get("tab");
const page = (link = address(""), draft = "") => (
  <UnsentTextProvider>
    <Draft text={draft} />
    <ChorusLink href={link}>go</ChorusLink>
    <ProjectAccessProvider accessLevel="editor">
      <IdeaDetailPanel ideaUuid={IDEA} urlTab={tab()} projectUuid={PROJECT} currentUserUuid="u" onClose={vi.fn()} />
    </ProjectAccessProvider>
  </UnsentTextProvider>
);
// Stands for everything the open panel holds: a task on top of it, a typed comment, the chosen tab.
const state = async () => (await screen.findAllByLabelText<HTMLInputElement>("state")).map((input) => input.value).join("");
const hold = async () => fireEvent.change((await screen.findAllByLabelText("state"))[0], { target: { value: "held" } });
const click = () => fireEvent.click(screen.getByText("go"));

beforeEach(() => { vi.clearAllMocks(); mocks.getIdea.mockResolvedValue(ideaResponse()); go(address("&tab=overview")); });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("initial panel tab", () => {
  it("opens the idea stage's default without replacing history during a page change", async () => {
    go(address(""));
    const destination = `/projects/${PROJECT}/tasks`;
    let finishLoading!: (value: ReturnType<typeof ideaResponse>) => void;
    mocks.getIdea.mockReturnValue(new Promise((resolve) => { finishLoading = resolve; }));
    render(page(destination));
    await waitFor(() => expect(mocks.getIdea).toHaveBeenCalledWith(IDEA));

    const replaceState = vi.spyOn(window.history, "replaceState");
    click();
    expect(linkPush).toHaveBeenCalledExactlyOnceWith(destination);
    await act(async () => { finishLoading(ideaResponse({ badgeHint: "open" })); });

    expect(screen.getByTestId("elaboration")).toBeVisible();
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("uses an explicit tab over the stage default and persists a manual selection", async () => {
    mocks.getIdea.mockResolvedValue(ideaResponse({ badgeHint: "open" }));
    const explicit = address("&tab=overview");
    go(explicit);
    const replaceState = vi.spyOn(window.history, "replaceState");
    render(page());

    expect(await screen.findByTestId("overview")).toBeVisible();
    expect(tab()).toBe("overview");
    expect(replaceState).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Elaboration" }));
    expect(screen.getByTestId("elaboration")).toBeVisible();
    expect(tab()).toBe("elaboration");
  });
});

describe("a link from another page", () => {
  // The router renders the new page before the browser address changes, so only the page knows the tab.
  it.each([["overview", "overview"], [null, "elaboration"]])("opens the tab that the page read from the link (%s), not the one in the browser address", async (urlTab, shown) => {
    mocks.getIdea.mockResolvedValue(ideaResponse({ badgeHint: "open" }));
    go(`/projects/${PROJECT}/tasks?tab=activity`);
    render(
      <UnsentTextProvider>
        <ProjectAccessProvider accessLevel="editor">
          <IdeaDetailPanel ideaUuid={IDEA} urlTab={urlTab} projectUuid={PROJECT} currentUserUuid="u" onClose={vi.fn()} />
        </ProjectAccessProvider>
      </UnsentTextProvider>,
    );
    expect(await screen.findByTestId(shown)).toBeVisible();
  });
});

describe("a link about the sets that arrives while the idea is open", () => {
  beforeEach(() => { mocks.getIdea.mockResolvedValue(ideaResponse({ badgeHint: "open" })); });

  // A notification opens its page with a plain navigation, which only changes the address.
  it("shows Overview, asks the Sets section to come into view, and keeps what the panel holds", async () => {
    go(address("&tab=elaboration"));
    const view = render(page());
    expect(await screen.findByTestId("elaboration")).toBeVisible();
    expect(screen.getByTestId("sets")).not.toBeVisible();
    expect(screen.getByTestId("sets")).toHaveTextContent("asked 0");
    await hold();

    go(`${address("&tab=overview")}#sets`);
    view.rerender(page());
    await waitFor(() => expect(screen.getByTestId("sets")).toBeVisible());
    expect(screen.getByTestId("sets")).toHaveTextContent("asked 1");
    expect(screen.getByTestId("elaboration")).not.toBeVisible();
    expect(await state()).toBe("held");

    // The same link again, after the user went to another tab.
    fireEvent.click(screen.getByRole("button", { name: "Elaboration" }));
    expect(window.location.hash).toBe("");
    // The page reads the tab from the address again, as the router makes it do.
    view.rerender(page());
    go(`${address("&tab=overview")}#sets`);
    view.rerender(page());
    await waitFor(() => expect(screen.getByTestId("sets")).toHaveTextContent("asked 2"));
    expect(screen.getByTestId("sets")).toBeVisible();
  });

  it.each([["without the end that asks for the sets", "&tab=overview", ""], ["to another tab", "&tab=activity", "#sets"]])("leaves the tab alone for an address %s", async (_name, query, hash) => {
    go(address("&tab=elaboration"));
    const view = render(page());
    expect(await screen.findByTestId("elaboration")).toBeVisible();
    go(`${address(query)}${hash}`);
    view.rerender(page());
    expect(screen.getByTestId("elaboration")).toBeVisible();
    expect(screen.getByTestId("sets")).toHaveTextContent("asked 0");
  });

  it("asks for nothing when the panel opens with such a link: the section sees the address itself", async () => {
    go(`${address("&tab=overview")}#sets`);
    render(page());
    expect(await screen.findByTestId("sets")).toHaveTextContent("asked 0");
    expect(screen.getByTestId("overview")).toBeVisible();
  });
});

describe("a link to the idea that is already open", () => {
  it.each([["without a tab", ""], ["with another tab", "&tab=elaboration"], ["with the same address", "&tab=overview"]])("starts the panel fresh %s", async (_name, query) => {
    const view = render(page(address(query)));
    await hold();
    click();
    expect(linkPush).toHaveBeenCalledExactlyOnceWith(address(query));
    go(address(query));
    view.rerender(page(address(query)));
    await waitFor(async () => expect(await state()).toBe(""));
    expect(tab()).toBe(new URLSearchParams(query).get("tab"));
    expect(screen.getByTestId(query === "&tab=elaboration" ? "elaboration" : "overview")).toBeVisible();
  });

  it("asks first when text would be lost, also for the same address, and Stay keeps the panel", async () => {
    const same = address("&tab=overview");
    render(page(same, "draft"));
    await hold();
    click();
    expect(linkPush).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Stay" }));
    expect(await state()).toBe("held");
    click();
    fireEvent.click(await screen.findByRole("button", { name: "Open link" }));
    await waitFor(async () => expect(await state()).toBe(""));
  });

  it("starts the panel fresh for an old address that redirects to it", async () => {
    const old = `/projects/${PROJECT}/ideas/${IDEA}`;
    const view = render(page(old));
    await hold();
    click();
    go(address(""));
    view.rerender(page(old));
    await waitFor(async () => expect(await state()).toBe(""));
  });

  it("forgets a link whose page never opened once the user changes the tab", async () => {
    const view = render(page());
    await hold();
    click();
    fireEvent.click(screen.getByRole("button", { name: /^Activity/ }));
    view.rerender(page());
    go(address(""));
    view.rerender(page());
    expect(await state()).toBe("held");
  });

  it("keeps the panel for a section link, its own tab change, and an address changed by something else", async () => {
    const view = render(page(`${address("&tab=overview")}#notes`));
    await hold();
    click();
    for (const query of ["&tab=activity", "&tab=overview", ""]) {
      go(address(query));
      view.rerender(page());
      expect(await state()).toBe("held");
    }
  });
});
