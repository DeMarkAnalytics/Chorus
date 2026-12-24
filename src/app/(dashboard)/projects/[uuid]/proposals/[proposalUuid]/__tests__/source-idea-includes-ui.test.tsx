// @vitest-environment jsdom
//
// "Includes UI" on the idea panel that the proposal page opens from Source Ideas, and the checklist on that page
// checking again after a save. The panel, the card and the checklist are real; the panel's other sections are stubbed.

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  updateIdea: vi.fn(),
  refresh: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn(), replace: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/actions", () => ({
  updateIdeaAction: (...args: unknown[]) => mocks.updateIdea(...args),
  deleteIdeaAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/elaboration-actions", () => ({
  getElaborationAction: async () => ({ success: false }),
  skipElaborationAction: vi.fn(),
  verifyElaborationAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/activity-actions", () => ({
  getIdeaActivitiesAction: async () => ({ activities: [] }),
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/actions", () => ({ reassignIdeaInstanceNoWakeAction: vi.fn() }));
vi.mock("@/app/(dashboard)/projects/[uuid]/dashboard/panels/actions", () => ({
  getProposalsForIdeaAction: async () => ({ success: true, data: [] }),
  getTasksForProposalAction: async () => ({ success: true, data: [] }),
  getTasksForIdeaAction: async () => ({ success: true, data: [] }),
}));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: () => {}, useRealtimeEntityEvent: () => {} }));
vi.mock("@/components/elaboration-panel", () => ({ ElaborationPanel: () => <div /> }));
vi.mock("@/components/unified-comments", () => ({ UnifiedComments: () => <div /> }));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => <div /> }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/start-development-button", () => ({ StartDevelopmentButton: () => null }));
vi.mock("@/components/yolo-button", () => ({ YoloButton: () => null }));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/assign-idea-modal", () => ({ AssignIdeaModal: () => <div /> }));
vi.mock("@/app/(dashboard)/projects/[uuid]/dashboard/panels/move-idea-dialog", () => ({ MoveIdeaDialog: () => <div /> }));

import { ProjectAccessProvider, type ProjectAccessLevel } from "@/contexts/project-access-context";
import { ProposalValidationChecklist } from "../proposal-validation-checklist";
import { SourceIdeasCard } from "../source-ideas-card";

const IDEA = "00000000-0000-4000-8000-000000000111";
const OTHER_IDEA = "00000000-0000-4000-8000-000000000222";
const PROJECT = "00000000-0000-4000-8000-0000000000aa";
const PROPOSAL = "00000000-0000-4000-8000-0000000000cc";
const text = en.ideaTracker.includesUi;
const unmarked = en.proposalValidation["E-UI-MARK"].replace("{title}", "Export wizard");

type SourceIdea = React.ComponentProps<typeof SourceIdeasCard>["ideas"][number];
const idea = (over: Partial<SourceIdea> = {}): SourceIdea => ({
  uuid: IDEA, title: "Export wizard", content: "body", status: "elaborated", assignee: null, createdAt: "2026-06-20T00:00:00.000Z",
  includesUi: null, includesUiSetByType: null, canSetUiMark: true, ...over,
});

const answer = (issues: unknown[]) => ({ ok: true, json: async () => ({ data: { valid: !issues.some((issue) => (issue as { level: string }).level === "error"), issues } }) });
const uiMark = { id: "E-UI-MARK", level: "error", message: "m", field: "Export wizard" };
const missing = { id: "E-DESIGN-MISSING", level: "error", message: "m", field: "Export wizard", params: { ideas: "one", more: "0" } };

interface PageOptions { ideas?: SourceIdea[]; requireDesign?: boolean; accessLevel?: ProjectAccessLevel }
const onIntlError = vi.fn();
function page({ ideas = [idea()], requireDesign = true, accessLevel = "editor" }: PageOptions = {}) {
  return (
    <NextIntlClientProvider locale="en" messages={en} onError={onIntlError}>
      <ProjectAccessProvider accessLevel={accessLevel}>
        <ProposalValidationChecklist projectUuid={PROJECT} proposalUuid={PROPOSAL} status="draft" />
        <SourceIdeasCard ideas={ideas} projectUuid={PROJECT} currentUserUuid="user-1" requireDesign={requireDesign} />
      </ProjectAccessProvider>
    </NextIntlClientProvider>
  );
}

