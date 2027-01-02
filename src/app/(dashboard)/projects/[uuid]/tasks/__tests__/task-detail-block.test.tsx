// @vitest-environment jsdom
// The task panel's flag: who sees it, and how an editor sets, changes and clears it.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import enFile from "../../../../../../../messages/en.json";
import jaFile from "../../../../../../../messages/ja.json";
import koFile from "../../../../../../../messages/ko.json";
import zhFile from "../../../../../../../messages/zh.json";
import { PRODUCT_NAME } from "@/lib/brand";
import { withProductName } from "@/i18n/product-name";

// The messages name the product with a marker; the app fills it in when it loads them.
const [en, ja, ko, zh] = [enFile, jaFile, koFile, zhFile].map((file) => withProductName(file)) as [typeof enFile, typeof jaFile, typeof koFile, typeof zhFile];

// A machine in UTC would hide a mix-up of local time and UTC.
vi.hoisted(() => { process.env.TZ = "America/New_York"; });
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
  waitingOn: { type: "agent", uuid: "a-1", name: "Marvin" }, pullRequest: null, setBy: { type: "user", uuid: "u-2", name: "Trillian" },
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
const blockAnswer = (value: TaskBlock | null, status = "in_progress") => respond({ ...baseTask, project: { uuid: "project-1" }, block: value, status });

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
      reason: "The new logo is missing", waitingOn: { type: "agent", uuid: "a-1" }, until: "2099-01-05T14:30:00.000Z", pullRequest: null,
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

  it("shows an unavailable recipient and keeps it when only the reason changes", async () => {
    const unavailable = { ...block, waitingOn: null, waitingOnUnavailable: true as const };
    mocks.save.mockResolvedValue({ success: true, data: unavailable });
    render(panel({ block: unavailable }));
    expect(section().getByText(texts.waitingOnUnavailable)).toBeTruthy();
    await userEvent.click(button(texts.change)!);
    expect(button(`Remove ${texts.waitingOnUnavailable}`)).toBeTruthy();
    const reason = section().getByRole("textbox", { name: texts.reason });
    await userEvent.clear(reason);
    await userEvent.type(reason, "Need final approval");
    await userEvent.click(button(en.common.save)!);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("task-1", {
      reason: "Need final approval", waitingOn: "unchanged", until: block.until, pullRequest: null,
    });
  });

  it("keeps the pull request that the task waits for when something else changes", async () => {
    const waiting: TaskBlock = { ...block, pullRequest: { url: "https://github.com/acme/web/pull/12", name: "acme/web#12", host: "GitHub", status: "open", problem: null } };
    mocks.save.mockResolvedValue({ success: true, data: waiting });
    render(panel({ block: waiting }));
    await userEvent.click(button(texts.change)!);
    await userEvent.type(section().getByRole("textbox", { name: texts.reason }), " today");
    await userEvent.click(button(en.common.save)!);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("task-1", expect.objectContaining({ reason: `${block.reason} today`, pullRequest: waiting.pullRequest!.url }));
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
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("task-1", { reason: "The logo needs a dark version", waitingOn: null, until: block.until, pullRequest: null });
    expect(await section().findByText("The logo needs a dark version")).toBeTruthy();
    expect(section().queryByText("Marvin")).toBeNull();
    expect(document.activeElement).toBe(button(texts.change));
  });

  it("removes a saved end time, and refuses one that is typed only in part", async () => {
    mocks.save.mockResolvedValue({ success: true, data: { ...block, until: null } });
    render(panel({ block }));
    await userEvent.click(button(texts.change)!);
    const endTime = section().getByLabelText(new RegExp(texts.endTime)) as HTMLInputElement;
    fireEvent.change(endTime, { target: { value: "" } });
    const validity = vi.spyOn(endTime, "validity", "get").mockReturnValue({ badInput: true } as ValidityState);
    await userEvent.click(button(en.common.save)!);
    expect(section().getByText(texts.endTimePast)).toBeTruthy();
    expect(document.activeElement).toBe(endTime);
    expect(mocks.save).not.toHaveBeenCalled();
    validity.mockRestore();
    await userEvent.click(button(en.common.save)!);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("task-1", expect.objectContaining({ until: null }));
  });

  it("warns once before a save replaces a flag that someone changed meanwhile", async () => {
    mocks.save.mockResolvedValue({ success: true, data: block });
    render(panel({ block }));
    await userEvent.click(button(texts.change)!);
    mocks.fetch.mockResolvedValue(blockAnswer({ ...block, reason: "The printer is broken" }));
    await act(async () => { await mocks.taskEvent!(); });
    await userEvent.click(button(en.common.save)!);
    expect(section().getByRole("alert").textContent).toBe(texts.changedMeanwhile);
    expect(mocks.save).not.toHaveBeenCalled();
    await userEvent.click(button(en.common.save)!);
    expect(mocks.save).toHaveBeenCalledOnce();
    expect(await section().findByText(block.reason)).toBeTruthy();
  });

  it("clears the flag without asking", async () => {
    mocks.save.mockResolvedValue({ success: true, data: null });
    render(panel({ block }));
    await userEvent.click(button(texts.unblock)!);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("task-1", null);
    expect(await screen.findByRole("button", { name: texts.mark })).toBeTruthy();
    expect(screen.queryByText(texts.title)).toBeNull();
    expect(document.activeElement).toBe(button(texts.mark));
  });

  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)("says why the server refuses, in %s", async (locale, raw) => {
    const messages = raw as typeof en;
    const own = messages.tasks.block;
    render(panel({ block }, messages, locale));
    await userEvent.click(button(own.change)!);
    for (const reason of ["finished", "endTimePast", "recipientWithoutAccess"] as const) {
      mocks.save.mockResolvedValue({ success: false, error: "Server text", reason });
      await userEvent.click(button(messages.common.save)!);
      expect((await section(own.title).findByRole("alert")).textContent).toBe(own[reason]);
    }
  });

  it.each([
    ["refuses", () => Promise.resolve({ success: false, error: "Task not found" }), en.common.genericError],
    ["can't be reached", () => Promise.reject(new Error("Failed to fetch")), en.common.genericError],
  ])("keeps the form and its text when the server %s, and shows no English server text", async (_label, answer, message) => {
    mocks.save.mockImplementation(answer);
    render(panel({}));
    await userEvent.click(button(texts.mark)!);
    await userEvent.keyboard("Waiting for paint");
    await userEvent.click(section(texts.mark).getByRole("button", { name: texts.mark }));
    expect((await section(texts.mark).findByRole("alert")).textContent).toBe(message);
    expect((section(texts.mark).getByRole("textbox", { name: texts.reason }) as HTMLTextAreaElement).value).toBe("Waiting for paint");
    await userEvent.click(button(en.common.cancel)!);
    expect(document.activeElement).toBe(button(texts.mark));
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

  it("reads the flag on every opening, because the list can hold an older task", async () => {
    mocks.fetch.mockResolvedValue(blockAnswer(block));
    for (let opening = 0; opening < 2; opening++) {
      const { unmount } = render(panel({ block: null }));
      expect(await screen.findByRole("region", { name: texts.title })).toBeTruthy();
      unmount();
    }
  });

  it("shows neither an endless spinner nor another task's lines when the activities can't be read", async () => {
    mocks.activities.mockResolvedValue({ activities: [{ uuid: "e-1", action: "blocked", value: null, actorType: "user", actorUuid: "u-2", actorName: "Trillian", createdAt: block.since }] });
    const { rerender } = render(panel({}));
    const line = en.activity.taskBlocked.replace("{actor}", "Trillian");
    expect(await screen.findByText(line)).toBeTruthy();
    mocks.activities.mockRejectedValue(new Error("Failed to fetch"));
    rerender(panel({ uuid: "task-2" }));
    expect(await screen.findByText(en.common.noActivity)).toBeTruthy();
    expect(screen.queryByText(line)).toBeNull();
  });

  it("leaves the focus alone when the reader moved on during a save", async () => {
    const answer = Promise.withResolvers<unknown>();
    mocks.save.mockReturnValue(answer.promise);
    render(<><input aria-label="Elsewhere" />{panel({ block })}</>);
    await userEvent.click(button(texts.unblock)!);
    await userEvent.click(screen.getByLabelText("Elsewhere"));
    await act(async () => { answer.resolve({ success: true, data: null }); });
    expect(button(texts.mark)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Elsewhere"));
  });

  it("reads the flag again after a live event, and keeps it when that read fails", async () => {
    render(panel({}));
    const answer = blockAnswer;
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

  it("hides the controls when the task is finished elsewhere, and shows them again once it is reopened", async () => {
    render(panel({ block }));
    mocks.fetch.mockResolvedValue(blockAnswer(null, "done"));
    await act(async () => { await mocks.taskEvent!(); });
    expect(screen.queryByText(texts.title)).toBeNull();
    expect(button(texts.mark)).toBeNull();
    mocks.fetch.mockResolvedValue(blockAnswer(null));
    await act(async () => { await mocks.taskEvent!(); });
    expect(button(texts.mark)).toBeTruthy();
  });

  it("shows the flag of a task that was finished when the page loaded and is blocked now", async () => {
    mocks.fetch.mockResolvedValue(blockAnswer(block));
    render(panel({ status: "done" }));
    expect(await screen.findByRole("region", { name: texts.title })).toBeTruthy();
    expect(section().getByText(block.reason)).toBeTruthy();
  });

  it("stays hidden when the task is finished elsewhere before a save is answered", async () => {
    const answer = Promise.withResolvers<unknown>();
    mocks.save.mockReturnValue(answer.promise);
    render(panel({ block }));
    await userEvent.click(button(texts.unblock)!);
    mocks.fetch.mockResolvedValue(blockAnswer(null, "done"));
    await act(async () => { await mocks.taskEvent!(); });
    await act(async () => { answer.resolve({ success: true, data: null }); });
    expect(button(texts.mark)).toBeNull();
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

describe("a task that waits for a pull request", () => {
  const LINK = "https://github.com/acme/web/pull/12";
  const waitingFor = (over: Partial<NonNullable<TaskBlock["pullRequest"]>> = {}): TaskBlock =>
    ({ ...block, pullRequest: { url: LINK, name: "acme/web#12", host: "GitHub", status: "open", problem: null, ...over } });
  const field = () => section(texts.mark).getByRole<HTMLInputElement>("textbox", { name: new RegExp(texts.pullRequest) });
  const fillAndSend = async () => {
    render(panel({ block: null }));
    await userEvent.click(button(texts.mark)!);
    await userEvent.type(section(texts.mark).getByRole("textbox", { name: texts.reason }), "Needs the new API");
    await userEvent.type(field(), ` ${LINK} `);
    await userEvent.click(section(texts.mark).getByRole("button", { name: texts.mark }));
  };

  it("is set with the link in the form, which says what the link does", async () => {
    mocks.save.mockResolvedValue({ success: true, data: waitingFor() });
    await fillAndSend();
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("task-1", { reason: "Needs the new API", waitingOn: null, until: null, pullRequest: LINK });
    expect(section().getByRole("link", { name: "acme/web #12" }).getAttribute("href")).toBe(LINK);
  });

  it.each([
    ["not_a_pull_request", "This is not a link to a pull request."],
    ["not_watched", `${PRODUCT_NAME} can't watch this PR, because it has no working connection to GitHub.`],
    ["no_access", "GitHub can't find this PR, or the token can't read its repository."],
    ["already_merged", "This PR is already merged, so the task can't wait for it."],
  ] as const)("says the refusal %s at the field, which gets the focus", async (reason, text) => {
    mocks.save.mockResolvedValue({ success: false, reason, host: "GitHub" });
    await fillAndSend();
    await waitFor(() => expect(document.activeElement).toBe(field()));
    expect(field().getAttribute("aria-invalid")).toBe("true");
    const described = field().getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)!.textContent);
    expect(described).toEqual([text, texts.pullRequestHint]);
    // Nowhere else, and what was typed stays.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field().value.trim()).toBe(LINK);
    await userEvent.type(field(), "3");
    expect(screen.queryByText(text)).toBeNull();
    expect(field().getAttribute("aria-invalid")).toBe("false");
  });

  it("keeps the link as it was sent until the answer is there", async () => {
    let answer = (_result: object) => {};
    mocks.save.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await fillAndSend();
    await userEvent.type(field(), "3");
    expect(field().value.trim()).toBe(LINK);
    await act(async () => answer({ success: false, reason: "already_merged", host: "GitHub" }));
    expect(screen.getByText(texts.already_merged)).toBeTruthy();
    await userEvent.type(field(), "3");
    expect(field().value).toMatch(/3\s*$/);
  });

  it("saves without a warning when only the state of the pull request changed meanwhile", async () => {
    mocks.save.mockResolvedValue({ success: true, data: waitingFor() });
    render(panel({ block: waitingFor({ status: "draft" }) }));
    await userEvent.click(button(texts.change)!);
    mocks.fetch.mockResolvedValue(blockAnswer(waitingFor({ status: "open", problem: "timeout" })));
    await act(async () => { await mocks.taskEvent!(); });
    await userEvent.click(button(en.common.save)!);
    expect(mocks.save).toHaveBeenCalledOnce();
  });

  it("warns when the link changed meanwhile", async () => {
    render(panel({ block: waitingFor() }));
    await userEvent.click(button(texts.change)!);
    mocks.fetch.mockResolvedValue(blockAnswer(waitingFor({ url: `${LINK}3` })));
    await act(async () => { await mocks.taskEvent!(); });
    await userEvent.click(button(en.common.save)!);
    expect(section().getByRole("alert").textContent).toBe(texts.changedMeanwhile);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("can be filled and sent with the keyboard only", async () => {
    mocks.save.mockResolvedValue({ success: true, data: waitingFor() });
    render(panel({ block: null }));
    button(texts.mark)!.focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("Needs the new API");
    for (let step = 0; step < 5 && document.activeElement !== field(); step++) await userEvent.tab();
    expect(document.activeElement).toBe(field());
    await userEvent.keyboard(LINK);
    const send = section(texts.mark).getByRole("button", { name: texts.mark });
    for (let step = 0; step < 5 && document.activeElement !== send; step++) await userEvent.tab();
    expect(document.activeElement).toBe(send);
    await userEvent.keyboard("{Enter}");
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("task-1", expect.objectContaining({ pullRequest: LINK }));
  });

  it("can drop the pull request", async () => {
    mocks.save.mockResolvedValue({ success: true, data: block });
    render(panel({ block: waitingFor() }));
    await userEvent.click(button(texts.change)!);
    await userEvent.clear(section().getByRole("textbox", { name: new RegExp(texts.pullRequest) }));
    await userEvent.click(button(en.common.save)!);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith("task-1", expect.objectContaining({ pullRequest: null }));
  });

  it.each([
    ["draft", "Draft"], ["open", "Waiting for review"], ["changes_requested", "Changes requested"], ["approved", "Approved"],
  ] as const)("shows the label of a pull request that is %s, and what its merge does", (status, label) => {
    render(panel({ block: waitingFor({ status }) }));
    expect(section().getByText(label)).toBeTruthy();
    expect(section().getByText(texts.unblocksOnMerge)).toBeTruthy();
    expect(section().queryByText(texts.pullRequestClosed)).toBeNull();
  });

  it("says that a closed pull request leaves the task blocked, and what to do", () => {
    render(panel({ block: waitingFor({ status: "closed" }) }));
    for (const text of ["Closed", texts.pullRequestClosed, texts.pullRequestClosedNext]) expect(section().getByText(text)).toBeTruthy();
    expect(section().queryByText(texts.unblocksOnMerge)).toBeNull();
  });

  it.each([
    ["not_connected", `${PRODUCT_NAME} can't watch this PR, because it has no working connection to GitHub.`],
    ["no_access", "GitHub can't find this PR, or the token can't read its repository."],
    ["auth", "GitHub refused the token, or the stored token can't be used."],
    // These pass by themselves.
    ["timeout", texts.unblocksOnMerge], ["rate_limited", texts.unblocksOnMerge],
  ])("with the problem %s it says what that means for the merge", (problem, text) => {
    render(panel({ block: waitingFor({ status: null, problem }) }));
    expect(section().getByText(text)).toBeTruthy();
    expect(section().getByRole("link", { name: "acme/web #12" })).toBeTruthy();
  });

  it("says that a report of the merge is enough when the host can't be read", () => {
    render(panel({ block: waitingFor({ problem: "not_connected", waitsForReport: true }) }));
    expect(section().getByText(`${PRODUCT_NAME} can't read this PR on GitHub. It unblocks the task once an agent or a person reports the merge.`)).toBeTruthy();
    expect(section().queryByText(/can't watch/)).toBeNull();
  });

  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)("has every text in %s", async (locale, raw) => {
    const messages = raw as typeof en, own = messages.tasks.block;
    const first = render(panel({ block: waitingFor({ problem: "no_access", waitsForReport: true }) }, messages, locale));
    expect(section(own.title).getByText(own.unblocksOnReport.replace("{host}", "GitHub"))).toBeTruthy();
    first.unmount();
    const { unmount } = render(panel({ block: waitingFor({ status: "closed" }) }, messages, locale));
    for (const text of [own.pullRequest, messages.branches.label.closed, own.pullRequestClosed, own.pullRequestClosedNext]) expect(section(own.title).getByText(text)).toBeTruthy();
    unmount();
    render(panel({ block: waitingFor() }, messages, locale));
    expect(section(own.title).getByText(own.unblocksOnMerge)).toBeTruthy();
    await userEvent.click(button(own.change)!);
    expect(section(own.title).getByText(own.pullRequestHint)).toBeTruthy();
    for (const reason of ["not_a_pull_request", "not_watched", "no_access", "already_merged"] as const) {
      mocks.save.mockResolvedValue({ success: false, reason, host: "GitHub" });
      await userEvent.click(button(messages.common.save)!);
      expect(await section(own.title).findByText(own[reason].replace("{host}", "GitHub"))).toBeTruthy();
    }
  });
});
