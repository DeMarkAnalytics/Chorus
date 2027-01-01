// @vitest-environment jsdom
// "Set" on the task panel: the task's set, what it waits for, and the menu that moves a task that hasn't started.
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";
import ja from "../../../../messages/ja.json";
import ko from "../../../../messages/ko.json";
import zh from "../../../../messages/zh.json";

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn(), live: null as null | (() => void), liveTypes: [] as string[] }));
vi.mock("@/lib/auth-client", () => ({ authFetch: mocks.fetch }));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityTypeEvent: (types: string[], onEvent: () => void) => { mocks.liveTypes = types; mocks.live = onEvent; },
}));
vi.mock("@/components/chorus-link", () => ({ ChorusLink: (props: ComponentProps<"a">) => <a {...props} /> }));
vi.mock("sonner", () => ({ toast: { success: mocks.toast } }));

import { ProjectAccessProvider, type ProjectAccessLevel } from "@/contexts/project-access-context";
import type { TaskSetOfTask, TaskSetView } from "@/services/task-set-view.service";
import { TaskSetSection } from "../task-set-section";

if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
}

const SETS = [
  { uuid: "s1", position: 1, title: "Library", isMerged: false },
  { uuid: "s2", position: 2, title: "App", isMerged: false },
  { uuid: "s3", position: 3, title: "Docs", isMerged: false },
];
const view = (over: Partial<TaskSetView> = {}): TaskSetView => ({
  uuid: "s2", position: 2, title: "App", reason: "Needs the package", state: "waiting", taskCount: { finished: 0, total: 2 },
  waitingFor: {
    tasks: [{ uuid: "t1", title: "Build Library", status: "in_progress", setPosition: 1 }],
    pullRequests: [{
      uuid: "r1", hostId: "github", repository: "acme/web", branch: "idea/csv-export", setPosition: 1, closed: false, label: null, pullRequest: { number: 7, url: "https://github.com/acme/web/pull/7" },
      status: { status: "open", source: "report", at: "2026-12-25T09:00:00.000Z", by: { type: "agent", uuid: "a1", name: "Homer" }, problem: null },
    }],
  },
  allowed: null, earlierFinished: false, isMerged: false, ...over,
});
const taskSet = (over: Partial<TaskSetOfTask> = {}): TaskSetOfTask =>
  ({ idea: { uuid: "i1", projectUuid: "p1" }, set: view(), sets: SETS, hasStarted: false, waits: true, ...over });
const FREE = { set: view({ state: "can_start", waitingFor: { tasks: [], pullRequests: [] } }), waits: false };

const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const refusal = (status: number, code: string, details?: object) => answer(status, { success: false, error: { code, message: "English text of the API", details } });
let stored: TaskSetOfTask | null;
let load: () => ReturnType<typeof answer>;
let change: ReturnType<typeof answer>;
const posts = () => mocks.fetch.mock.calls.filter(([, init]) => init?.method === "POST").map(([url, init]) => [url, JSON.parse(init.body)]);
const loads = () => mocks.fetch.mock.calls.filter(([, init]) => !init?.method).length;

type Options = { level?: ProjectAccessLevel; locale?: [string, object]; taskUuid?: string };
const section = ({ level = "editor", locale: [locale, messages] = ["en", en], taskUuid = "t2" }: Options = {}) => (
  <NextIntlClientProvider locale={locale} messages={messages as typeof en} timeZone="UTC" onError={(error) => { throw error; }}>
    <ProjectAccessProvider accessLevel={level}>
      <TaskSetSection taskUuid={taskUuid}><h3>Set</h3></TaskSetSection>
    </ProjectAccessProvider>
  </NextIntlClientProvider>
);
async function show(value: TaskSetOfTask | null, options: Options = {}) {
  stored = value;
  const rendered = render(section(options));
  await waitFor(() => expect(mocks.fetch).toHaveBeenCalled());
  await act(async () => {});
  return rendered;
}
const part = () => screen.getByTestId("task-set-section");
const moveButton = () => screen.getByRole("button", { name: "Move to another set" });
const openMenu = async () => {
  moveButton().focus();
  await userEvent.keyboard("{Enter}");
  return screen.findByRole("menu");
};
const options = (menu: HTMLElement) => within(menu).getAllByRole("menuitemcheckbox");
const NOW = new Date("2026-12-25T12:00:00Z");
const COMBINE_MS = 1_000;
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** A live event, and the time after it in which the section waits for more of them before it reads. */
async function goLive() {
  const wasFake = vi.isFakeTimers();
  if (!wasFake) vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  mocks.live!();
  await pass(COMBINE_MS);
  if (!wasFake) {
    vi.useRealTimers();
    vi.setSystemTime(NOW);
  }
}

