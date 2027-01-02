// @vitest-environment jsdom
//
// The task panel's Activity list: who handed the task from whom to whom, who released it, and the reason.
// Also who verified a finished task, in the header.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";
import ja from "../../../../../../../messages/ja.json";
import ko from "../../../../../../../messages/ko.json";
import zh from "../../../../../../../messages/zh.json";

const mocks = vi.hoisted(() => ({ activities: vi.fn() }));

vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({
  getOpenQuestionTargetsAction: vi.fn(async () => ({ success: true, data: [] })),
  getQuestionRoundsAction: vi.fn(async () => ({ success: true, data: { rounds: [], open: false, pendingRoundUuid: null, viewer: { type: "user", uuid: "u" } } })),
}));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {}, useRealtimeEntityTypeEvent: () => {} }));
vi.mock("../[taskUuid]/actions", () => ({
  updateTaskStatusAction: vi.fn(), createTaskAction: vi.fn(), updateTaskFieldsAction: vi.fn(), deleteTaskAction: vi.fn(),
  getTaskIdeaOptionsAction: vi.fn(async () => ({ success: true, data: [], hasMore: false })),
}));
vi.mock("../[taskUuid]/criteria-actions", () => ({
  markCriteriaAction: vi.fn(), selfCheckCriteriaAction: vi.fn(), resetCriterionAction: vi.fn(),
}));
vi.mock("../[taskUuid]/activity-actions", () => ({ getTaskActivitiesAction: mocks.activities }));
vi.mock("../[taskUuid]/source-actions", () => ({
  getTaskSourceAction: vi.fn(async () => null), getTaskIdeaSourceAction: vi.fn(async () => null),
}));
vi.mock("../[taskUuid]/dependency-actions", () => ({
  getTaskDependenciesAction: vi.fn().mockResolvedValue({ dependsOn: [], dependedBy: [] }),
  addTaskDependencyAction: vi.fn(),
  removeTaskDependencyAction: vi.fn(),
  getProjectTasksForDependencyAction: vi.fn().mockResolvedValue({ tasks: [] }),
}));
vi.mock("../session-actions", () => ({ getTaskSessionsAction: vi.fn().mockResolvedValue({ success: true, data: [] }) }));
vi.mock("../assign-task-modal", () => ({ AssignTaskModal: () => null }));
vi.mock("@/components/unified-comments", () => ({ UnifiedComments: () => null }));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => null }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/mention-renderer", () => ({ ContentWithMentions: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { formatDateTime } from "@/lib/format-date";
import { TaskDetailPanel } from "../task-detail-panel";

const task = {
  uuid: "task-1", title: "Build it", description: null, status: "open", priority: "medium", storyPoints: null,
  proposalUuid: null, ideaUuid: null, acceptanceCriteriaItems: [], assignee: null,
};
const row = (uuid: string, action: string, value: unknown = null) => ({
  uuid, targetType: "task", targetUuid: "task-1", action, actorType: "user", actorName: "Billie", actorUuid: "user-1", value,
  createdAt: new Date().toISOString(),
});
const REASON = "Homer reached its plan limit\nRiker is free";
const previous = { previousAssigneeType: "agent", previousAssigneeUuid: "a-homer", previousAssigneeName: "Homer" };
const handedOff = { from: "in_progress", to: "assigned", ...previous, assigneeType: "agent", assigneeUuid: "a-riker", agentUuid: "a-riker", assigneeName: "Riker", reason: REASON, commentUuid: "c-1" };

function renderPanel(messages: typeof en, locale: string, status = task.status) {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <TaskDetailPanel task={{ ...task, status }} projectUuid="project-1" currentUserUuid="user-1" onClose={vi.fn()} urlTab="activity" />
    </NextIntlClientProvider>,
  );
}
const fill = (text: string, values: Record<string, string>) =>
  Object.entries(values).reduce((line, [key, value]) => line.replace(`{${key}}`, value), text);

