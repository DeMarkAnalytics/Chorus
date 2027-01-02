// @vitest-environment jsdom
// "Sets" on an idea's page, with the dialog that lets a waiting set start.
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enFile from "../../../../messages/en.json";
import ja from "../../../../messages/ja.json";
import ko from "../../../../messages/ko.json";
import zh from "../../../../messages/zh.json";
import { PRODUCT_NAME } from "@/lib/brand";
import { withProductName } from "@/i18n/product-name";

const en = withProductName(enFile);

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), allow: vi.fn(), live: new Map<string, () => void>() }));
vi.mock("@/lib/auth-client", () => ({ authFetch: mocks.fetch }));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityEvent: (type: string, uuid: string, onEvent: () => void) => { mocks.live.set(`${type}:${uuid}`, onEvent); },
  useRealtimeEntityTypeEvent: (type: string, onEvent: () => void) => { mocks.live.set(type, onEvent); },
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/actions", () => ({ allowSetToStartAction: mocks.allow }));

import { ProjectAccessProvider, type ProjectAccessLevel } from "@/contexts/project-access-context";
import type { AwaitedPullRequestView, TaskSetView } from "@/services/task-set-view.service";
import { SetsSection } from "../sets-section";

const NOW = new Date("2026-12-25T12:00:00Z").getTime();
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
type Status = AwaitedPullRequestView["status"];
const reported = (status: Status["status"], over: Partial<Status> = {}): Status =>
  ({ status, source: "report", at: ago(3 * HOUR), by: { type: "agent", uuid: "a1", name: "Homer" }, problem: null, ...over });
const pullRequest = (number: number | null, status: Status, over: Partial<AwaitedPullRequestView> = {}): AwaitedPullRequestView => ({
  uuid: `r-${number}`, hostId: "github", repository: "acme/web", branch: "idea/csv-export", setPosition: 1, status, label: null, closed: status.status === "closed",
  pullRequest: number === null ? null : { number, url: `https://github.com/acme/web/pull/${number}` }, ...over,
});
const NO_STATUS: Status = { status: null, source: null, at: null, by: null, problem: null };
const task = (title: string, status = "in_progress", setPosition = 1) => ({ uuid: `t-${title}`, title, status, setPosition });
const set = (position: number, over: Partial<TaskSetView> = {}): TaskSetView => ({
  uuid: `s${position}`, position, title: ["Library", "App", "Docs"][position - 1], reason: position > 1 ? "Needs the package" : null, state: "waiting",
  taskCount: { finished: 0, total: 2 }, waitingFor: { tasks: [], pullRequests: [] }, allowed: null, earlierFinished: false, isMerged: false, ...over,
});
const WAITING = [
  set(1, { state: "in_progress", taskCount: { finished: 1, total: 2 } }),
  set(2, { waitingFor: { tasks: [task("Build Library")], pullRequests: [pullRequest(7, reported("open"))] } }),
];

const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
let stored: TaskSetView[];
let reply: () => ReturnType<typeof answer>;
const onLoaded = vi.fn();

type Options = { level?: ProjectAccessLevel; locale?: [string, object]; ideaUuid?: string; bring?: number };
const section = ({ level = "editor", locale: [locale, messages] = ["en", en], ideaUuid = "i1", bring }: Options = {}) => (
  <NextIntlClientProvider locale={locale} messages={messages as typeof en} timeZone="UTC" onError={(error) => { throw error; }}>
    <ProjectAccessProvider accessLevel={level}>
      <SetsSection ideaUuid={ideaUuid} onLoaded={onLoaded} bring={bring}><h3>Sets</h3></SetsSection>
    </ProjectAccessProvider>
  </NextIntlClientProvider>
);
async function show(sets: TaskSetView[], options: Options = {}) {
  stored = sets;
  const view = render(section(options));
  await waitFor(() => expect(onLoaded).toHaveBeenCalled());
  if (sets.length > 0) await screen.findByTestId("task-sets-section");
  return view;
}
const cards = () => within(screen.getByTestId("task-sets-section")).getAllByRole("listitem").filter((item) => item.parentElement?.tagName === "OL");
const card = (position: number) => cards()[position - 1];
const COMBINE_MS = 1_000;
const sendLive = (key: string) => mocks.live.get(key)!();
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** A live event, and the time after it in which the section waits for more of them before it reads. */
async function goLive(key: string) {
  const wasFake = vi.isFakeTimers();
  if (!wasFake) vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  sendLive(key);
  await pass(COMBINE_MS);
  if (!wasFake) {
    vi.useRealTimers();
    vi.setSystemTime(NOW);
  }
}
const loads = () => mocks.fetch.mock.calls.length;

