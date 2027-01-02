// @vitest-environment jsdom
// The shared question panel on a Task target: load, answer, resolve and withdraw through the generic actions.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../messages/en.json";
import zhMessages from "../../../messages/zh.json";
import { ProjectAccessProvider } from "@/contexts/project-access-context";

const mocks = vi.hoisted(() => ({
  getRounds: vi.fn(),
  answer: vi.fn(),
  resolve: vi.fn(),
  withdraw: vi.fn(),
  answerElaboration: vi.fn(),
  onEntityEvent: null as null | (() => void),
}));

vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityEvent: (_type: string, _uuid: string, cb: () => void) => { mocks.onEntityEvent = cb; },
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({
  getQuestionRoundsAction: mocks.getRounds,
  answerQuestionRoundAction: mocks.answer,
  resolveQuestionRoundAction: mocks.resolve,
  withdrawQuestionRoundAction: mocks.withdraw,
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/elaboration-actions", () => ({
  submitElaborationAnswersAction: mocks.answerElaboration,
}));
const pendingList = vi.hoisted(() => ({ refreshAll: vi.fn() }));
vi.mock("@/contexts/pending-count-context", () => ({
  usePendingCount: () => ({ count: 0, generation: 0, refresh: vi.fn(), refreshAll: pendingList.refreshAll }),
}));

import { QuestionRoundsSection } from "@/components/question-rounds-section";
import { ElaborationPanel } from "@/components/elaboration-panel";

const OPENER = "agent-opener";

function question(answer: null | { selectedOptionId: string }) {
  return {
    uuid: "q-row", questionId: "q1", text: "Which levels?", category: "functional", required: true,
    options: [{ id: "a", label: "Three" }, { id: "b", label: "Two" }],
    answer: answer && { ...answer, customText: null, answeredAt: "2026-12-10T00:00:00Z", answeredBy: { type: "user", uuid: "u" } },
    issue: null,
  };
}

function round(status: string, overrides: Record<string, unknown> = {}) {
  return {
    uuid: `r-${status}`, targetType: "task", targetUuid: "task-1", roundNumber: 2, status, isAppended: false,
    createdBy: { type: "agent", uuid: OPENER }, addressees: [], validatedAt: null, resolvedAt: null,
    resolvedByUuid: null, withdrawnAt: null, createdAt: "2026-12-10T00:00:00Z",
    questions: [question(status === "pending_answers" ? null : { selectedOptionId: "a" })],
    ...overrides,
  };
}

function loaded(rounds: ReturnType<typeof round>[], viewer = "user-1") {
  const open = rounds.find((r) => r.status === "pending_answers" || r.status === "answered");
  return { success: true, data: { rounds, open: !!open, pendingRoundUuid: open?.uuid ?? null, viewer: { type: "user", uuid: viewer } } };
}

function renderSection(onOpenRoundChange = vi.fn(), level: "editor" | "viewer" = "editor", locale: "en" | "zh" = "en") {
  render(
    <NextIntlClientProvider locale={locale} messages={locale === "zh" ? zhMessages : messages}>
      <ProjectAccessProvider accessLevel={level}>
        <QuestionRoundsSection targetType="task" targetUuid="task-1" onOpenRoundChange={onOpenRoundChange} />
      </ProjectAccessProvider>
    </NextIntlClientProvider>,
  );
  return onOpenRoundChange;
}

