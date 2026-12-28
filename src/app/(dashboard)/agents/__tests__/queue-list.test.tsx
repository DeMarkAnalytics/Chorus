// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentQueue, InProgressEntry, NextUpEntry, NowEntry, QueueBlocker, QueueEntry } from "@/services/agent-queue.service";
import en from "../../../../../messages/en.json";
import ja from "../../../../../messages/ja.json";
import ko from "../../../../../messages/ko.json";
import zh from "../../../../../messages/zh.json";
import { QueueList } from "../queue-list";

afterEach(cleanup);

const entry = (name: string, change: Partial<QueueEntry> = {}): QueueEntry => ({
  taskUuid: name, title: `Task ${name}`, status: "assigned", priority: "medium", projectUuid: "project",
  projectName: "Storefront", ideaUuid: null, ideaTitle: null, assignedAt: null, pinnedTo: null, queued: false,
  blockers: [], ...change,
});
const hidden = { title: null, projectName: null };
const active = (name: string, change: Partial<QueueEntry> = {}): NowEntry =>
  ({ ...entry(name, change), sources: ["run"], assignedToAgent: true });
const idle = (name: string, workedOnBy: string[] = [], change: Partial<QueueEntry> = {}): InProgressEntry =>
  ({ ...entry(name, change), workedOnBy: workedOnBy.map((agent) => ({ uuid: agent, name: agent })) });
const next = (name: string, change: Partial<NextUpEntry> = {}): NextUpEntry =>
  ({ ...entry(name), ready: true, ...change });
const nextUpTo = (count: number, change: (number: number) => Partial<NextUpEntry> = () => ({})) =>
  Array.from({ length: count }, (_, index) => next(`${index + 1}`, change(index + 1)));

function queueOf(groups: Partial<Pick<AgentQueue, "now" | "inProgress" | "nextUp" | "totals">>): AgentQueue {
  const { now = [], inProgress = [], nextUp = [] } = groups;
  return {
    generatedAt: "2026-12-27T12:00:00.000Z", agent: { uuid: "agent", name: "Atlas" }, now, inProgress, nextUp,
    totals: { now: now.length, inProgress: inProgress.length, nextUp: nextUp.length, waiting: 0 }, waiting: [], waitingLeftOut: 0, leftOut: 0, ...groups,
  };
}

function mount(queue: AgentQueue | null, locale = "en", messages: typeof en = en) {
  return render(<NextIntlClientProvider locale={locale} timeZone="UTC" messages={messages}><QueueList queue={queue} /></NextIntlClientProvider>);
}

const group = (name: string) => screen.getByRole("region", { name });
const rows = (name: string) => within(group(name)).getAllByRole("listitem");

