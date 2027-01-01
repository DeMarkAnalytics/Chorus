// @vitest-environment jsdom
//
// The "Feature branch" card on the dashboard idea panel: shown at once, put back on a failure, and fixed when work
// starts in the meantime. Child views are stubbed; the card is real.

import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({ setCount: 0, getIdea: vi.fn(), updateIdea: vi.fn(), events: new Map<string, Set<() => void>>(), toast: { success: vi.fn(), error: vi.fn() } }));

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
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityTypeEvent: (type: string, callback: () => void) => {
    React.useEffect(() => {
      const callbacks = mocks.events.get(type) ?? new Set();
      mocks.events.set(type, callbacks.add(callback));
      return () => { callbacks.delete(callback); };
    }, [type, callback]);
  },
  useRealtimeEntityEvent: () => {},
}));
vi.mock("../elaboration-view", () => ({ ElaborationView: () => <div /> }));
vi.mock("../proposal-view", () => ({ ProposalView: () => <div /> }));
vi.mock("../overview-timeline", () => ({ OverviewTimeline: () => <div data-testid="timeline" /> }));
vi.mock("../reports-list", () => ({ ReportsList: () => <div /> }));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => <div /> }));
vi.mock("@/components/task-sets/sets-section", () => ({
  // Reports how many sets the idea has, as the real section does after each load.
  SetsSection: ({ ideaUuid, onLoaded, children }: { ideaUuid: string; onLoaded?: (loaded: { ideaUuid: string; count: number }) => void; children: React.ReactNode }) => {
    React.useEffect(() => { onLoaded?.({ ideaUuid, count: mocks.setCount }); }, [ideaUuid, onLoaded]);
    return mocks.setCount ? <section data-testid="sets" data-idea={ideaUuid}>{children}</section> : null;
  },
}));
vi.mock("@/components/branches/branches-section", () => ({
  BranchesSection: ({ targetType, targetUuid }: { targetType: string; targetUuid: string }) => <div data-testid="branches" data-target={`${targetType}:${targetUuid}`} />,
}));
vi.mock("@/components/agent-team/idea-team-section", () => ({ IdeaTeamSection: () => <div data-testid="swarm" /> }));
vi.mock("@/components/swarm/swarm-runs-section", () => ({ SwarmRunsSection: () => <div data-testid="swarm" /> }));
vi.mock("../task-list-view", () => ({ TaskListView: () => <div /> }));
vi.mock("../activity-comments-view", () => ({ ActivityCommentsView: () => <div /> }));
vi.mock("../document-panel", () => ({ DocumentPanel: () => <div /> }));
vi.mock("../move-idea-dialog", () => ({ MoveIdeaDialog: () => <div /> }));
vi.mock("../set-parent-dialog", () => ({ SetParentDialog: () => <div /> }));
vi.mock("../new-idea-dialog", () => ({ NewIdeaDialog: () => <div /> }));
vi.mock("@/app/(dashboard)/projects/[uuid]/tasks/task-detail-panel", () => ({ TaskDetailPanel: () => <div /> }));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/assign-idea-modal", () => ({ AssignIdeaModal: () => <div /> }));

(window as unknown as { matchMedia: unknown }).matchMedia = (query: string) => ({
  matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), onchange: null, dispatchEvent: vi.fn(),
});

import { ProjectAccessProvider } from "@/contexts/project-access-context";
import type { IdeaFeatureBranch } from "@/services/idea-feature-branch.service";
import { IdeaDetailPanel } from "../idea-detail-panel";

const IDEA = "00000000-0000-4000-8000-000000000111";
const PROJECT = "00000000-0000-4000-8000-0000000000aa";
const text = en.ideaTracker.featureBranch;

const DEFAULT_OFF: IdeaFeatureBranch = { enabled: false, childDefault: null, source: "project", theme: null, choice: null, setByType: null, fixed: false };
const AGENTS_ON: IdeaFeatureBranch = { ...DEFAULT_OFF, enabled: true, source: "idea", choice: true, setByType: "agent" };
const FIXED_ON: IdeaFeatureBranch = { ...DEFAULT_OFF, enabled: true, source: "started", fixed: true };