beforeEach(() => {
  vi.setSystemTime(NOW);
  mocks.fetch.mockReset();
  mocks.toast.mockReset();
  mocks.live = null;
  load = () => answer(200, { success: true, data: { taskSet: stored } });
  change = answer(200, { success: true, data: { moved: true } });
  mocks.fetch.mockImplementation(async (_url: string, init?: RequestInit) => (init?.method === "POST" ? change : load()));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the set of a task", () => {
  it("shows nothing new for a task without a set", async () => {
    const { container } = await show(null);
    expect(container).toBeEmptyDOMElement();
    expect(mocks.fetch).toHaveBeenCalledWith("/api/tasks/t2/task-set", { cache: "no-store" });
  });

  it("shows the set with its reason and state, and what it waits for", async () => {
    await show(taskSet());
    expect(screen.getByRole("heading", { name: "Set" })).toBeInTheDocument();
    expect(part()).toHaveTextContent("Set 2");
    expect(part()).toHaveTextContent("App");
    expect(part()).toHaveTextContent("Waiting");
    expect(part()).toHaveTextContent("Reason: Needs the package");
    const heading = "This task can't start yet. Set 2 waits for 1 task and 1 PR:";
    const rows = within(screen.getByRole("list", { name: heading })).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Build Library");
    expect(rows[0]).toHaveTextContent("In Progress");
    expect(rows[1]).toHaveTextContent("acme/web");
    expect(rows[1]).toHaveTextContent("Reported by Homer · 3 h ago");
    expect(within(rows[1]).getByRole("link", { name: "PR #7" })).toHaveAttribute("href", "https://github.com/acme/web/pull/7");
  });

  it("lists nothing to wait for when the task can start, or has started while its set still waits", async () => {
    const first = await show(taskSet(FREE));
    expect(part()).toHaveTextContent("Can start");
    expect(part()).not.toHaveTextContent("can't start yet");
    expect(screen.queryByRole("list")).toBeNull();
    first.unmount();
    await show(taskSet({ hasStarted: true, waits: false }));
    expect(part()).toHaveTextContent("Waiting");
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("links to the sets on the idea's page, unless the viewer can't open that project", async () => {
    const first = await show(taskSet());
    expect(screen.getByRole("link", { name: "See the sets on the idea" })).toHaveAttribute("href", "/projects/p1/dashboard?panel=i1&tab=overview#sets");
    first.unmount();
    await show(taskSet({ idea: null }));
    expect(screen.queryByRole("link", { name: "See the sets on the idea" })).toBeNull();
    expect(moveButton()).toBeInTheDocument();
  });

  it("reads again when a task or an idea changes, and every minute", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await show(taskSet());
    expect(mocks.liveTypes).toEqual(["task", "idea"]);
    stored = taskSet(FREE);
    await goLive();
    expect(part()).toHaveTextContent("Can start");
    stored = taskSet();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000 - COMBINE_MS); });
    expect(part()).toHaveTextContent("Waiting");
    expect(loads()).toBe(3);
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(loads()).toBe(3);
    Reflect.deleteProperty(document, "visibilityState");
  });

  it("combines a burst of events into one read, and shows the last change", async () => {
    await show(taskSet());
    vi.useFakeTimers({ now: NOW });
    mocks.live!();
    await pass(400);
    stored = taskSet({ set: view({ waitingFor: { tasks: [], pullRequests: view().waitingFor.pullRequests } }) });
    mocks.live!();
    await pass(400);
    // The last change of the burst, 200 ms before the read.
    stored = taskSet(FREE);
    mocks.live!();
    await pass(199);
    expect(loads()).toBe(1);
    expect(part()).toHaveTextContent("Waiting");
    await pass(1);
    expect(loads()).toBe(2);
    expect(part()).toHaveTextContent("Can start");
    // Nothing is left over from the burst, and the next event starts a wait of its own.
    await pass(10 * COMBINE_MS);
    expect(loads()).toBe(2);
    stored = taskSet();
    mocks.live!();
    await pass(COMBINE_MS);
    expect(loads()).toBe(3);
    expect(part()).toHaveTextContent("Waiting");
  });

  it("drops a read that still waits when the panel shows another task, or the section goes", async () => {
    const rendered = await show(taskSet());
    vi.useFakeTimers({ now: NOW });
    mocks.live!();
    rendered.rerender(section({ taskUuid: "t9" }));
    await pass(COMBINE_MS);
    expect(mocks.fetch.mock.calls.map(([url]) => url)).toEqual(["/api/tasks/t2/task-set", "/api/tasks/t9/task-set"]);
    mocks.live!();
    rendered.unmount();
    await pass(COMBINE_MS);
    expect(loads()).toBe(2);
  });

  it("keeps what is shown when a reload fails, and goes away when the task is no longer the viewer's to open", async () => {
    await show(taskSet());
    load = () => answer(500, { success: false });
    await goLive();
    mocks.fetch.mockRejectedValueOnce(new Error("offline"));
    await goLive();
    expect(part()).toHaveTextContent("Set 2");
    load = () => answer(404, { success: false });
    await goLive();
    expect(screen.queryByTestId("task-set-section")).toBeNull();
  });

  it("starts again for another task", async () => {
    const rendered = await show(taskSet());
    stored = null;
    rendered.rerender(section({ taskUuid: "t9" }));
    await waitFor(() => expect(mocks.fetch).toHaveBeenLastCalledWith("/api/tasks/t9/task-set", { cache: "no-store" }));
    await waitFor(() => expect(screen.queryByTestId("task-set-section")).toBeNull());
  });

  it.each([["zh", zh, "此任务还不能开始。第 2 组正在等待 1 个任务、1 个 PR："], ["ja", ja, "この課題はまだ開始できません。セット 2 は課題 1 件、PR 1 件を待っています："], ["ko", ko, "이 작업은 아직 시작할 수 없습니다. 세트 2의 대기 대상: 작업 1개 및 PR 1개"]] as const)(
    "has every text in %s", async (locale, messages, heading) => {
      await show(taskSet({ sets: [{ ...SETS[0], isMerged: true }, SETS[1], SETS[2]] }), { locale: [locale, messages] });
      expect(part()).toHaveTextContent(heading);
      screen.getAllByRole("button").at(-1)!.focus();
      await userEvent.keyboard("{Enter}");
      expect(options(await screen.findByRole("menu"))).toHaveLength(3);
    });
});

