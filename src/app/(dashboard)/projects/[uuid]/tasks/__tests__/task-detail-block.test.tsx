// @vitest-environment jsdom
// The task panel's flag: who sees it, and how an editor sets, changes and clears it.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";
import ja from "../../../../../../../messages/ja.json";
import ko from "../../../../../../../messages/ko.json";
import zh from "../../../../../../../messages/zh.json";

const mocks = vi.hoisted(() => ({
  save: vi.fn(), activities: vi.fn(), refresh: vi.fn(), fetch: vi.fn(), canEdit: true,
  taskEvent: null as null | (() => Promise<void>),
}));

vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({
  getOpenQuestionTargetsAction: vi.fn(async () => ({ success: true, data: [] })),
  getQuestionRoundsAction: vi.fn(async () => ({ success: true, data: { rounds: [], open: false, pendingRoundUuid: null, viewer: { type: "user", uuid: "u" } } })),
}));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityEvent: () => {},
  useRealtimeEntityTypeEvent: (type: string, callback: () => Promise<void>) => { if (type === "task") mocks.taskEvent = callback; },
}));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => mocks.canEdit }));
vi.mock("../[taskUuid]/actions", () => ({
  updateTaskStatusAction: vi.fn(), createTaskAction: vi.fn(), updateTaskFieldsAction: vi.fn(), deleteTaskAction: vi.fn(),
  setTaskBlockAction: mocks.save,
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
import type { TaskBlock } from "@/lib/task-block";
import { TaskDetailPanel } from "../task-detail-panel";

const block: TaskBlock = {
  reason: "The new logo is missing", since: "2030-01-02T08:00:00.000Z", until: "2099-01-05T08:00:30.000Z",
  waitingOn: { type: "agent", uuid: "a-1", name: "Marvin" }, setBy: { type: "user", uuid: "u-2", name: "Trillian" },
};
const baseTask = {
  uuid: "task-1", title: "Home page", description: null, status: "in_progress", priority: "medium", storyPoints: null,
  proposalUuid: null, ideaUuid: null, acceptanceCriteriaItems: [], assignee: null, block: null as TaskBlock | null,
};
const texts = en.tasks.block;

const panel = (task: Partial<typeof baseTask>, messages = en, locale = "en") => (
  <NextIntlClientProvider locale={locale} messages={messages}>
    <TaskDetailPanel task={{ ...baseTask, ...task }} projectUuid="project-1" currentUserUuid="user-1" onClose={vi.fn()} />
  </NextIntlClientProvider>
);
const section = (name = texts.title) => within(screen.getByRole("region", { name }));
const button = (name: string) => screen.queryByRole("button", { name });
const respond = (data: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => ({ success: ok, data }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.canEdit = true;
  mocks.activities.mockResolvedValue({ activities: [] });
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.fetch.mockResolvedValue(respond([]));
  window.localStorage.clear();
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the flag in the task panel", () => {
  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)("shows every fact and the controls to an editor, in %s", (locale, raw) => {
    const messages = raw as typeof en;
    render(panel({ block }, messages, locale));
    const own = messages.tasks.block;
    const shown = section(own.title);
    for (const text of [block.reason, own.waitingOn, "Marvin", own.since, formatDateTime(block.since), own.until, formatDateTime(block.until!), own.setBy, "Trillian"]) {
      expect(shown.getByText(text)).toBeTruthy();
    }
    expect(shown.getByRole("button", { name: own.change })).toBeTruthy();
    expect(shown.getByRole("button", { name: own.unblock })).toBeTruthy();
    // The heading of the section and the badge in the header.
    expect(screen.getAllByText(own.title)).toHaveLength(2);
  });

  it("shows only the facts the flag has", () => {
    render(panel({ block: { ...block, waitingOn: null, until: null, setBy: null } }));
    expect(section().queryByText(texts.waitingOn)).toBeNull();
    expect(section().queryByText(texts.until)).toBeNull();
    expect(section().queryByText(texts.setBy)).toBeNull();
    expect(section().getByText(texts.since)).toBeTruthy();
  });

  it("shows the flag without controls to a viewer, and nothing on a task without a flag", () => {
    mocks.canEdit = false;
    const { rerender } = render(panel({ block }));
    expect(section().getByText(block.reason)).toBeTruthy();
    expect(section().queryAllByRole("button")).toHaveLength(0);
    rerender(panel({ block: null }));
    expect(screen.queryByRole("region", { name: texts.title })).toBeNull();
    expect(button(texts.mark)).toBeNull();
  });

  it.each(["done", "closed"])("shows nothing on a %s task", (status) => {
    render(panel({ status, block }));
    expect(screen.queryByText(texts.title)).toBeNull();
    expect(button(texts.mark)).toBeNull();
  });

  it("sets a flag with a person or agent and an end time in the reader's time zone", async () => {
    mocks.fetch.mockResolvedValue(respond([
      { type: "user", uuid: "u-2", name: "Trillian", email: "trillian@example.com" },
      { type: "agent", uuid: "a-1", name: "Marvin" },
    ]));
    mocks.save.mockResolvedValue({ success: true, data: block });
    render(panel({}));
    await userEvent.click(button(texts.mark)!);
    const form = section(texts.mark);
    expect(document.activeElement).toBe(form.getByRole("textbox", { name: texts.reason }));
    await userEvent.keyboard("  The new logo is missing ");

    const search = form.getByRole("combobox");
    await userEvent.click(search);
    expect(form.getByText(texts.typeToSearch)).toBeTruthy();
    await userEvent.type(search, "mar");
    await userEvent.click(await form.findByText("Marvin"));
    const url = new URL(mocks.fetch.mock.calls.at(-1)![0], "http://localhost");
    expect(url.pathname).toBe("/api/mentionables");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ q: "mar", entityType: "task", entityUuid: "task-1" });
    expect(form.getByRole("button", { name: "Remove Marvin" })).toBeTruthy();

    fireEvent.change(form.getByLabelText(new RegExp(texts.endTime)), { target: { value: "2099-01-05T09:30" } });
    await userEvent.click(form.getByRole("button", { name: texts.mark }));
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("task-1", {
      reason: "The new logo is missing", waitingOn: { type: "agent", uuid: "a-1" }, until: new Date(2099, 0, 5, 9, 30).toISOString(),
    });
    expect(await screen.findByRole("region", { name: texts.title })).toBeTruthy();
    expect(section().getByText(block.reason)).toBeTruthy();
    expect(mocks.refresh).toHaveBeenCalledOnce();
    // The new flag is a new line in the Activity list.
    await waitFor(() => expect(mocks.activities).toHaveBeenCalledTimes(2));
  });

  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)("says at the field what is wrong, in %s", async (locale, raw) => {
    const messages = raw as typeof en;
    const own = messages.tasks.block;
    render(panel({}, messages, locale));
    await userEvent.click(button(own.mark)!);
    const form = section(own.mark);
    const reason = form.getByRole("textbox", { name: own.reason });
    const endTime = form.getByLabelText(new RegExp(own.endTime));
    fireEvent.change(endTime, { target: { value: "2020-01-05T09:30" } });
    await userEvent.type(reason, "   ");
    await userEvent.click(form.getByRole("button", { name: own.mark }));

    expect(document.getElementById(reason.getAttribute("aria-describedby")!)!.textContent).toBe(own.reasonRequired);
    expect(document.getElementById(endTime.getAttribute("aria-describedby")!.split(" ")[0])!.textContent).toBe(own.endTimePast);
    expect([reason, endTime].map((field) => field.getAttribute("aria-invalid"))).toEqual(["true", "true"]);
    expect(document.activeElement).toBe(reason);
    expect(mocks.save).not.toHaveBeenCalled();

    await userEvent.type(reason, "Waiting");
    expect(form.queryByText(own.reasonRequired)).toBeNull();
    expect(form.getByText(own.endTimePast)).toBeTruthy();
  });

  it("changes the flag and keeps the saved end time to the second when it is not touched", async () => {
    mocks.save.mockResolvedValue({ success: true, data: { ...block, reason: "The logo needs a dark version", waitingOn: null } });
    render(panel({ block }));
    await userEvent.click(button(texts.change)!);
    const reason = section().getByRole("textbox", { name: texts.reason });
    expect((reason as HTMLTextAreaElement).value).toBe(block.reason);
    await userEvent.clear(reason);
    await userEvent.type(reason, "The logo needs a dark version");
    await userEvent.click(button("Remove Marvin")!);
    await userEvent.click(button(en.common.save)!);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("task-1", { reason: "The logo needs a dark version", waitingOn: null, until: block.until });
    expect(await section().findByText("The logo needs a dark version")).toBeTruthy();
    expect(section().queryByText("Marvin")).toBeNull();
  });

  it("clears the flag without asking", async () => {
    mocks.save.mockResolvedValue({ success: true, data: { cleared: true } });
    render(panel({ block }));
    await userEvent.click(button(texts.unblock)!);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("task-1", null);
    expect(await screen.findByRole("button", { name: texts.mark })).toBeTruthy();
    expect(screen.queryByText(texts.title)).toBeNull();
  });

  it.each([
    ["refuses", () => Promise.resolve({ success: false, error: "This task is already finished" }), "This task is already finished"],
    ["can't be reached", () => Promise.reject(new Error("Failed to fetch")), en.common.genericError],
  ])("keeps the form and its text when the server %s", async (_label, answer, message) => {
    mocks.save.mockImplementation(answer);
    render(panel({}));
    await userEvent.click(button(texts.mark)!);
    await userEvent.keyboard("Waiting for paint");
    await userEvent.click(section(texts.mark).getByRole("button", { name: texts.mark }));
    expect((await section(texts.mark).findByRole("alert")).textContent).toBe(message);
    expect((section(texts.mark).getByRole("textbox", { name: texts.reason }) as HTMLTextAreaElement).value).toBe("Waiting for paint");
    await userEvent.click(button(en.common.cancel)!);
    expect(button(texts.mark)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the search open when the focus leaves it, so that the buttons below stay under the pointer", async () => {
    render(panel({}));
    await userEvent.click(button(texts.mark)!);
    expect(screen.queryByText(texts.typeToSearch)).toBeNull();
    await userEvent.click(screen.getByRole("combobox"));
    await userEvent.click(screen.getByRole("textbox", { name: texts.reason }));
    expect(screen.getByText(texts.typeToSearch)).toBeTruthy();
  });

  it("says when a search finds nobody, and when it fails", async () => {
    render(panel({}));
    await userEvent.click(button(texts.mark)!);
    await userEvent.type(screen.getByRole("combobox"), "zaphod");
    expect(await screen.findByText(texts.noMatch)).toBeTruthy();
    mocks.fetch.mockResolvedValue(respond(null, false));
    await userEvent.type(screen.getByRole("combobox"), "x");
    expect((await screen.findByRole("alert")).textContent).toBe(en.common.genericError);
    expect(screen.queryByText(texts.noMatch)).toBeNull();
  });

  it("reads the flag again after a live event, and keeps it when that read fails", async () => {
    render(panel({}));
    const answer = (value: TaskBlock | null) => respond({ ...baseTask, project: { uuid: "project-1" }, block: value });
    mocks.fetch.mockResolvedValue(answer(block));
    await act(async () => { await mocks.taskEvent!(); });
    expect(mocks.fetch).toHaveBeenLastCalledWith("/api/tasks/task-1", expect.any(Object));
    expect(section().getByText(block.reason)).toBeTruthy();
    mocks.fetch.mockResolvedValue(respond(null, false));
    await act(async () => { await mocks.taskEvent!(); });
    expect(section().getByText(block.reason)).toBeTruthy();
    mocks.fetch.mockResolvedValue(answer(null));
    await act(async () => { await mocks.taskEvent!(); });
    expect(button(texts.mark)).toBeTruthy();
  });

  it("ignores an older read that ends after a save", async () => {
    render(panel({}));
    const older = Promise.withResolvers<unknown>();
    mocks.fetch.mockReturnValue(older.promise);
    let read!: Promise<void>;
    act(() => { read = mocks.taskEvent!(); });
    mocks.save.mockResolvedValue({ success: true, data: block });
    await userEvent.click(button(texts.mark)!);
    await userEvent.keyboard("The new logo is missing");
    await userEvent.click(section(texts.mark).getByRole("button", { name: texts.mark }));
    await screen.findByRole("region", { name: texts.title });
    await act(async () => {
      older.resolve(respond({ ...baseTask, project: { uuid: "project-1" }, block: null }));
      await read;
    });
    expect(section().getByText(block.reason)).toBeTruthy();
  });

  it("closes the form when another task opens in the same panel", async () => {
    const { rerender } = render(panel({ block }));
    await userEvent.click(button(texts.change)!);
    rerender(panel({ uuid: "task-2", block: null }));
    expect(screen.queryByRole("textbox", { name: texts.reason })).toBeNull();
    expect(button(texts.mark)).toBeTruthy();
  });
});