const ideaResponse = (featureBranch: IdeaFeatureBranch, over: Record<string, unknown> = {}) => ({
  success: true as const,
  requireDesign: false,
  data: {
    uuid: IDEA, title: "Export wizard", content: "body", status: "open", elaborationStatus: null, derivedStatus: "todo", badgeHint: null,
    assignee: null, createdAt: "2026-06-20T00:00:00.000Z", parent: null, parentUuid: null, children: [], descendantUuids: [],
    isContainer: false, includesUi: null, includesUiSetByType: null, featureBranch, ...over,
  },
});
const panel = (accessLevel: "viewer" | "editor" | "admin", ideaUuid: string) => (
  <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
    <ProjectAccessProvider accessLevel={accessLevel}>
      <IdeaDetailPanel ideaUuid={ideaUuid} projectUuid={PROJECT} currentUserUuid="user-1" onClose={vi.fn()} />
    </ProjectAccessProvider>
  </NextIntlClientProvider>
);
const renderPanel = (accessLevel: "viewer" | "editor" | "admin" = "editor") => render(panel(accessLevel, IDEA));
const card = async () => within(await screen.findByTestId("feature-branch-card"));
type Card = Awaited<ReturnType<typeof card>>;
const selected = (inCard: Card) => inCard.getAllByRole("radio").filter((item) => item.getAttribute("aria-checked") === "true").map((item) => item.textContent);
const press = (inCard: Card, name: string) => fireEvent.click(inCard.getByRole("radio", { name }));
const emit = (type: string) => act(async () => { for (const callback of mocks.events.get(type) ?? []) callback(); });
const expectFixed = async (inCard: Card, state: string) => {
  expect(await inCard.findByText(text.fixed)).toBeTruthy();
  expect(inCard.getByText(state).getAttribute("data-slot")).toBe("badge");
  expect(inCard.queryByRole("radio")).toBeNull();
};

beforeEach(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
  vi.clearAllMocks();
  mocks.events.clear();
  mocks.setCount = 0;
  mocks.getIdea.mockReset().mockResolvedValue(ideaResponse(DEFAULT_OFF));
  mocks.updateIdea.mockReset().mockResolvedValue({ success: true });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: {} }) })));
});