describe("QuestionRoundsSection on a Task", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it("renders nothing and reports no open round when the task has no rounds", async () => {
    mocks.getRounds.mockResolvedValue(loaded([]));
    const onState = renderSection();
    await waitFor(() => expect(onState).toHaveBeenLastCalledWith(null));
    expect(mocks.getRounds).toHaveBeenCalledWith("task", "task-1");
    expect(screen.queryByTestId("question-rounds-section")).toBeNull();
  });

  it("shows the Questions title and answers through the generic action, not the Idea one", async () => {
    mocks.getRounds.mockResolvedValue(loaded([round("pending_answers")]));
    mocks.answer.mockResolvedValue({ success: true, data: round("answered") });
    const onState = renderSection();

    expect(await screen.findByText(messages.questions.title)).toBeTruthy();
    expect(screen.queryByText(messages.elaboration.title)).toBeNull();
    expect(onState).toHaveBeenLastCalledWith(2);

    await userEvent.click(screen.getByText("Three"));
    await userEvent.click(screen.getByRole("button", { name: messages.elaboration.submitAnswers }));
    expect(mocks.answer).toHaveBeenCalledWith("task", "task-1", "r-pending_answers", [
      { questionId: "q1", selectedOptionId: "a", customText: null },
    ]);
    expect(mocks.answerElaboration).not.toHaveBeenCalled();
    expect(mocks.getRounds).toHaveBeenCalledTimes(2);
  });

  it("lets the opener resolve an answered round", async () => {
    mocks.getRounds.mockResolvedValue(loaded([round("answered")], OPENER));
    mocks.resolve.mockResolvedValue({ success: true, data: round("resolved") });
    renderSection();

    await userEvent.click(await screen.findByRole("button", { name: messages.questions.resolve }));
    expect(mocks.resolve).toHaveBeenCalledWith("task", "task-1", "r-answered");
  });

  it("lets the opener withdraw a pending round after confirming", async () => {
    mocks.getRounds.mockResolvedValue(loaded([round("pending_answers")], OPENER));
    mocks.withdraw.mockResolvedValue({ success: true, data: round("withdrawn") });
    renderSection();

    expect(await screen.findByRole("button", { name: messages.questions.withdraw })).toBeTruthy();
    // Resolve needs every required answer first.
    expect(screen.queryByRole("button", { name: messages.questions.resolve })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: messages.questions.withdraw }));
    expect(mocks.withdraw).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(dialog.querySelector("button:last-of-type") as HTMLElement);
    expect(mocks.withdraw).toHaveBeenCalledWith("task", "task-1", "r-pending_answers");
  });

  it("unblocks the host when the first lookup rejects", async () => {
    mocks.getRounds.mockRejectedValue(new Error("network"));
    const onState = renderSection();
    await waitFor(() => expect(onState).toHaveBeenLastCalledWith(null));
  });

  it("keeps a known open round when a later lookup fails", async () => {
    mocks.getRounds.mockResolvedValueOnce(loaded([round("pending_answers")]));
    const onState = renderSection();
    await waitFor(() => expect(onState).toHaveBeenLastCalledWith(2));
    mocks.getRounds.mockResolvedValueOnce({ success: false, error: "x" });
    await act(async () => mocks.onEntityEvent?.());
    await waitFor(() => expect(mocks.getRounds).toHaveBeenCalledTimes(2));
    expect(onState).toHaveBeenLastCalledWith(2);
  });

  it("ignores a late response for the previous target after a soft navigation", async () => {
    let finish: (v: unknown) => void = () => {};
    mocks.getRounds.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    mocks.getRounds.mockResolvedValueOnce(loaded([]));
    const onState = vi.fn();
    const ui = (uuid: string) => (
      <NextIntlClientProvider locale="en" messages={messages}>
        <ProjectAccessProvider accessLevel="editor">
          <QuestionRoundsSection targetType="task" targetUuid={uuid} onOpenRoundChange={onState} />
        </ProjectAccessProvider>
      </NextIntlClientProvider>
    );
    const view = render(ui("task-1"));
    view.rerender(ui("task-2"));
    await waitFor(() => expect(onState).toHaveBeenLastCalledWith(null));
    await act(async () => finish(loaded([round("pending_answers")])));
    expect(screen.queryByTestId("question-rounds-section")).toBeNull();
    expect(onState).not.toHaveBeenCalledWith(2);
  });

  it.each([
    ["UNAUTHORIZED", zhMessages.questions.errorUnauthorized],
    ["ACCESS_DENIED", zhMessages.questions.errorAccessDenied],
    ["NOT_FOUND", zhMessages.questions.errorTargetNotFound],
    ["NOT_OWNER", zhMessages.questions.errorNotOwner],
    ["ROUND_CLOSED", zhMessages.questions.errorRoundClosed],
    ["FAILED", zhMessages.questions.resolveFailed],
    ["INVALID_PARAM", zhMessages.questions.resolveFailed],
  ])("translates a %s resolve refusal instead of showing the server's English", async (code, shown) => {
    mocks.getRounds.mockResolvedValue(loaded([round("answered")], OPENER));
    mocks.resolve.mockResolvedValue({ success: false, code, error: "English server text" });
    renderSection(vi.fn(), "editor", "zh");
    await userEvent.click(await screen.findByRole("button", { name: zhMessages.questions.resolve }));
    expect(await screen.findByText(shown)).toBeTruthy();
    expect(screen.queryByText("English server text")).toBeNull();
  });

  it("ignores an older reply that lands after a newer one for the same task", async () => {
    const replies: ((value: unknown) => void)[] = [];
    mocks.getRounds.mockImplementation(() => new Promise((resolve) => { replies.push(resolve); }));
    const onState = renderSection();
    act(() => mocks.onEntityEvent?.());
    expect(replies).toHaveLength(2);
    await act(async () => replies[1](loaded([round("resolved")])));
    expect(onState).toHaveBeenLastCalledWith(null);
    await act(async () => replies[0](loaded([round("pending_answers")])));
    expect(onState).toHaveBeenLastCalledWith(null);
    expect(onState).not.toHaveBeenCalledWith(2);
  });

  it("translates a withdraw refusal", async () => {
    mocks.getRounds.mockResolvedValue(loaded([round("pending_answers")], OPENER));
    mocks.withdraw.mockResolvedValue({ success: false, code: "ROUND_NOT_FOUND", error: "English server text" });
    renderSection(vi.fn(), "editor", "zh");
    await userEvent.click(await screen.findByRole("button", { name: zhMessages.questions.withdraw }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(dialog.querySelector("button:last-of-type") as HTMLElement);
    expect(await screen.findByText(zhMessages.questions.errorRoundNotFound)).toBeTruthy();
  });

  it.each([
    ["ROUND_CLOSED", zhMessages.questions.errorRoundClosed],
    ["INVALID_PARAM", zhMessages.elaboration.submitFailed],
  ])("translates a %s answer refusal", async (code, shown) => {
    mocks.getRounds.mockResolvedValue(loaded([round("pending_answers")]));
    mocks.answer.mockResolvedValue({ success: false, code, error: "English server text" });
    renderSection(vi.fn(), "editor", "zh");
    await userEvent.click(await screen.findByText("Three"));
    await userEvent.click(screen.getByRole("button", { name: zhMessages.elaboration.submitAnswers }));
    expect(await screen.findByText(shown)).toBeTruthy();
    expect(screen.queryByText("English server text")).toBeNull();
  });

  it("hides resolve and withdraw from anyone but the opener", async () => {
    mocks.getRounds.mockResolvedValue(loaded([round("answered")], "someone-else"));
    renderSection();
    expect(await screen.findByText(messages.questions.title)).toBeTruthy();
    expect(screen.queryByRole("button", { name: messages.questions.resolve })).toBeNull();
    expect(screen.queryByRole("button", { name: messages.questions.withdraw })).toBeNull();
  });

  it("hides resolve and withdraw from an opener with view-only access", async () => {
    mocks.getRounds.mockResolvedValue(loaded([round("answered")], OPENER));
    renderSection(vi.fn(), "viewer");
    expect(await screen.findByText(messages.questions.title)).toBeTruthy();
    expect(screen.queryByRole("button", { name: messages.questions.withdraw })).toBeNull();
  });

  it("labels closed rounds and reports no open round", async () => {
    mocks.getRounds.mockResolvedValue(loaded([
      round("resolved", { uuid: "r1", roundNumber: 1 }),
      round("withdrawn", { uuid: "r2", roundNumber: 2 }),
    ], OPENER));
    const onState = renderSection();
    expect(await screen.findByText(messages.questions.statusResolved)).toBeTruthy();
    expect(screen.getByText(messages.questions.statusWithdrawn)).toBeTruthy();
    expect(screen.queryByRole("button", { name: messages.questions.withdraw })).toBeNull();
    expect(onState).toHaveBeenLastCalledWith(null);
  });

  it("leaves a withdrawn round's questions out of the answered counter", async () => {
    mocks.getRounds.mockResolvedValue(loaded([
      round("resolved", { uuid: "r1", roundNumber: 1 }),
      round("withdrawn", { uuid: "r2", roundNumber: 2, questions: [question(null)] }),
    ], OPENER));
    renderSection();
    expect(await screen.findByText("1 of 1 answered")).toBeTruthy();
  });

  it("reloads when the task changes in realtime", async () => {
    mocks.getRounds.mockResolvedValue(loaded([]));
    renderSection();
    await waitFor(() => expect(mocks.getRounds).toHaveBeenCalledTimes(1));
    mocks.getRounds.mockResolvedValue(loaded([round("pending_answers")]));
    mocks.onEntityEvent!();
    expect(await screen.findByText(messages.questions.title)).toBeTruthy();
  });
});