describe("QueueList", () => {
  it("shows the three groups with every task in the order received", () => {
    mount(queueOf({
      now: [active("z", { priority: "low" }), active("a", { priority: "high" })],
      inProgress: [idle("m", [], { priority: "low" }), idle("b", [], { priority: "high" })],
      nextUp: [next("y", { priority: "low" }), next("c", { priority: "high" })],
    }));
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["Now", "In progress, not active", "Next up"]);
    expect(rows("Now").map((row) => row.textContent)).toEqual(["Task zLowStorefront", "Task aHighStorefront"]);
    expect(rows("In progress, not active").map((row) => row.textContent)).toEqual(["Task mLowStorefront", "Task bHighStorefront"]);
    expect(rows("Next up").map((row) => row.textContent)).toEqual(["1Task yLowStorefront", "2Task cHighStorefront"]);
    expect(group("Now")).toHaveTextContent("2 tasks");
    expect(group("Next up")).toHaveTextContent("2 waiting");
    expect(group("Next up")).not.toHaveTextContent(/blocked/i);
    expect(group("Next up").querySelector("ol")).not.toBeNull();
  });

  it("links a task, and shows its queued mark, folder and machine", () => {
    mount(queueOf({ nextUp: [next("1", { queued: true, pinnedTo: { host: "atlas-mini", cwd: "/home/demo/work/warehouse-app" } }), next("2")] }));
    const [first, second] = rows("Next up");
    expect(within(first).getByRole("link", { name: "Task 1" })).toHaveAttribute("href", "/projects/project/tasks/1");
    for (const text of ["Queued", "work/warehouse-app", "atlas-mini"]) {
      expect(first).toHaveTextContent(text);
      expect(second).not.toHaveTextContent(text);
    }
  });

  it("keeps a hidden task's place, priority and marks without a title, project or link", () => {
    mount(queueOf({ nextUp: [next("1"), next("2", { ...hidden, priority: "high", ready: false }), next("3")] }));
    expect(rows("Next up").map((row) => row.textContent)).toEqual([
      "1Task 1MediumStorefront", "2Private taskHighBlocked", "3Task 3MediumStorefront",
    ]);
    expect(within(rows("Next up")[1]).queryByRole("link")).toBeNull();
  });

  it("names the other agents that work on a task in the second group", () => {
    mount(queueOf({ inProgress: [idle("1", ["Juno"]), idle("2", ["Juno", "Vega"]), idle("3")] }));
    const [one, two, none] = rows("In progress, not active");
    expect(one).toHaveTextContent(/Worked on by Juno$/);
    expect(two).toHaveTextContent(/Worked on by Juno and Vega$/);
    expect(none).not.toHaveTextContent("Worked on by");
  });

  it("marks a Next up task by `ready` alone, and marks nothing in the other groups", () => {
    const blockers: QueueBlocker[] = [{ kind: "dependency", task: { hidden: true } }, { kind: "manual_block" }];
    mount(queueOf({
      now: [active("a", { blockers })],
      inProgress: [idle("b", [], { blockers })],
      nextUp: [next("1", { ready: false }), next("2", { ready: false, blockers }), next("3", { blockers }), next("4")],
    }));
    expect(rows("Next up").map((row) => within(row).queryByText("Blocked") !== null)).toEqual([true, true, false, false]);
    expect(within(group("Now")).queryByText("Blocked")).toBeNull();
    expect(within(group("In progress, not active")).queryByText("Blocked")).toBeNull();
  });

  it("counts blocked tasks that are not visible", () => {
    mount(queueOf({ nextUp: nextUpTo(7, (number) => ({ ready: number < 5, ...(number === 7 && hidden) })) }));
    expect(rows("Next up")).toHaveLength(5);
    expect(group("Next up")).toHaveTextContent("7 waiting · 3 blocked");
  });

  it("has no button for 5 waiting tasks", () => {
    mount(queueOf({ nextUp: nextUpTo(5) }));
    expect(rows("Next up")).toHaveLength(5);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("opens the rest by mouse, and closes it again", async () => {
    const user = userEvent.setup();
    mount(queueOf({ nextUp: nextUpTo(9) }));
    const button = screen.getByRole("button", { name: "+4 more" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    await user.click(button);
    expect(rows("Next up").map((row) => row.textContent?.[0])).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9"]);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(button).toHaveAccessibleName("Show fewer");
    await user.click(button);
    expect(rows("Next up")).toHaveLength(5);
    expect(button).toHaveFocus();
  });

  it.each([["visible", {}], ["hidden", hidden]])("moves keyboard focus to the first task that appears (%s)", async (_, sixth) => {
    const user = userEvent.setup();
    mount(queueOf({ nextUp: nextUpTo(7, (number) => (number === 6 ? sixth : {})) }));
    screen.getByRole("button", { name: "+2 more" }).focus();
    await user.keyboard("{Enter}");
    expect(rows("Next up")[5]).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("link", { name: sixth === hidden ? "Task 7" : "Task 6" })).toHaveFocus();
  });

  it("says so when the queue returned only the first 100 tasks", async () => {
    mount(queueOf({ now: [active("a")], nextUp: nextUpTo(100), totals: { now: 1, inProgress: 0, nextUp: 1250, waiting: 0 } }));
    expect(group("Next up")).toHaveTextContent("1,250 waiting");
    expect(screen.getByRole("button", { name: "+95 more" })).toBeVisible();
    expect(group("Next up")).toHaveTextContent(/Only the first 100 of 1,250 tasks are listed\.$/);
    expect(group("Now")).not.toHaveTextContent("Only the first");
  });

  it("has a text for each empty state", () => {
    const { unmount } = mount(queueOf({ nextUp: [next("1")] }));
    expect(group("Now")).toHaveTextContent(/^NowAtlas isn't working on a task right now\.$/);
    expect(screen.queryByRole("region", { name: "In progress, not active" })).toBeNull();
    unmount();

    const { container, unmount: unmountPartly } = mount(queueOf({ now: [active("1")] }));
    expect(group("Now")).toHaveTextContent("1 task");
    expect(group("Next up")).toHaveTextContent(/^Next upNo tasks are waiting\.$/);
    expect(container.querySelectorAll("section")).toHaveLength(2);
    unmountPartly();

    expect(mount(queueOf({})).container).toHaveTextContent(/^Atlas has no tasks in its queue\.$/);
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("says so when the queue could not be read", () => {
    mount(null);
    expect(screen.getByText("The queue couldn't be read. Reload the page to try again.")).toBeVisible();
  });

  it.each([["zh", zh], ["ja", ja], ["ko", ko]])("has every text in %s", (locale, messages) => {
    const full = queueOf({
      now: [active("a")],
      inProgress: [idle("b", ["Juno"])],
      nextUp: nextUpTo(6, () => ({ ready: false, queued: true })),
      totals: { now: 1, inProgress: 1, nextUp: 120, waiting: 0 },
    });
    for (const queue of [full, queueOf({ inProgress: [idle("b")] }), queueOf({}), null]) {
      const { container, unmount } = mount(queue, locale, messages as unknown as typeof en);
      expect(container).not.toHaveTextContent(/agentQueue|Now|Next up|waiting|Blocked|Queued|Worked|tasks|\{|\}/);
      unmount();
    }
  });
});