beforeEach(() => {
  vi.setSystemTime(NOW);
  mocks.fetch.mockReset();
  mocks.allow.mockReset();
  mocks.live.clear();
  onLoaded.mockReset();
  reply = () => answer(200, { success: true, data: { proposalUuid: "p1", sets: stored } });
  mocks.fetch.mockImplementation(async () => reply());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the sets of an idea", () => {
  it("shows nothing new for an idea without sets", async () => {
    const { container } = await show([]);
    expect(container).toBeEmptyDOMElement();
    expect(onLoaded).toHaveBeenCalledWith({ ideaUuid: "i1", count: 0 });
    expect(mocks.fetch).toHaveBeenCalledWith("/api/ideas/i1/task-sets", { cache: "no-store" });
  });

  it("lists every set in order with its title, reason, state and count of finished tasks", async () => {
    await show([set(1, { state: "done", taskCount: { finished: 2, total: 2 } }), set(2, { state: "in_progress", taskCount: { finished: 0, total: 1 } }), set(3)]);
    expect(screen.getByRole("heading", { name: "Sets" })).toBeInTheDocument();
    expect(cards()).toHaveLength(3);
    expect(card(1)).toHaveTextContent("Set 1");
    expect(card(1)).toHaveTextContent("Library");
    expect(card(1)).toHaveTextContent("Done");
    expect(card(1)).toHaveTextContent("2 of 2 tasks done");
    expect(card(1)).not.toHaveTextContent("Reason:");
    expect(card(2)).toHaveTextContent("In progress");
    expect(card(2)).toHaveTextContent("0 of 1 task done");
    expect(card(2)).toHaveTextContent("Reason: Needs the package");
    expect(card(3)).toHaveTextContent("Waiting");
    expect(onLoaded).toHaveBeenCalledWith({ ideaUuid: "i1", count: 3 });
  });

  it("names what a waiting set waits for: the tasks with their status, then the pull requests", async () => {
    await show(WAITING);
    expect(card(2)).toHaveTextContent("Waits for 1 task and 1 PR:");
    const rows = within(within(card(2)).getByRole("list", { name: "Waits for 1 task and 1 PR:" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Build Library");
    expect(rows[0]).toHaveTextContent("In Progress");
    expect(rows[1]).toHaveTextContent("acme/web");
    expect(rows[1]).toHaveTextContent("Open");
    expect(within(rows[1]).getByRole("link", { name: "PR #7" })).toHaveAttribute("href", "https://github.com/acme/web/pull/7");
    // Every awaited item is in set 1, so the rows don't repeat it.
    expect(rows[0]).not.toHaveTextContent("Set 1");
    expect(card(1)).not.toHaveTextContent("Waits for");
  });

  it("shows a task's own pull request with its label, and a shared one with its status", async () => {
    await show([WAITING[0], set(2, { waitingFor: { tasks: [], pullRequests: [pullRequest(7, reported("open")), pullRequest(8, reported("open"), { label: "waiting_for_review" })] } })]);
    expect([screen.getAllByText("Open").length, screen.getAllByText("Waiting for review").length]).toEqual([1, 1]);
  });

  it("shows who reported a pull request's status and when", async () => {
    await show(WAITING);
    const row = within(card(2)).getByText("acme/web").closest("li")!;
    expect(row).toHaveTextContent("Reported by Homer · 3 h ago");
    expect(within(row).getByText("3 h ago")).toHaveAttribute("datetime", ago(3 * HOUR));
  });

  it("shows a status read from the Git host with the host's name, and a problem with reading it", async () => {
    await show([set(1), set(2, { waitingFor: { tasks: [], pullRequests: [
      pullRequest(7, { status: "open", source: "host", at: ago(2 * 60_000), by: null, problem: "timeout" }),
    ] } })]);
    const row = within(card(2)).getByText("acme/web").closest("li")!;
    expect(row).toHaveTextContent("GitHub · 2 min ago");
    expect(row).toHaveTextContent("GitHub didn't answer in time.");
  });

  it("counts a branch without a pull request on its own, and shows the branch", async () => {
    await show([set(1), set(2, { waitingFor: { tasks: [task("A"), task("B", "to_verify")], pullRequests: [
      pullRequest(7, reported("approved")), pullRequest(8, reported("draft"), { repository: "acme/api" }), pullRequest(null, NO_STATUS, { repository: "acme/docs" }),
    ] } })]);
    expect(card(2)).toHaveTextContent("Waits for 2 tasks, 2 PRs and 1 branch without a PR:");
    const row = within(card(2)).getByText("acme/docs").closest("li")!;
    expect(row).toHaveTextContent("idea/csv-export");
    expect(row).toHaveTextContent("No PR yet");
    expect(within(row).queryByRole("link")).toBeNull();
    expect(within(card(2)).getByText("acme/web").closest("li")).not.toHaveTextContent("idea/csv-export");
  });

  it("says which closed pull request a set waits for, without the comments", async () => {
    await show([set(1, { state: "done" }), set(2, { waitingFor: { tasks: [], pullRequests: [pullRequest(7, reported("closed"))] } })]);
    const row = within(card(2)).getByText("acme/web").closest("li")!;
    expect(row).toHaveTextContent("Closed");
    expect(row).toHaveTextContent("Closed without merging. Set 2 keeps waiting until a PR that replaces it is merged.");
    expect(within(row).getByRole("link", { name: "PR #7" })).toBeInTheDocument();
  });

  it("names the set of each awaited item when they come from more than one set", async () => {
    await show([set(1), set(2), set(3, { waitingFor: { tasks: [task("Build Library"), task("Build App", "assigned", 2)], pullRequests: [pullRequest(7, reported("open"), { setPosition: 2 })] } })]);
    const rows = within(within(card(3)).getByRole("list")).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Set 1");
    expect(rows[1]).toHaveTextContent("Set 2");
    expect(rows[2]).toHaveTextContent("Set 2");
  });

  it("keeps a task and a record in a project the viewer can't open to a line without a name", async () => {
    await show([set(1), set(2, { waitingFor: { tasks: [{ hidden: true }], pullRequests: [{ hidden: true }] } })]);
    expect(card(2)).toHaveTextContent("Waits for 1 task and 1 PR:");
    expect(card(2)).toHaveTextContent("A task in a project you can't access");
    expect(card(2)).toHaveTextContent("A branch or PR in a project you can't access");
  });

  it("says which set can start now, and why", async () => {
    await show([set(1, { state: "done" }), set(2, { state: "can_start", earlierFinished: true })]);
    expect(card(2)).toHaveTextContent("Can start");
    expect(card(2)).toHaveTextContent("Every task in the earlier sets is finished and the recorded PRs are merged.");
    expect(card(2)).not.toHaveTextContent("Waits for");
    expect(within(card(2)).queryByRole("button")).toBeNull();
    expect(card(1)).not.toHaveTextContent("Every task in the earlier sets");
  });

  it("shows who let a set start, when and why", async () => {
    const allowed = { by: { uuid: "u1", name: "Marge" }, reason: "The merge was not recorded", at: "2026-12-24T09:30:00.000Z" };
    await show([set(1), set(2, { state: "can_start", allowed }), set(3, { state: "in_progress", allowed: { ...allowed, by: { uuid: "u2", name: null } } })]);
    expect(card(2)).toHaveTextContent("Marge let this set start · Dec 24, 2026");
    expect(card(2)).toHaveTextContent("Reason: The merge was not recorded");
    expect(within(card(2)).getByText(/Dec 24, 2026/)).toHaveAttribute("datetime", allowed.at);
    expect(card(2)).not.toHaveTextContent("Every task in the earlier sets");
    expect(card(3)).toHaveTextContent("A person let this set start");
  });

  it.each([["zh", zh, "第 2 组", "正在等待 1 个任务、1 个 PR："], ["ja", ja, "セット 2", "課題 1 件、PR 1 件を待っています："], ["ko", ko, "세트 2", "대기 대상: 작업 1개 및 PR 1개"]] as const)(
    "has every text in %s", async (locale, messages, label, heading) => {
      await show([...WAITING, set(3, { state: "can_start", earlierFinished: true, allowed: { by: { uuid: "u1", name: "Marge" }, reason: "R", at: ago(HOUR) } })], { locale: [locale, messages] });
      expect(card(2)).toHaveTextContent(label);
      expect(card(2)).toHaveTextContent(heading);
      await userEvent.click(within(card(2)).getByRole("button"));
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
    });
});

describe("a link about the sets", () => {
  const scroll = vi.fn();
  const original = Element.prototype.scrollIntoView;
  beforeEach(() => { scroll.mockReset(); Element.prototype.scrollIntoView = scroll; });
  afterEach(() => { Element.prototype.scrollIntoView = original; window.history.replaceState(null, "", "/"); });

  it("brings the section into view once, when the sets are first shown", async () => {
    window.history.replaceState(null, "", "/projects/p1/dashboard?panel=i1&tab=overview#sets");
    await show(WAITING);
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    expect(scroll.mock.contexts[0]).toBe(screen.getByTestId("task-sets-section"));
    expect(scroll).toHaveBeenCalledWith({ block: "start" });
    // A later change must not move the page under the reader.
    stored = [set(1, { state: "done" }), set(2, { state: "can_start", earlierFinished: true })];
    await goLive("task");
    expect(card(2)).toHaveTextContent("Can start");
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("waits for the first sets when the idea has none yet", async () => {
    window.history.replaceState(null, "", "/projects/p1/dashboard?panel=i1&tab=overview#sets");
    await show([]);
    expect(scroll).not.toHaveBeenCalled();
    stored = WAITING;
    await goLive("idea:i1");
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("comes into view again when the page says that such a link arrived, also when the address no longer ends in it", async () => {
    const view = await show(WAITING);
    expect(scroll).not.toHaveBeenCalled();
    view.rerender(section({ bring: 1 }));
    expect(scroll).toHaveBeenCalledTimes(1);
    view.rerender(section({ bring: 1 }));
    await goLive("task");
    expect(scroll).toHaveBeenCalledTimes(1);
    view.rerender(section({ bring: 2 }));
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  it("has the name that the end of the link asks for", async () => {
    await show(WAITING);
    expect(screen.getByTestId("task-sets-section")).toHaveAttribute("id", "sets");
  });

  it.each(["", "#notes"])("leaves the page where it is for an address that ends in '%s'", async (hash) => {
    window.history.replaceState(null, "", `/projects/p1/dashboard?panel=i1&tab=overview${hash}`);
    await show(WAITING);
    expect(scroll).not.toHaveBeenCalled();
  });
});

describe("the section updates by itself", () => {
  it("reads again when a task changes and when a branch record of the idea changes", async () => {
    await show(WAITING);
    expect(card(2)).toHaveTextContent("Waiting");
    stored = [set(1, { state: "done" }), set(2, { state: "can_start", earlierFinished: true })];
    await goLive("task");
    expect(card(2)).toHaveTextContent("Can start");
    stored = [set(1, { state: "done" }), set(2, { waitingFor: { tasks: [], pullRequests: [pullRequest(7, reported("closed"))] } })];
    await goLive("idea:i1");
    expect(card(2)).toHaveTextContent("Closed without merging.");
    expect(loads()).toBe(3);
  });

  it("combines a burst of events into one read, and shows the last change", async () => {
    await show(WAITING);
    vi.useFakeTimers({ now: NOW });
    sendLive("task");
    await pass(300);
    stored = [set(1, { state: "in_progress", taskCount: { finished: 2, total: 2 } }), set(2)];
    sendLive("task");
    await pass(300);
    sendLive("idea:i1");
    await pass(300);
    // The last change of the burst, 100 ms before the read.
    stored = [set(1, { state: "done", taskCount: { finished: 2, total: 2 } }), set(2, { state: "can_start", earlierFinished: true })];
    sendLive("task");
    await pass(99);
    expect(loads()).toBe(1);
    expect(card(2)).toHaveTextContent("Waiting");
    await pass(1);
    expect(loads()).toBe(2);
    expect(card(1)).toHaveTextContent("Done");
    expect(card(2)).toHaveTextContent("Can start");
    // Nothing is left over from the burst, and the next event starts a wait of its own.
    await pass(10 * COMBINE_MS);
    expect(loads()).toBe(2);
    stored = [set(1, { state: "done" }), set(2, { state: "in_progress" })];
    sendLive("task");
    await pass(COMBINE_MS - 1);
    expect(loads()).toBe(2);
    await pass(1);
    expect(loads()).toBe(3);
    expect(card(2)).toHaveTextContent("In progress");
  });

  it("reads once a second while events keep arriving, so a steady stream never holds the read back", async () => {
    await show(WAITING);
    vi.useFakeTimers({ now: NOW });
    for (let sent = 0; sent < 25; sent++) {
      sendLive("task");
      await pass(200);
    }
    expect(loads()).toBe(1 + 5);
  });

  it("reads again for an event that arrives while a read is on its way", async () => {
    await show(WAITING);
    vi.useFakeTimers({ now: NOW });
    let finish!: () => void;
    mocks.fetch.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(reply()); }));
    sendLive("task");
    await pass(COMBINE_MS);
    expect(loads()).toBe(2);
    stored = [set(1, { state: "done" }), set(2, { state: "can_start", earlierFinished: true })];
    sendLive("task");
    await act(async () => finish());
    expect(card(2)).toHaveTextContent("Can start");
    stored = [set(1, { state: "done" }), set(2, { state: "in_progress" })];
    await pass(COMBINE_MS);
    expect(loads()).toBe(3);
    expect(card(2)).toHaveTextContent("In progress");
  });

  it("drops a read that still waits when the page shows another idea, or the section goes", async () => {
    const view = await show(WAITING);
    vi.useFakeTimers({ now: NOW });
    sendLive("task");
    view.rerender(section({ ideaUuid: "i2" }));
    await pass(COMBINE_MS);
    expect(mocks.fetch.mock.calls.map(([url]) => url)).toEqual(["/api/ideas/i1/task-sets", "/api/ideas/i2/task-sets"]);
    sendLive("task");
    view.unmount();
    await pass(COMBINE_MS);
    expect(loads()).toBe(2);
  });

  it("reads again every minute while the page is visible, and keeps the times right", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    await show(WAITING);
    expect(card(2)).toHaveTextContent("3 h ago");
    await act(async () => { await vi.advanceTimersByTimeAsync(60 * 60_000); });
    expect(card(2)).toHaveTextContent("4 h ago");
    expect(loads()).toBe(61);
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
    expect(loads()).toBe(61);
    Reflect.deleteProperty(document, "visibilityState");
  });

  it("keeps what is shown when a reload fails, and goes away when the idea is no longer the viewer's to open", async () => {
    await show(WAITING);
    reply = () => answer(500, { success: false });
    await goLive("task");
    expect(cards()).toHaveLength(2);
    mocks.fetch.mockRejectedValueOnce(new Error("offline"));
    await goLive("task");
    expect(cards()).toHaveLength(2);
    reply = () => answer(403, { success: false });
    await goLive("task");
    expect(screen.queryByTestId("task-sets-section")).toBeNull();
  });

  it("starts again for another idea", async () => {
    const view = await show(WAITING);
    stored = [];
    view.rerender(section({ ideaUuid: "i2" }));
    await waitFor(() => expect(onLoaded).toHaveBeenCalledWith({ ideaUuid: "i2", count: 0 }));
    expect(screen.queryByTestId("task-sets-section")).toBeNull();
    expect(mocks.fetch).toHaveBeenLastCalledWith("/api/ideas/i2/task-sets", { cache: "no-store" });
  });
});

describe("letting a waiting set start", () => {
  const open = async (options: Options = {}) => {
    await show(WAITING, options);
    await userEvent.click(within(card(2)).getByRole("button", { name: "Let this set start" }));
    return screen.findByRole("dialog", { name: "Let this set start" });
  };
  const reasonBox = () => screen.getByRole("textbox", { name: /Reason/ });

  it("offers no button to a person who can only view the project", async () => {
    await show(WAITING, { level: "viewer" });
    expect(card(2)).toHaveTextContent("Waits for 1 task and 1 PR:");
    expect(screen.queryByRole("button", { name: "Let this set start" })).toBeNull();
  });

  it("offers the button only on a set that waits", async () => {
    await show([...WAITING, set(3, { state: "can_start" })]);
    expect(screen.getAllByRole("button", { name: "Let this set start" })).toHaveLength(1);
    expect(within(card(2)).getByRole("button", { name: "Let this set start" })).toBeInTheDocument();
  });

  it("says in the dialog what the set waits for and what is recorded", async () => {
    const dialog = await open();
    expect(dialog).toHaveTextContent("Set 2, “App”, waits for 1 task and 1 PR. If you let it start, its tasks can start before these are finished and merged.");
    const rows = within(within(dialog).getByRole("list", { name: "Set 2 waits for:" })).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining("Build Library"), expect.stringContaining("Reported by Homer")]);
    expect(dialog).toHaveTextContent(`${PRODUCT_NAME} may notify the idea's owner that the set can start.`);
    expect(dialog).toHaveTextContent("0 / 500");
    expect(reasonBox()).toHaveAttribute("maxlength", "500");
  });

  it("requires a reason: an empty or blank one is not sent, and the field says so", async () => {
    const dialog = await open();
    await userEvent.click(within(dialog).getByRole("button", { name: "Let it start" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Give a reason before you let the set start.");
    expect(reasonBox()).toHaveAttribute("aria-invalid", "true");
    expect(reasonBox()).toHaveAccessibleDescription(/Give a reason before you let the set start\./);
    expect(reasonBox()).toHaveFocus();
    await userEvent.type(reasonBox(), "   ");
    expect(within(dialog).queryByRole("alert")).toBeNull();
    await userEvent.keyboard("{Tab}{Tab}{Enter}");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Give a reason");
    expect(mocks.allow).not.toHaveBeenCalled();
  });

  it("sends the reason, closes, and shows who allowed it and why", async () => {
    let done!: (result: unknown) => void;
    mocks.allow.mockReturnValue(new Promise((resolve) => { done = resolve; }));
    const dialog = await open();
    await userEvent.type(reasonBox(), "  The merge was not recorded ");
    expect(dialog).toHaveTextContent("29 / 500");
    await userEvent.click(within(dialog).getByRole("button", { name: "Let it start" }));
    expect(mocks.allow).toHaveBeenCalledExactlyOnceWith("s2", "The merge was not recorded");
    // While it is saved, nothing can be sent twice or closed.
    expect(within(dialog).getByRole("button", { name: "Processing..." })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    stored = [WAITING[0], set(2, { state: "can_start", allowed: { by: { uuid: "u1", name: "Marge" }, reason: "The merge was not recorded", at: ago(0) } })];
    // The reload answers after the dialog is gone, as in a browser: the button is still there when the dialog closes.
    let reloaded!: () => void;
    mocks.fetch.mockImplementationOnce(() => new Promise((resolve) => { reloaded = () => resolve(reply()); }));
    await act(async () => done({ success: true }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Let this set start" })).toBeInTheDocument();
    expect(screen.getByTestId("task-sets-section")).toHaveFocus();
    await act(async () => reloaded());
    expect(card(2)).toHaveTextContent("Marge let this set start");
    expect(card(2)).toHaveTextContent("Reason: The merge was not recorded");
    expect(screen.queryByRole("button", { name: "Let this set start" })).toBeNull();
    // The button is gone with the wait, so the section takes the focus.
    expect(screen.getByTestId("task-sets-section")).toHaveFocus();
  });

  it.each([
    ["CONFLICT", "This set no longer waits for anything."],
    ["FORBIDDEN", "Only a person who can edit the project can let a set start."],
    ["NOT_FOUND", "This could not be saved. Try again."],
    [undefined, "This could not be saved. Try again."],
  ])("says why it was refused (%s) and keeps the reason", async (code, text) => {
    mocks.allow.mockResolvedValue({ success: false, error: "English text of the API", ...(code && { code }) });
    const dialog = await open();
    await userEvent.type(reasonBox(), "Because");
    await userEvent.click(within(dialog).getByRole("button", { name: "Let it start" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(text);
    expect(dialog).not.toHaveTextContent("English text of the API");
    expect(reasonBox()).toHaveValue("Because");
    expect(within(dialog).getByRole("button", { name: "Let it start" })).toBeEnabled();
    fireEvent.change(reasonBox(), { target: { value: "Because of this" } });
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("says that the reason is missing when the server says so, and that it failed when there is no answer", async () => {
    mocks.allow.mockResolvedValueOnce({ success: false, error: "x", code: "VALIDATION_ERROR" }).mockRejectedValueOnce(new Error("offline"));
    const dialog = await open();
    await userEvent.type(reasonBox(), "Because");
    await userEvent.click(within(dialog).getByRole("button", { name: "Let it start" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Give a reason before you let the set start.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Let it start" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("This could not be saved. Try again.");
  });

  it("closes with Cancel and with Escape, sends nothing, and gives the focus back to the button", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const button = within(card(2)).getByRole("button", { name: "Let this set start" });
    expect(button).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(button).toHaveFocus();
    expect(mocks.allow).not.toHaveBeenCalled();
  });

  it("closes the dialog when the set stops waiting meanwhile", async () => {
    await open();
    stored = [set(1, { state: "done" }), set(2, { state: "can_start", earlierFinished: true })];
    await goLive("task");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The set waits again later: the dialog that nobody asked for stays away.
    stored = WAITING;
    await goLive("task");
    expect(card(2)).toHaveTextContent("Waiting");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