describe("moving a task to another set", () => {
  it("offers the menu only to a person who can edit the project", async () => {
    await show(taskSet(), { level: "viewer" });
    expect(screen.queryByRole("button", { name: "Move to another set" })).toBeNull();
    expect(screen.getByRole("link", { name: "See the sets on the idea" })).toBeInTheDocument();
    expect(part()).not.toHaveTextContent("has started");
  });

  it("offers no menu for a task that has started, and says why to a person who could move it", async () => {
    const first = await show(taskSet({ hasStarted: true, waits: false }));
    expect(screen.queryByRole("button", { name: "Move to another set" })).toBeNull();
    expect(part()).toHaveTextContent("This task has started, so it can't move to another set.");
    first.unmount();
    await show(taskSet({ hasStarted: true, waits: false }), { level: "viewer" });
    expect(part()).not.toHaveTextContent("has started");
  });

  it("offers no menu when the proposal has only one set", async () => {
    await show(taskSet({ sets: [SETS[1]], hasStarted: true, waits: false }));
    expect(screen.queryByRole("button", { name: "Move to another set" })).toBeNull();
    expect(part()).not.toHaveTextContent("has started");
  });

  it("lists every set with the task's own one checked", async () => {
    await show(taskSet());
    const menu = await openMenu();
    expect(menu).toHaveTextContent("Move this task to");
    expect(options(menu).map((option) => [option.textContent, option.getAttribute("aria-checked")])).toEqual([
      ["Set 1 · Library", "false"], ["Set 2 · App", "true"], ["Set 3 · Docs", "false"],
    ]);
  });

  it("moves the task with the keyboard, says so and reads the set again", async () => {
    await show(taskSet());
    await openMenu();
    stored = taskSet({ set: view({ uuid: "s3", position: 3, title: "Docs" }) });
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{Enter}");
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledExactlyOnceWith("Moved to set 3."));
    expect(posts()).toEqual([["/api/tasks/t2/task-set", { taskSetUuid: "s3" }]]);
    await waitFor(() => expect(part()).toHaveTextContent("Set 3"));
    expect(part()).toHaveTextContent("Docs");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(moveButton()).toBeEnabled();
    // The menu gives the focus back to its button, so the keyboard goes on from here.
    await waitFor(() => expect(moveButton()).toHaveFocus());
  });

  it("sends nothing for the set the task is already in", async () => {
    await show(taskSet());
    await openMenu();
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Set 2 · App" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(posts()).toEqual([]);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("says why a finished and merged set takes no task, lets the keyboard reach it, and sends nothing", async () => {
    await show(taskSet({ sets: [{ ...SETS[0], isMerged: true }, SETS[1], SETS[2]] }));
    const menu = await openMenu();
    const merged = options(menu)[0];
    expect(merged).toHaveTextContent("Set 1 · Library");
    expect(merged).toHaveTextContent("Finished and merged. A task can't move here.");
    expect(merged).toHaveAttribute("aria-disabled", "true");
    expect(merged).not.toHaveAttribute("data-disabled");
    // Opened with the keyboard, the menu starts on its first set.
    await waitFor(() => expect(merged).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(posts()).toEqual([]);
  });

  it.each<[string, ReturnType<typeof answer>, string]>([
    ["a task that depends on it", refusal(409, "TASK_SET_ORDER", { breaks: [{ kind: "dependent", title: "Build Docs", position: 3 }] }),
      "The task wasn't moved. “Build Docs” in set 3 depends on it, and a task can't depend on a task in a later set."],
    ["a task it depends on", refusal(409, "TASK_SET_ORDER", { breaks: [{ kind: "dependency", title: "Build Library", position: 1 }] }),
      "The task wasn't moved. It depends on “Build Library” in set 1, and a task can't depend on a task in a later set."],
    ["a dependency on a task the viewer can't open", refusal(409, "TASK_SET_ORDER", { breaks: [{ kind: "dependent", title: null, position: 3 }] }),
      "The task wasn't moved. A task can't depend on a task in a later set."],
    ["a dependency without details", refusal(409, "TASK_SET_ORDER"), "The task wasn't moved. A task can't depend on a task in a later set."],
    ["a task that has started", refusal(409, "TASK_STARTED"), "The task wasn't moved. Work on it has started, so it stays in its set."],
    ["the last task of its set", refusal(409, "TASK_SET_EMPTY", { position: 2 }), "The task wasn't moved. It is the only task of set 2, and a set needs at least one task."],
    ["a merged set", refusal(409, "TASK_SET_MERGED", { position: 3 }), "The task wasn't moved. Set 3 is finished and merged, so it takes no more tasks."],
    ["an empty set without its position", refusal(409, "TASK_SET_EMPTY"), "The task wasn't moved. Try again."],
    ["a merged set without its position", refusal(409, "TASK_SET_MERGED"), "The task wasn't moved. Try again."],
    ["a person who may not move it", refusal(403, "FORBIDDEN"),
      "The task wasn't moved. Only a person who can edit the project, or the agent that the idea is assigned to, can move it."],
    ["a server error", refusal(500, "INTERNAL"), "The task wasn't moved. Try again."],
    ["an answer that is not JSON", { ok: false, status: 502, json: async () => { throw new Error("html"); } }, "The task wasn't moved. Try again."],
  ])("says why the move was refused: %s", async (_name, response, text) => {
    await show(taskSet());
    await openMenu();
    change = response;
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Set 3 · Docs" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(screen.getByRole("alert")).not.toHaveTextContent("English text of the API");
    expect(mocks.toast).not.toHaveBeenCalled();
    // The set is read again, so the panel shows where the task is.
    expect(loads()).toBe(2);
    expect(part()).toHaveTextContent("Set 2");
  });

  it("says that the move failed without an answer, and clears the text with the next move", async () => {
    await show(taskSet());
    await openMenu();
    mocks.fetch.mockImplementationOnce(async () => { throw new Error("offline"); });
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Set 3 · Docs" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The task wasn't moved. Try again.");
    await openMenu();
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Set 1 · Library" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("Moved to set 1."));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("takes one move at a time", async () => {
    let done!: (response: ReturnType<typeof answer>) => void;
    await show(taskSet());
    await openMenu();
    mocks.fetch.mockImplementationOnce(() => new Promise((resolve) => { done = resolve; }));
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Set 3 · Docs" }));
    // Busy, not disabled: a disabled button could not take the focus back from the menu.
    await waitFor(() => expect(moveButton()).toHaveAttribute("aria-busy", "true"));
    expect(moveButton()).toBeEnabled();
    // A second choice while the first is on its way sends nothing.
    await openMenu();
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Set 3 · Docs" }));
    await act(async () => done(change));
    await waitFor(() => expect(moveButton()).not.toHaveAttribute("aria-busy"));
    expect(posts()).toHaveLength(1);
  });
});
