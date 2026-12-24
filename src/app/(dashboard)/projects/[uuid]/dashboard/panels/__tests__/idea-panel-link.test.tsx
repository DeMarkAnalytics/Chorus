// @vitest-environment jsdom
//
// A same-tab link to the idea that is already open must open its panel fresh, as a link to any other idea does.

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ getIdea: vi.fn(), updateIdea: vi.fn(), toast: { success: vi.fn(), error: vi.fn() } }));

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
vi.mock("../elaboration-view", () => ({ ElaborationView: () => <input aria-label="state" /> }));
vi.mock("../proposal-view", () => ({ ProposalView: () => <div /> }));
vi.mock("../overview-timeline", () => ({ OverviewTimeline: () => <input aria-label="state" /> }));
vi.mock("../reports-list", () => ({ ReportsList: () => <div /> }));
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

const panel = (ideaUuid: string) => (
  <ProjectAccessProvider accessLevel="editor">
    <IdeaDetailPanel ideaUuid={ideaUuid} urlTab={new URLSearchParams(window.location.search).get("tab")} projectUuid={PROJECT} currentUserUuid="u" onClose={vi.fn()} />
  </ProjectAccessProvider>
);
const open = (search: string) => window.history.replaceState(null, "", `/projects/${PROJECT}/dashboard${search}`);
const tab = () => new URLSearchParams(window.location.search).get("tab");
// Stands for everything the open panel holds: a task on top of it, a typed comment, the chosen tab.
const state = async () => (await screen.findAllByLabelText<HTMLInputElement>("state")).map((input) => input.value).join("");
const hold = async () => fireEvent.change((await screen.findAllByLabelText("state"))[0], { target: { value: "held" } });

beforeEach(() => { vi.clearAllMocks(); mocks.getIdea.mockResolvedValue(ideaResponse()); });
afterEach(cleanup);

describe("a link to the idea that is already open", () => {
  it.each([["without a tab", ""], ["with another tab", "&tab=elaboration"]])("starts the panel fresh %s", async (_name, query) => {
    open(`?panel=${IDEA}&tab=overview`);
    const view = render(panel(IDEA));
    await hold();
    open(`?panel=${IDEA}${query}`);
    view.rerender(panel(IDEA));
    await waitFor(async () => expect(await state()).toBe(""));
    await waitFor(() => expect(tab()).not.toBeNull());
    if (query) expect(tab()).toBe("elaboration");
  });

  it("keeps the panel when it changed the tab itself", async () => {
    open(`?panel=${IDEA}`);
    const view = render(panel(IDEA));
    await waitFor(() => expect(tab()).not.toBeNull());
    await hold();
    view.rerender(panel(IDEA));
    expect(await state()).toBe("held");
  });
});