describe("dashboard IdeaDetailPanel: feature branch", () => {
  it.each([false, true])("shows the card on an idea and on a theme (theme: %s)", async (isContainer) => {
    mocks.getIdea.mockResolvedValue(ideaResponse({ ...DEFAULT_OFF, childDefault: isContainer ? true : null }, { isContainer }));
    renderPanel();
    const inCard = await card();
    expect(inCard.getByText(isContainer ? "On, from the project" : "Off, from the project")).toBeTruthy();
    expect(inCard.getByText(en.featureBranch.notFollowedYet)).toBeTruthy();
  });

  it("says beside the status that a pull request isn't merged yet, until it is", async () => {
    const done = (awaitsMerge: boolean) => ideaResponse(FIXED_ON, { status: "elaborated", derivedStatus: "done", awaitsMerge });
    mocks.getIdea.mockResolvedValue(done(true));
    renderPanel();
    const badge = await screen.findByTestId("pr-not-merged-yet");
    expect(badge.textContent).toBe("PR not merged yet");
    expect(badge.previousElementSibling?.textContent).toBe(en.status.done);
    mocks.getIdea.mockResolvedValue(done(false));
    await emit("idea");
    await waitFor(() => expect(screen.queryByTestId("pr-not-merged-yet")).toBeNull());
  });

  it.each(["viewer", "editor", "admin"] as const)("shows no swarm runs and no Team section to a %s", async (accessLevel) => {
    renderPanel(accessLevel);
    expect(await screen.findByTestId("branches")).toBeTruthy();
    expect(screen.queryByTestId("swarm")).toBeNull();
  });

  it("shows the idea's branches and PRs", async () => {
    renderPanel();
    expect((await screen.findByTestId("branches")).getAttribute("data-target")).toBe(`idea:${IDEA}`);
  });

  it("shows nothing new for an idea without sets, and says that the work goes on one branch", async () => {
    renderPanel();
    const inCard = await card();
    expect(inCard.getByText(text.description)).toBeTruthy();
    expect(screen.queryByTestId("sets")).toBeNull();
    expect(screen.queryByText(en.taskSets.title)).toBeNull();
  });

  it("shows the idea's sets above its branches and PRs, and says that each set goes on its own branch", async () => {
    mocks.setCount = 3;
    renderPanel();
    const sets = await screen.findByTestId("sets");
    expect(sets.getAttribute("data-idea")).toBe(IDEA);
    expect(within(sets).getByText(en.taskSets.title)).toBeTruthy();
    expect(sets.compareDocumentPosition(screen.getByTestId("branches")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const inCard = await card();
    expect(await inCard.findByText(text.descriptionWithSets)).toBeTruthy();
    expect(inCard.queryByText(text.description)).toBeNull();
  });

  it("keeps the theme's own text on a theme", async () => {
    mocks.setCount = 3;
    mocks.getIdea.mockResolvedValue(ideaResponse({ ...DEFAULT_OFF, childDefault: true }, { isContainer: true }));
    renderPanel();
    const inCard = await card();
    expect(inCard.getByText(text.themeDescription)).toBeTruthy();
    expect(inCard.queryByText(text.descriptionWithSets)).toBeNull();
  });

  it("shows a change at once, saves only the choice, then shows what was stored", async () => {
    const save = Promise.withResolvers<{ success: boolean }>();
    mocks.updateIdea.mockReturnValue(save.promise);
    renderPanel();
    const inCard = await card();
    press(inCard, text.on);
    expect(selected(inCard)).toEqual([text.on]);
    expect(mocks.updateIdea).toHaveBeenCalledExactlyOnceWith({ ideaUuid: IDEA, projectUuid: PROJECT, useFeatureBranch: true });
    mocks.getIdea.mockResolvedValue(ideaResponse({ ...AGENTS_ON, setByType: "user" }));
    await act(async () => save.resolve({ success: true }));
    expect(selected(inCard)).toEqual([text.on]);
    expect(inCard.getByText(text.setBy.person)).toBeTruthy();
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it("sends Default as null", async () => {
    mocks.getIdea.mockResolvedValue(ideaResponse(AGENTS_ON));
    renderPanel();
    press(await card(), text.default);
    await waitFor(() => expect(mocks.updateIdea).toHaveBeenCalledWith(expect.objectContaining({ useFeatureBranch: null })));
  });

  it.each([
    ["is refused", () => Promise.resolve({ success: false, error: "Failed to update idea" })],
    ["gets no answer", () => Promise.reject(new Error("offline"))],
  ])("puts the choice back and says so when the save %s", async (_label, answer) => {
    mocks.getIdea.mockResolvedValue(ideaResponse(AGENTS_ON));
    mocks.updateIdea.mockImplementation(answer);
    renderPanel();
    const inCard = await card();
    press(inCard, text.off);
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith(en.ideas.updateFailed));
    expect(selected(inCard)).toEqual([text.on]);
    expect(inCard.getByText(text.setBy.agent)).toBeTruthy();
    press(inCard, text.off);
    expect(mocks.updateIdea).toHaveBeenCalledTimes(2);
  });

  it.each(["featureBranchFixed", "changedDuringSave"])("says that work has started and shows the fixed value (%s)", async (reason) => {
    renderPanel();
    const inCard = await card();
    mocks.updateIdea.mockResolvedValue({ success: false, error: "conflict", reason });
    mocks.getIdea.mockResolvedValue(ideaResponse(FIXED_ON));
    press(inCard, text.off);
    await expectFixed(inCard, text.on);
    expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith(text.startedMeanwhile);
  });

  it("does not blame a start when the idea changed in another way", async () => {
    renderPanel();
    const inCard = await card();
    mocks.updateIdea.mockResolvedValue({ success: false, error: "conflict", reason: "changedDuringSave" });
    press(inCard, text.on);
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith(en.ideas.updateFailed));
    expect(selected(inCard)).toEqual([text.default]);
  });

  it("shows the fixed value when the first task starts, without a reload", async () => {
    renderPanel();
    const inCard = await card();
    expect(selected(inCard)).toEqual([text.default]);
    mocks.getIdea.mockResolvedValue(ideaResponse(FIXED_ON));
    await emit("idea");
    await expectFixed(inCard, text.on);
  });

  it("keeps a fixed value that arrives while a save fails", async () => {
    const save = Promise.withResolvers<never>();
    mocks.updateIdea.mockReturnValue(save.promise);
    renderPanel();
    const inCard = await card();
    press(inCard, text.off);
    mocks.getIdea.mockResolvedValue(ideaResponse(FIXED_ON));
    await emit("idea");
    await expectFixed(inCard, text.on);
    await act(async () => save.reject(new Error("offline")));
    await expectFixed(inCard, text.on);
  });

  describe("branch name", () => {
    const suggested = { name: "idea/3f9c2a1b-csv", source: "suggested", fixed: false };
    const openForm = async () => {
      mocks.getIdea.mockResolvedValue(ideaResponse(AGENTS_ON, { featureBranchName: suggested }));
      const { rerender } = renderPanel();
      const inCard = await card();
      fireEvent.click(inCard.getByRole("button", { name: text.name.edit }));
      fireEvent.change(inCard.getByRole("textbox"), { target: { value: "feat/csv" } });
      return { inCard, rerender, save: () => fireEvent.click(inCard.getByRole("button", { name: en.common.save })) };
    };

    it("saves only the name, and shows what was stored", async () => {
      const { inCard, save } = await openForm();
      mocks.getIdea.mockResolvedValue(ideaResponse(AGENTS_ON, { featureBranchName: { name: "feat/csv", source: "person", fixed: false } }));
      save();
      expect(await inCard.findByText(text.name.setBy.person)).toBeTruthy();
      expect(inCard.getByText("feat/csv")).toBeTruthy();
      expect(mocks.updateIdea).toHaveBeenCalledExactlyOnceWith({ ideaUuid: IDEA, projectUuid: PROJECT, featureBranchName: "feat/csv" });
    });

    it("saves an unchanged reserved name from storage and refuses a different reserved name", async () => {
      mocks.getIdea.mockResolvedValue(ideaResponse(AGENTS_ON, { featureBranchName: { name: "develop", source: "agent", fixed: false } }));
      renderPanel();
      const inCard = await card();
      fireEvent.click(inCard.getByRole("button", { name: text.name.edit }));
      const input = inCard.getByRole("textbox");
      const save = inCard.getByRole("button", { name: en.common.save });
      fireEvent.change(input, { target: { value: "main" } });
      fireEvent.click(save);
      expect(inCard.getByRole("alert").textContent).toBe(text.name.errors.reserved);
      expect(mocks.updateIdea).not.toHaveBeenCalled();

      fireEvent.change(input, { target: { value: "develop" } });
      fireEvent.click(save);
      await inCard.findByText("develop");
      expect(mocks.updateIdea).toHaveBeenCalledExactlyOnceWith({ ideaUuid: IDEA, projectUuid: PROJECT, featureBranchName: "develop" });
    });

    it.each(["featureBranchNameFixed", "changedDuringSave"])("says that work has started and shows the fixed name (%s)", async (reason) => {
      const { inCard, save } = await openForm();
      mocks.updateIdea.mockResolvedValue({ success: false, error: "conflict", reason });
      mocks.getIdea.mockResolvedValue(ideaResponse(FIXED_ON, { featureBranchName: { ...suggested, fixed: true } }));
      save();
      expect(await inCard.findByText(text.name.fixed)).toBeTruthy();
      expect(inCard.queryByRole("textbox")).toBeNull();
      expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith(text.name.startedMeanwhile);
    });

    it("says that a branch was recorded when that fixed the name, and not that work has started", async () => {
      const { inCard, save } = await openForm();
      mocks.updateIdea.mockResolvedValue({ success: false, error: "conflict", reason: "featureBranchNameFixed" });
      mocks.getIdea.mockResolvedValue(ideaResponse(AGENTS_ON, { featureBranchName: { ...suggested, fixed: true } }));
      save();
      expect(await inCard.findByText(text.name.fixedByRecord)).toBeTruthy();
      expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith(text.name.recordedMeanwhile);
    });

    it("keeps the form open when the save gets no answer", async () => {
      const { inCard, save } = await openForm();
      mocks.updateIdea.mockRejectedValue(new Error("offline"));
      save();
      expect((await inCard.findByRole("alert")).textContent).toBe(text.name.errors.notSaved);
      expect(mocks.toast.error).not.toHaveBeenCalled();
    });

    it("does not carry an open form over to another idea", async () => {
      const { rerender } = await openForm();
      const other = "00000000-0000-4000-8000-000000000222";
      mocks.getIdea.mockResolvedValue(ideaResponse(AGENTS_ON, { uuid: other, featureBranchName: { ...suggested, name: "idea/other" } }));
      rerender(panel("editor", other));
      expect(await screen.findByText("idea/other")).toBeTruthy();
      expect((await card()).queryByRole("textbox")).toBeNull();
    });

    it("ends an edit when work starts in the meantime", async () => {
      const { inCard } = await openForm();
      mocks.getIdea.mockResolvedValue(ideaResponse(FIXED_ON, { featureBranchName: { ...suggested, fixed: true } }));
      await emit("idea");
      expect(await inCard.findByText(text.name.fixed)).toBeTruthy();
      expect(inCard.queryByRole("textbox")).toBeNull();
    });
  });

  it("is read-only for a viewer", async () => {
    mocks.getIdea.mockResolvedValue(ideaResponse(AGENTS_ON));
    renderPanel("viewer");
    const inCard = await card();
    expect(inCard.queryByRole("radio")).toBeNull();
    expect(inCard.getByText(text.setByReadOnly.agent)).toBeTruthy();
  });
});