beforeEach(() => {
  window.localStorage.clear();
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

describe("hand-offs and releases in the Activity list", () => {
  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)("says who, from whom, to whom and why, in %s", async (locale, messages) => {
    mocks.activities.mockResolvedValue({ activities: [
      row("a-1", "handed_off", handedOff),
      row("a-2", "released", { from: "in_progress", to: "open", ...previous, reason: "Nobody is free" }),
    ] });
    renderPanel(messages as typeof en, locale);

    const texts = messages.activity;
    expect(await screen.findByText(fill(texts.taskHandedOff, { actor: "Billie", from: "Homer", to: "Riker" }))).toBeTruthy();
    expect(screen.getByText(fill(texts.taskReleasedFrom, { actor: "Billie", from: "Homer" }))).toBeTruthy();
    // The reason keeps its line break.
    const reason = screen.getByText((_content, node) => node?.textContent === fill(texts.taskHandoffReason, { reason: REASON }));
    expect(reason.className).toContain("whitespace-pre-wrap");
    expect(screen.getByText(fill(texts.taskHandoffReason, { reason: "Nobody is free" }))).toBeTruthy();
  });

  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)("shows the old and the new set of a task that was moved, in %s", async (locale, messages) => {
    const library = { uuid: "s-1", position: 1, title: "Library" };
    const app = { uuid: "s-2", position: 2, title: "App" };
    mocks.activities.mockResolvedValue({ activities: [
      row("a-1", "task_set_changed", { from: library, to: app }),
      row("a-2", "task_set_changed", { from: null, to: app }),
      // A row of another shape names the action and no set.
      row("a-3", "task_set_changed", { to: "App" }),
    ] });
    renderPanel(messages as typeof en, locale);

    const texts = messages.activity;
    const sets = { fromPosition: "1", fromTitle: "Library", toPosition: "2", toTitle: "App" };
    expect(await screen.findByText(fill(texts.taskSetChanged, { actor: "Billie", ...sets }))).toBeTruthy();
    expect(screen.getByText(fill(texts.taskSetPut, { actor: "Billie", ...sets }))).toBeTruthy();
    expect(screen.getByText("Billie: task_set_changed")).toBeTruthy();
  });

  it("leaves out a previous owner the task no longer had", async () => {
    const none = { previousAssigneeType: null, previousAssigneeUuid: null, previousAssigneeName: null };
    mocks.activities.mockResolvedValue({ activities: [
      row("a-1", "handed_off", { ...handedOff, ...none }),
      row("a-2", "released", { from: "in_progress", to: "open", ...none, reason: "Nobody is free" }),
    ] });
    renderPanel(en, "en");

    expect(await screen.findByText("Billie handed this task to Riker")).toBeTruthy();
    expect(screen.getByText("Billie released this task")).toBeTruthy();
    expect(screen.getByText("Reason: Nobody is free")).toBeTruthy();
  });

  it("shows the release of an assigned task as a translated line without a reason, under both stored names", async () => {
    mocks.activities.mockResolvedValue({ activities: [row("a-1", "released"), row("a-2", "task_released")] });
    renderPanel(en, "en");

    expect(await screen.findAllByText("Billie released this task")).toHaveLength(2);
    expect(screen.queryByText(/Reason:/)).toBeNull();
  });

  it("reads a value that is stored as text", async () => {
    mocks.activities.mockResolvedValue({ activities: [row("a-1", "handed_off", JSON.stringify(handedOff)), row("a-2", "handed_off", "not json")] });
    renderPanel(en, "en");

    expect(await screen.findByText("Billie handed this task from Homer to Riker")).toBeTruthy();
    expect(screen.getByText("Billie: handed_off")).toBeTruthy();
  });
});

it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)(
  "localizes a scheduled task assignment in %s",
  async (locale, messages) => {
    mocks.activities.mockResolvedValue({
      activities: [{ ...row("a-1", "assigned"), actorType: "system", actorName: "System" }],
    });
    renderPanel(messages as typeof en, locale);

    expect(await screen.findByText(fill(messages.activity.taskAssignedBy, { actor: messages.common.system }))).toBeTruthy();
  },
);

describe("blocks in the Activity list", () => {
  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)("says who set, changed or cleared the flag, or that the end time was reached or a pull request merged, in %s", async (locale, messages) => {
    const until = "2030-01-05T08:00:00.000Z";
    mocks.activities.mockResolvedValue({ activities: [
      row("a-1", "blocked", { reason: "The new logo is missing", waitingOn: { type: "agent", uuid: "a-1", name: "Marvin" }, until }),
      row("a-2", "block_changed", { reason: "The logo needs a dark version", waitingOn: null, until: null }),
      row("a-3", "unblocked", { reason: "manual", previousReason: "Old reason" }),
      { ...row("a-4", "unblocked", { reason: "end_time", previousReason: "Old reason" }), actorType: "system", actorName: "System" },
      { ...row("a-5", "unblocked", { reason: "pull_request_merged", pullRequest: "acme/web#12", previousReason: "Old reason" }), actorType: "system", actorName: "System" },
    ] });
    renderPanel(messages as typeof en, locale);

    const texts = messages.activity;
    expect(await screen.findByText(fill(texts.taskBlocked, { actor: "Billie" }))).toBeTruthy();
    expect(screen.getByText(fill(texts.taskHandoffReason, { reason: "The new logo is missing" }))).toBeTruthy();
    expect(screen.getByText(`${fill(texts.taskBlockWaitingOn, { name: "Marvin" })} · ${fill(texts.taskBlockUntil, { time: formatDateTime(until) })}`)).toBeTruthy();
    expect(screen.getByText(fill(texts.taskBlockChanged, { actor: "Billie" }))).toBeTruthy();
    expect(screen.getByText(fill(texts.taskHandoffReason, { reason: "The logo needs a dark version" }))).toBeTruthy();
    expect(screen.getByText(fill(texts.taskUnblocked, { actor: "Billie" }))).toBeTruthy();
    expect(screen.getByText(texts.taskUnblockedAtEndTime)).toBeTruthy();
    expect(screen.getByText(fill(texts.taskUnblockedByMerge, { pullRequest: "acme/web#12" }))).toBeTruthy();
    expect(screen.queryByText(/Old reason|end_time|System/)).toBeNull();
  });
});

