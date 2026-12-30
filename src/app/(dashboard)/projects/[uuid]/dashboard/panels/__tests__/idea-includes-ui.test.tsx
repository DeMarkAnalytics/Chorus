// @vitest-environment jsdom
//
// The "Includes UI" card on the dashboard idea panel: shown only when the idea's project requires a design,
// saved through updateIdeaAction, read-only for a viewer. Child views are stubbed; the card is real.

import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import en from "../../../../../../../../messages/en.json";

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
vi.mock("../elaboration-view", () => ({ ElaborationView: () => <div /> }));
vi.mock("../proposal-view", () => ({ ProposalView: () => <div /> }));
vi.mock("../overview-timeline", () => ({ OverviewTimeline: () => <div data-testid="timeline" /> }));
vi.mock("../reports-list", () => ({ ReportsList: () => <div /> }));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => <div /> }));
vi.mock("@/components/task-sets/sets-section", () => ({ SetsSection: () => null }));
vi.mock("@/components/branches/branches-section", () => ({ BranchesSection: () => null }));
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
const text = en.ideaTracker.includesUi;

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
const renderPanel = (accessLevel: "viewer" | "editor" = "editor") => render(
  <ProjectAccessProvider accessLevel={accessLevel}>
    <IdeaDetailPanel ideaUuid={IDEA} projectUuid={PROJECT} currentUserUuid="user-1" onClose={vi.fn()} />
  </ProjectAccessProvider>,
);
const card = async () => within(await screen.findByTestId("includes-ui-card"));
const selected = (inCard: Awaited<ReturnType<typeof card>>) => inCard.getAllByRole("radio").filter((item) => item.getAttribute("aria-checked") === "true").map((item) => item.textContent);

beforeEach(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
  vi.clearAllMocks();
  mocks.getIdea.mockResolvedValue(ideaResponse());
  mocks.updateIdea.mockResolvedValue({ success: true });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: {} }) })));
});

describe("dashboard IdeaDetailPanel: Includes UI", () => {
  it("is not shown in a project that does not require a design", async () => {
    mocks.getIdea.mockResolvedValue(ideaResponse({ includesUi: true, includesUiSetByType: "agent" }, false));
    renderPanel();
    await screen.findByTestId("timeline");
    expect(screen.queryByTestId("includes-ui-card")).toBeNull();
    expect(screen.queryByText(text.label)).toBeNull();
  });

  it("is not shown on a theme, which holds other ideas", async () => {
    mocks.getIdea.mockResolvedValue(ideaResponse({ isContainer: true }));
    renderPanel();
    await waitFor(() => expect(document.getElementById("container-toggle")).not.toBeNull());
    expect(screen.queryByTestId("includes-ui-card")).toBeNull();
  });

  it("sits under the Theme card and shows the stored answer with who set it", async () => {
    mocks.getIdea.mockResolvedValue(ideaResponse({ includesUi: true, includesUiSetByType: "agent" }));
    renderPanel();
    const inCard = await card();
    expect(selected(inCard)).toEqual([text.yes]);
    expect(inCard.getByText(text.setBy.agent)).toBeTruthy();
    const element = screen.getByTestId("includes-ui-card");
    expect(document.getElementById("container-toggle")!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(element.compareDocumentPosition(screen.getByTestId("timeline")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("saves only the mark, never the title or content, then shows what was stored", async () => {
    mocks.getIdea
      .mockResolvedValueOnce(ideaResponse())
      .mockResolvedValue(ideaResponse({ includesUi: true, includesUiSetByType: "user" }));
    renderPanel();
    const inCard = await card();
    expect(selected(inCard)).toEqual([text.unset]);
    fireEvent.click(inCard.getByRole("radio", { name: text.yes }));
    await waitFor(() => expect(mocks.updateIdea).toHaveBeenCalledWith({ ideaUuid: IDEA, projectUuid: PROJECT, includesUi: true }));
    await waitFor(() => expect(mocks.getIdea).toHaveBeenCalledTimes(2));
    expect(selected(inCard)).toEqual([text.yes]);
    expect(await inCard.findByText(text.setBy.person)).toBeTruthy();
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it("saves the theme switch the same way: the flag alone", async () => {
    mocks.getIdea.mockResolvedValue(ideaResponse());
    renderPanel();
    await card();
    fireEvent.click(document.getElementById("container-toggle")!);
    await waitFor(() => expect(mocks.updateIdea).toHaveBeenCalledWith({ ideaUuid: IDEA, projectUuid: PROJECT, isContainer: true }));
  });

  it("sends Not set as null", async () => {
    mocks.getIdea.mockResolvedValue(ideaResponse({ includesUi: false, includesUiSetByType: "user" }));
    renderPanel();
    fireEvent.click((await card()).getByRole("radio", { name: text.unset }));
    await waitFor(() => expect(mocks.updateIdea).toHaveBeenCalledWith(expect.objectContaining({ includesUi: null })));
  });

  it("puts the answer back and says so when the save is refused", async () => {
    mocks.getIdea.mockResolvedValue(ideaResponse({ includesUi: true, includesUiSetByType: "agent" }));
    mocks.updateIdea.mockResolvedValue({ success: false, error: "" });
    renderPanel();
    const inCard = await card();
    fireEvent.click(inCard.getByRole("radio", { name: text.no }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(en.ideas.updateFailed));
    expect(selected(inCard)).toEqual([text.yes]);
    expect(inCard.getByText(text.setBy.agent)).toBeTruthy();
    expect(mocks.getIdea).toHaveBeenCalledTimes(1);
  });

  it("puts the answer back, says so and unlocks the card when the save gets no answer", async () => {
    mocks.getIdea.mockResolvedValue(ideaResponse({ includesUi: true, includesUiSetByType: "agent" }));
    mocks.updateIdea.mockRejectedValue(new Error("offline"));
    renderPanel();
    const inCard = await card();
    fireEvent.click(inCard.getByRole("radio", { name: text.no }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(en.ideas.updateFailed));
    expect(selected(inCard)).toEqual([text.yes]);
    expect((inCard.getByRole("radio", { name: text.no }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("is read-only for a viewer", async () => {
    mocks.getIdea.mockResolvedValue(ideaResponse({ includesUi: true, includesUiSetByType: "user" }));
    renderPanel("viewer");
    const inCard = await card();
    expect(inCard.queryByRole("radio")).toBeNull();
    expect(inCard.getByText(text.yes)).toBeTruthy();
    expect(inCard.getByText(text.setByReadOnly.person)).toBeTruthy();
  });
});