/** Opens the idea from the Source Ideas card, like a person following the checklist. */
async function openIdea(options: PageOptions = {}, title = "Export wizard") {
  const view = render(page(options));
  fireEvent.click(screen.getByRole("button", { name: title }));
  await screen.findByText(en.common.assignee);
  return view;
}
const card = () => within(screen.getByTestId("includes-ui-card"));
const selected = () => card().getAllByRole("radio").filter((item) => item.getAttribute("aria-checked") === "true").map((item) => item.textContent);

let fetchMock: ReturnType<typeof vi.fn>;
const VALIDATE = `/api/projects/${PROJECT}/proposals/${PROPOSAL}/validate`;
/** How often the checklist asked. The panel makes a request of its own (the wake preview), which is not counted. */
const checks = () => fetchMock.mock.calls.filter(([url]) => url === VALIDATE).length;

beforeEach(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  (window as unknown as { matchMedia: unknown }).matchMedia = (query: string) => ({
    matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), onchange: null, dispatchEvent: vi.fn(),
  });
  vi.clearAllMocks();
  mocks.updateIdea.mockResolvedValue({ success: true });
  fetchMock = vi.fn().mockResolvedValue(answer([uiMark]));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  expect(onIntlError).not.toHaveBeenCalled();
});

describe("the idea opened from a proposal: Includes UI", () => {
  it("is absent while the project does not require a design, whatever the idea's mark", async () => {
    await openIdea({ requireDesign: false, ideas: [idea({ includesUi: true, includesUiSetByType: "agent" })] });
    expect(screen.queryByTestId("includes-ui-card")).toBeNull();
    expect(screen.queryByText(text.label)).toBeNull();
  });

  // An idea can become a theme after its proposal was made. The checklist still asks it for a mark, so the card
  // shows here. `isContainer` is what the idea's record carries; the card takes no such flag.
  it("shows the card on an input idea that became a theme, and setting it clears its checklist row", async () => {
    const theme = { ...idea(), isContainer: true };
    await openIdea({ ideas: [theme] });
    await screen.findByText("1 error");
    fireEvent.click(screen.getByRole("button", { name: /Submission Checklist/ }));
    expect(screen.getByText(unmarked)).toBeTruthy();
    expect(selected()).toEqual([text.unset]);

    fetchMock.mockResolvedValue(answer([]));
    fireEvent.click(card().getByRole("radio", { name: text.no }));
    expect(selected()).toEqual([text.no]);
    await waitFor(() => expect(mocks.updateIdea).toHaveBeenCalledExactlyOnceWith({ ideaUuid: IDEA, projectUuid: PROJECT, includesUi: false }));
    await waitFor(() => expect(screen.queryByText(unmarked)).toBeNull());
  });

  it("is read-only on a theme without edit rights, as on any other idea", async () => {
    const theme = { ...idea({ canSetUiMark: false }), isContainer: true };
    await openIdea({ accessLevel: "viewer", ideas: [theme] });
    expect(card().queryByRole("radio")).toBeNull();
    expect(card().getByText(text.unset)).toBeTruthy();
  });

  it("is the first thing in the panel and shows the stored answer with who set it", async () => {
    await openIdea({ ideas: [idea({ includesUi: true, includesUiSetByType: "agent" })] });
    expect(selected()).toEqual([text.yes]);
    expect(card().getByText(text.setBy.agent)).toBeTruthy();
    expect(card().getByText(text.description)).toBeTruthy();
    const element = screen.getByTestId("includes-ui-card");
    expect(element.compareDocumentPosition(screen.getByText(en.common.assignee)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(element.previousElementSibling).toBeNull();
  });

  it("lets a person with edit rights set an unmarked idea, and the checklist updates without a page reload", async () => {
    const view = await openIdea();
    await screen.findByText("1 error");
    fireEvent.click(screen.getByRole("button", { name: /Submission Checklist/ }));
    expect(screen.getByText(unmarked)).toBeTruthy();
    expect(selected()).toEqual([text.unset]);
    expect(checks()).toBe(1);

    fetchMock.mockResolvedValue(answer([missing]));
    fireEvent.click(card().getByRole("radio", { name: text.yes }));
    // The new answer shows at once, while the save is under way.
    expect(selected()).toEqual([text.yes]);
    expect(card().getByText(text.setBy.person)).toBeTruthy();

    // Only the mark is sent: a title or content with it would log an edit and could overwrite a newer one.
    await waitFor(() => expect(mocks.updateIdea).toHaveBeenCalledExactlyOnceWith({ ideaUuid: IDEA, projectUuid: PROJECT, includesUi: true }));

    await waitFor(() => expect(checks()).toBe(2));
    await waitFor(() => expect(screen.queryByText(unmarked)).toBeNull());
    expect(screen.getByText(/^Idea "Export wizard" includes UI, but no design frame is linked\./)).toBeTruthy();
    // The page reloads its data in place, for "No design needed" on the Designs card.
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.toast.error).not.toHaveBeenCalled();
    view.rerender(page({ ideas: [idea({ includesUi: true, includesUiSetByType: "user" })] }));
    expect(selected()).toEqual([text.yes]);
    expect(card().getByText(text.setBy.person)).toBeTruthy();
  });

  // Once the save and the reload are over, the card shows the idea as the page has it.
  it("shows the answer the reload brings, even when it is not the one that was saved", async () => {
    let landed!: () => void;
    mocks.refresh.mockReturnValueOnce(new Promise<void>((resolve) => { landed = resolve; }));
    const view = await openIdea();
    fireEvent.click(card().getByRole("radio", { name: text.yes }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
    expect(selected()).toEqual([text.yes]);

    view.rerender(page({ ideas: [idea({ includesUi: false, includesUiSetByType: "agent" })] }));
    await act(async () => { landed(); });
    await waitFor(() => expect(selected()).toEqual([text.no]));
    expect(card().getByText(text.setBy.agent)).toBeTruthy();
  });

  it("sends Not set as null", async () => {
    await openIdea({ ideas: [idea({ includesUi: false, includesUiSetByType: "user" })] });
    fireEvent.click(card().getByRole("radio", { name: text.unset }));
    expect(selected()).toEqual([text.unset]);
    expect(card().queryByText(text.setBy.person)).toBeNull();
    await waitFor(() => expect(mocks.updateIdea).toHaveBeenCalledExactlyOnceWith({ ideaUuid: IDEA, projectUuid: PROJECT, includesUi: null }));
  });

  it("follows the page when it reloads the idea, while the panel stays open", async () => {
    const view = await openIdea();
    expect(selected()).toEqual([text.unset]);
    view.rerender(page({ ideas: [idea({ title: "Export wizard v2", includesUi: false, includesUiSetByType: "agent" })] }));
    expect(selected()).toEqual([text.no]);
    expect(card().getByText(text.setBy.agent)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Export wizard v2" })).toBeTruthy();
  });

  it("opens each idea with its own mark", async () => {
    const ideas = [idea(), idea({ uuid: OTHER_IDEA, title: "Audit log", includesUi: false, includesUiSetByType: "user" })];
    await openIdea({ ideas }, "Audit log");
    expect(selected()).toEqual([text.no]);
    fireEvent.click(card().getByRole("radio", { name: text.yes }));
    await waitFor(() => expect(mocks.updateIdea).toHaveBeenCalledExactlyOnceWith({ ideaUuid: OTHER_IDEA, projectUuid: PROJECT, includesUi: true }));
  });

  // The Source Ideas buttons stay reachable by keyboard while the panel is open.
  // The next idea is tried unmarked (the same props as the first one had) and with an answer of its own.
  it.each([
    ["refused", "unmarked", { success: false, error: "" }, { includesUi: null, includesUiSetByType: null }, text.unset],
    ["refused", "marked No", { success: false, error: "" }, { includesUi: false, includesUiSetByType: "agent" }, text.no],
    ["saved", "unmarked", { success: true }, { includesUi: null, includesUiSetByType: null }, text.unset],
    ["saved", "marked No", { success: true }, { includesUi: false, includesUiSetByType: "agent" }, text.no],
  ] as const)("keeps an answer that is still being saved off the next idea that is opened (%s, next idea %s)", async (outcome, _next, result, nextMark, shown) => {
    let release!: (value: unknown) => void;
    mocks.updateIdea.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    await openIdea({ ideas: [idea(), idea({ uuid: OTHER_IDEA, title: "Audit log", ...nextMark })] });
    fireEvent.click(card().getByRole("radio", { name: text.yes }));
    await waitFor(() => expect(selected()).toEqual([text.yes]));

    fireEvent.click(screen.getByRole("button", { name: "Audit log" }));
    await screen.findByRole("heading", { name: "Audit log" });
    expect(selected()).toEqual([shown]);
    // The lock is the Source Ideas card's: it holds on the next idea until the first idea's save has ended.
    const yes = () => card().getByRole("radio", { name: text.yes }) as HTMLButtonElement;
    expect(yes().disabled).toBe(true);
    fireEvent.click(yes());
    expect(mocks.updateIdea).toHaveBeenCalledTimes(1);

    // The first idea's save ends after the switch. The open idea keeps its own answer, and the page still hears of it.
    release(result);
    if (outcome === "refused") await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(en.ideas.updateFailed));
    else await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
    expect(selected()).toEqual([shown]);
    expect(card().queryByText(text.setBy.person)).toBeNull();

    await waitFor(() => expect(yes().disabled).toBe(false));
    fireEvent.click(yes());
    await waitFor(() => expect(mocks.updateIdea).toHaveBeenLastCalledWith({ ideaUuid: OTHER_IDEA, projectUuid: PROJECT, includesUi: true }));
  });

  it("puts the answer back, says so, and leaves the checklist alone when the save is refused", async () => {
    mocks.updateIdea.mockResolvedValue({ success: false, error: "" });
    await openIdea({ ideas: [idea({ includesUi: true, includesUiSetByType: "agent" })] });
    await screen.findByText("1 error");
    fireEvent.click(card().getByRole("radio", { name: text.no }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(en.ideas.updateFailed));
    expect(selected()).toEqual([text.yes]);
    expect(card().getByText(text.setBy.agent)).toBeTruthy();
    expect(checks()).toBe(1);
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("shows the server's reason when it gives one", async () => {
    mocks.updateIdea.mockResolvedValue({ success: false, error: "Permission denied" });
    await openIdea();
    fireEvent.click(card().getByRole("radio", { name: text.yes }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("Permission denied"));
    expect(selected()).toEqual([text.unset]);
  });

  // The save may have landed though its answer was lost, so the page reloads and the card shows what is stored.
  it("says so and reloads the page when the save gets no answer, then shows the answer the reload brings", async () => {
    mocks.updateIdea.mockRejectedValue(new Error("offline"));
    const view = await openIdea({ ideas: [idea({ includesUi: true, includesUiSetByType: "agent" })] });
    await screen.findByText("1 error");
    fireEvent.click(card().getByRole("radio", { name: text.no }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(en.ideas.updateFailed));
    expect(selected()).toEqual([text.yes]);
    expect(card().getByText(text.setBy.agent)).toBeTruthy();
    await waitFor(() => expect((card().getByRole("radio", { name: text.no }) as HTMLButtonElement).disabled).toBe(false));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(checks()).toBe(2));

    view.rerender(page({ ideas: [idea({ includesUi: false, includesUiSetByType: "user" })] }));
    expect(selected()).toEqual([text.no]);
    expect(card().getByText(text.setBy.person)).toBeTruthy();
  });

  it("puts back the stored answer, not the one shown at the click, when the page reloaded during a refused save", async () => {
    let release!: (value: unknown) => void;
    mocks.updateIdea.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const view = await openIdea();
    fireEvent.click(card().getByRole("radio", { name: text.yes }));
    await waitFor(() => expect(selected()).toEqual([text.yes]));
    view.rerender(page({ ideas: [idea({ includesUi: false, includesUiSetByType: "agent" })] }));
    expect(selected()).toEqual([text.yes]);

    release({ success: false, error: "" });
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(en.ideas.updateFailed));
    await waitFor(() => expect(selected()).toEqual([text.no]));
    expect(card().getByText(text.setBy.agent)).toBeTruthy();
  });

  it("locks the card while a save is under way", async () => {
    let release!: (value: unknown) => void;
    mocks.updateIdea.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    await openIdea();
    fireEvent.click(card().getByRole("radio", { name: text.yes }));
    await waitFor(() => expect((card().getByRole("radio", { name: text.no }) as HTMLButtonElement).disabled).toBe(true));
    release({ success: true });
    await waitFor(() => expect((card().getByRole("radio", { name: text.no }) as HTMLButtonElement).disabled).toBe(false));
  });

  // The reload brings the saved answer. A second answer chosen before it landed would be overwritten by it.
  // Here `refresh` returns a promise to hold the reload open. In the app it returns nothing and the wait is Next's
  // own; that the card unlocks with the reloaded page was measured in a browser (see the PR).
  it("stays locked after the save until the page's reload has landed", async () => {
    let landed!: () => void;
    mocks.refresh.mockReturnValueOnce(new Promise<void>((resolve) => { landed = resolve; }));
    const view = await openIdea();
    fireEvent.click(card().getByRole("radio", { name: text.yes }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
    const no = () => card().getByRole("radio", { name: text.no }) as HTMLButtonElement;
    expect(no().disabled).toBe(true);
    fireEvent.click(no());
    expect(mocks.updateIdea).toHaveBeenCalledTimes(1);

    view.rerender(page({ ideas: [idea({ includesUi: true, includesUiSetByType: "user" })] }));
    await act(async () => { landed(); });
    await waitFor(() => expect(no().disabled).toBe(false));
    expect(selected()).toEqual([text.yes]);

    fireEvent.click(no());
    expect(selected()).toEqual([text.no]);
    await waitFor(() => expect(mocks.updateIdea).toHaveBeenLastCalledWith({ ideaUuid: IDEA, projectUuid: PROJECT, includesUi: false }));
  });

  // The lock is the Source Ideas card's, not the panel's: a panel closed and opened again does not unlock the card.
  it.each([
    ["the save is under way", "save"],
    ["the page's reload has not landed", "reload"],
  ] as const)("stays locked on a panel closed and opened again while %s", async (_when, stage) => {
    let saved!: (value: unknown) => void;
    let landed!: () => void;
    if (stage === "save") mocks.updateIdea.mockReturnValueOnce(new Promise((resolve) => { saved = resolve; }));
    else mocks.refresh.mockReturnValueOnce(new Promise<void>((resolve) => { landed = resolve; }));
    const view = await openIdea();
    fireEvent.click(card().getByRole("radio", { name: text.yes }));
    if (stage === "reload") await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));

    fireEvent.click(document.querySelector("div.fixed.inset-0")!);
    expect(screen.queryByTestId("includes-ui-card")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Export wizard" }));
    await screen.findByText(en.common.assignee);
    const no = () => card().getByRole("radio", { name: text.no }) as HTMLButtonElement;
    expect(no().disabled).toBe(true);
    fireEvent.click(no());
    expect(mocks.updateIdea).toHaveBeenCalledTimes(1);

    if (stage === "save") await act(async () => { saved({ success: true }); });
    view.rerender(page({ ideas: [idea({ includesUi: true, includesUiSetByType: "user" })] }));
    if (stage === "reload") await act(async () => { landed(); });
    await waitFor(() => expect(no().disabled).toBe(false));
    expect(selected()).toEqual([text.yes]);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ includesUi: true, includesUiSetByType: "user" }, text.yes, text.setByReadOnly.person],
    [{ includesUi: false, includesUiSetByType: "agent" }, text.no, text.setByReadOnly.agent],
    [{ includesUi: null, includesUiSetByType: null }, text.unset, null],
  ] as const)("is read-only without edit rights: %o", async (mark, label, setBy) => {
    await openIdea({ accessLevel: "viewer", ideas: [idea({ ...mark, canSetUiMark: false })] });
    expect(card().queryByRole("radio")).toBeNull();
    expect(card().getByText(label)).toBeTruthy();
    if (setBy) expect(card().getByText(setBy)).toBeTruthy();
    else for (const line of [...Object.values(text.setBy), ...Object.values(text.setByReadOnly)]) expect(card().queryByText(line)).toBeNull();
    expect(mocks.updateIdea).not.toHaveBeenCalled();
  });

  // An input idea can live in another project. The mark is saved under that project's rights.
  it("is read-only for an editor of the proposal's project who cannot edit the idea's own project", async () => {
    await openIdea({ accessLevel: "editor", ideas: [idea({ canSetUiMark: false })] });
    expect(card().queryByRole("radio")).toBeNull();
    expect(card().getByText(text.unset)).toBeTruthy();
  });

  it("is read-only when the page gives no edit right for the idea", async () => {
    await openIdea({ accessLevel: "admin", ideas: [idea({ canSetUiMark: undefined as unknown as boolean })] });
    expect(card().queryByRole("radio")).toBeNull();
    expect(card().getByText(text.unset)).toBeTruthy();
  });

  it("can be set by a viewer of the proposal's project who can edit the idea's own project", async () => {
    await openIdea({ accessLevel: "viewer", ideas: [idea({ canSetUiMark: true })] });
    fireEvent.click(card().getByRole("radio", { name: text.yes }));
    await waitFor(() => expect(mocks.updateIdea).toHaveBeenCalledWith({ ideaUuid: IDEA, projectUuid: PROJECT, includesUi: true }));
  });
});