describe("who verified the task, in the header", () => {
  const verified = (verifier: unknown) => mocks.activities.mockResolvedValue({ activities: [], total: 0, verifier });

  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)("names a person, or an agent and its owner, in %s", async (locale, messages) => {
    verified({ name: "Billie", ownerName: null });
    renderPanel(messages as typeof en, locale, "done");
    expect((await screen.findByTestId("task-verified-by")).textContent).toBe(fill(messages.tasks.verifiedBy, { name: "Billie" }));
    cleanup();

    verified({ name: "Homer", ownerName: "Dana" });
    renderPanel(messages as typeof en, locale, "done");
    expect((await screen.findByTestId("task-verified-by")).textContent)
      .toBe(fill(messages.tasks.verifiedByOnDelegation, { name: "Homer", owner: "Dana" }));
  });

  it("reads it once the open task becomes done, and shows nothing before", async () => {
    verified({ name: "Billie", ownerName: null });
    const { rerender } = renderPanel(en, "en", "to_verify");
    await screen.findByText(en.common.noActivity);
    expect(screen.queryByTestId("task-verified-by")).toBeNull();

    const calls = mocks.activities.mock.calls.length;
    rerender(
      <NextIntlClientProvider locale="en" messages={en}>
        <TaskDetailPanel task={{ ...task, status: "done" }} projectUuid="project-1" currentUserUuid="user-1" onClose={vi.fn()} urlTab="activity" />
      </NextIntlClientProvider>,
    );
    expect((await screen.findByTestId("task-verified-by")).textContent).toBe("Verified by Billie");
    expect(mocks.activities.mock.calls.length).toBe(calls + 1);
  });

  it("shows nothing when the verifier is not known", async () => {
    verified(null);
    renderPanel(en, "en", "done");
    await screen.findByText(en.common.noActivity);
    expect(screen.queryByTestId("task-verified-by")).toBeNull();
  });
});

describe("a created task and a recorded branch in the Activity list", () => {
  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)("are written out, not shown as the stored name, in %s", async (locale, messages) => {
    mocks.activities.mockResolvedValue({ activities: [
      row("a-1", "branch_recorded", { repo: "northwind-studio/website", branch: "feat/avif-fallback" }),
      // An agent's tool stores "created", the page of a person "task_created".
      row("a-2", "created", { title: "Build it" }),
      row("a-3", "task_created"),
    ] });
    renderPanel(messages as typeof en, locale);

    const texts = messages.activity;
    expect(await screen.findByText(fill(texts.taskBranchRecorded, { actor: "Billie" }))).toBeTruthy();
    expect(screen.getAllByText(fill(texts.taskCreated, { actor: "Billie" }))).toHaveLength(2);
    expect(screen.queryByText(/branch_recorded|: created|task_created/)).toBeNull();
  });

  it("reads as in the approved picture in English", () => {
    expect(fill(en.activity.taskBranchRecorded, { actor: "Scout" })).toBe("Scout recorded a branch");
    expect(fill(en.activity.taskCreated, { actor: "Atlas" })).toBe("Atlas created this task");
  });

  it("gives each entry the dot of its action in Activity", async () => {
    mocks.activities.mockResolvedValue({ activities: [
      row("a-1", "branch_recorded"), row("a-2", "created"), row("a-3", "approval_requested"), row("a-4", "handed_off", handedOff),
      row("a-5", "task_completed"),
    ] });
    const { container } = renderPanel(en, "en");
    await screen.findByText("Billie recorded a branch");
    const dots = [...container.querySelectorAll("div.h-2.w-2.rounded-full")].map((dot) => dot.className.split(" ").find((name) => name.startsWith("bg-")));
    expect(dots).toEqual(["bg-success-text", "bg-success-text", "bg-warning-text", "bg-info-text", "bg-status-done-text"]);
  });
});