describe("ElaborationPanel on an Idea", () => {
  afterEach(cleanup);

  it("keeps the elaboration title and answer action, with no opener controls", async () => {
    mocks.answerElaboration.mockResolvedValue({ success: true });
    const elaboration = {
      summary: { totalQuestions: 1, answeredQuestions: 0 },
      rounds: [round("pending_answers", { targetType: "idea", targetUuid: "idea-1" })],
    } as never;
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ProjectAccessProvider accessLevel="editor">
          <ElaborationPanel targetType="idea" targetUuid="idea-1" elaboration={elaboration} viewerUuid={OPENER} />
        </ProjectAccessProvider>
      </NextIntlClientProvider>,
    );
    expect(screen.getByText(messages.elaboration.title)).toBeTruthy();
    expect(screen.queryByRole("button", { name: messages.questions.withdraw })).toBeNull();
    await userEvent.click(screen.getByText("Three"));
    await userEvent.click(screen.getByRole("button", { name: messages.elaboration.submitAnswers }));
    expect(mocks.answerElaboration).toHaveBeenCalledWith("idea-1", "r-pending_answers", [
      { questionId: "q1", selectedOptionId: "a", customText: null },
    ]);
    expect(mocks.answer).not.toHaveBeenCalled();
  });
});

describe("answers and the Pending page", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  const onTask = () => (
    <NextIntlClientProvider locale="en" messages={messages}>
      <ProjectAccessProvider accessLevel="editor">
        <QuestionRoundsSection targetType="task" targetUuid="task-1" onOpenRoundChange={vi.fn()} />
      </ProjectAccessProvider>
    </NextIntlClientProvider>
  );
  const onIdea = () => (
    <NextIntlClientProvider locale="en" messages={messages}>
      <ProjectAccessProvider accessLevel="editor">
        <ElaborationPanel
          targetType="idea"
          targetUuid="idea-1"
          elaboration={{ summary: { totalQuestions: 1, answeredQuestions: 0 }, rounds: [round("pending_answers", { targetType: "idea", targetUuid: "idea-1" })] } as never}
          viewerUuid={OPENER}
        />
      </ProjectAccessProvider>
    </NextIntlClientProvider>
  );
  /** Answers the open round. The save stays open until the returned function is called. */
  async function answerWithOpenSave(kind: "task" | "idea") {
    let finish: (result: unknown) => void = () => {};
    const save = kind === "task" ? mocks.answer : mocks.answerElaboration;
    save.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    mocks.getRounds.mockResolvedValue(loaded([round("pending_answers")]));
    const view = render(kind === "task" ? onTask() : onIdea());
    await userEvent.click(await screen.findByText("Three"));
    await userEvent.click(screen.getByRole("button", { name: messages.elaboration.submitAnswers }));
    expect(save).toHaveBeenCalledTimes(1);
    return { view, finish };
  }

  it.each(["task", "idea"] as const)("has the Pending page read its list again after the answers to a round of kind %s, also when the page was left during the save", async (kind) => {
    const { view, finish } = await answerWithOpenSave(kind);
    expect(pendingList.refreshAll).not.toHaveBeenCalled();
    // The person goes to the Pending page while the answers are being saved.
    view.unmount();
    await act(async () => finish({ success: true, data: round("answered") }));
    expect(pendingList.refreshAll).toHaveBeenCalledTimes(1);
  });

  it.each(["task", "idea"] as const)("leaves the Pending list alone when the answers to a round of kind %s are refused", async (kind) => {
    const { finish } = await answerWithOpenSave(kind);
    await act(async () => finish({ success: false, error: "refused" }));
    expect(pendingList.refreshAll).not.toHaveBeenCalled();
  });
});
