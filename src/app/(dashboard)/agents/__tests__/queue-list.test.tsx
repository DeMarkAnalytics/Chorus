// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it } from "vitest";
import type { BlockingTask } from "@/services/dependency-blockers.service";
import type { HumanGate } from "@/services/human-gates.service";
import type { AgentQueue, InProgressEntry, NextUpEntry, NowEntry, QueueBlocker, QueueEntry } from "@/services/agent-queue.service";
import enFile from "../../../../../messages/en.json";
import ja from "../../../../../messages/ja.json";
import ko from "../../../../../messages/ko.json";
import zh from "../../../../../messages/zh.json";
import { QueueList } from "../queue-list";
import { PRODUCT_NAME } from "@/lib/brand";
import { withProductName } from "@/i18n/product-name";

const en = withProductName(enFile);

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
  return render(<NextIntlClientProvider locale={locale} timeZone="UTC" messages={messages}><QueueList queue={queue} viewerUuid="viewer" /></NextIntlClientProvider>);
}

const group = (name: string) => screen.getByRole("region", { name });
const rows = (name: string) => within(group(name)).getAllByRole("listitem");

const blockerTask = (title: string, state: BlockingTask["state"], extra: Partial<BlockingTask> = {}): BlockingTask => ({
  uuid: title, projectUuid: "prerequisites", title, state, assignee: null, ...extra,
});
const humanGate = (kind: HumanGate["kind"], extra: Partial<HumanGate> = {}): HumanGate => ({
  kind, uuid: kind, item: { type: "task", uuid: "1", projectUuid: "project", title: "Task 1" },
  waitingFor: [], since: "2027-01-01T00:00:00Z", holdsStart: kind !== "mention", questionCount: null, ...extra,
});
const person = (name: string, uuid = name) => ({ type: "user" as const, uuid, name });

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

  it("marks Next up by readiness and the other groups by the manual flag", () => {
    const blockers: QueueBlocker[] = [{ kind: "dependency", task: { hidden: true } }, { kind: "manual_block" }];
    mount(queueOf({
      now: [active("a", { blockers: [blockers[0]] })],
      inProgress: [idle("b", [], { blockers }), idle("c")],
      nextUp: [next("1", { ready: false }), next("2", { ready: false, blockers }), next("3", { blockers: [humanGate("mention")] }), next("4")],
    }));
    expect(rows("Next up").map((row) => within(row).queryByText("Blocked") !== null)).toEqual([true, true, false, false]);
    expect(within(group("Now")).queryByText("Blocked")).toBeNull();
    const [blocked, unblocked] = rows("In progress, not active");
    expect(within(blocked).getByText("Blocked")).toBeVisible();
    expect(within(unblocked).queryByText("Blocked")).toBeNull();
    expect(rows("Next up")[0]).toHaveTextContent("Task 1MediumBlockedStorefront");
    const mentioned = rows("Next up")[2];
    expect(mentioned).toHaveTextContent("A mention on this task waits for a reply.");
    expect(within(mentioned).getByRole("link", { name: "Open task" })).toHaveAttribute("href", "/projects/project/tasks/3");
  });

  it("describes and links ready, in-progress, waiting, review and hidden dependencies", () => {
    const reviewer = person("Rowan");
    const owner = person("Mina", "viewer");
    mount(queueOf({ nextUp: [next("1", { ready: false, blockers: [
      { kind: "dependency", task: blockerTask("Inventory", "ready", { assignee: owner }), clearFirst: [] },
      { kind: "dependency", task: blockerTask("API", "in_progress"), clearFirst: [] },
      {
        kind: "dependency", task: blockerTask("Pricing", "waiting"), clearFirst: [
          blockerTask("Rates", "waits_for_review", { reviewers: [reviewer] }),
          blockerTask("Tax", "ready", { assignee: owner }),
          { hidden: true },
        ],
      },
      { kind: "dependency", task: blockerTask("Loop", "waiting"), clearFirst: [] },
      { kind: "dependency", task: blockerTask("Labels", "waits_for_review", { reviewers: [reviewer, owner] }), clearFirst: [] },
      { kind: "dependency", task: blockerTask("Orphan", "waits_for_review", { reviewers: [] }), clearFirst: [] },
      { kind: "dependency", task: { hidden: true } },
      { kind: "future" } as unknown as QueueBlocker,
    ] })] }));

    expect(rows("Next up")[0].querySelectorAll("p")).toHaveLength(7);
    const text = rows("Next up")[0];
    for (const line of [
      "Blocked by Inventory (owner Mina (you))", "Blocked by API (no owner). In progress",
      "Blocked by Pricing (no owner). Clear first: Rates (review by Rowan), Tax (owner Mina (you)), a task in a project you can’t access",
      "Blocked by Loop (no owner)", "Blocked by Labels (no owner). Waits for review by Rowan or Mina (you)",
      "Blocked by Orphan (no owner). Waits for review", "Blocked by a task in a project you can’t access",
    ]) expect(text).toHaveTextContent(line);
    for (const title of ["Inventory", "API", "Pricing", "Rates", "Tax", "Loop", "Labels", "Orphan"]) {
      expect(within(text).getByRole("link", { name: title })).toHaveAttribute("href", `/projects/prerequisites/tasks/${title}`);
    }
    expect(within(text).getAllByRole("link")).toHaveLength(9);
  });

  it("marks flagged dependencies directly and in Clear first", () => {
    const inventory = blockerTask("Inventory", "ready", { assignee: person("Mina"), blocked: true });
    const rates = blockerTask("Rates", "waits_for_review", { reviewers: [person("Rowan")], blocked: true });
    mount(queueOf({ nextUp: [next("1", { ready: false, blockers: [
      { kind: "dependency", task: inventory, clearFirst: [] },
      { kind: "dependency", task: blockerTask("Pricing", "waiting"), clearFirst: [inventory, rates] },
    ] })] }));
    expect(rows("Next up")[0]).toHaveTextContent("Blocked by Inventory (owner Mina, marked as blocked)");
    expect(rows("Next up")[0]).toHaveTextContent("Clear first: Inventory (owner Mina, marked as blocked), Rates (review by Rowan, marked as blocked)");
  });

  it("distinguishes an unavailable recipient from an external wait", () => {
    const block = { reason: "Waiting for files", since: "2027-01-01T00:00:00Z", setBy: null, until: null, pullRequest: null, waitingOn: null };
    mount(queueOf({ nextUp: [
      next("1", { ready: false, blockers: [{ kind: "manual_block", block: { ...block, waitingOnUnavailable: true } }] }),
      next("2", { ready: false, blockers: [{ kind: "manual_block", block }] }),
    ] }));
    const [unavailable, outside] = rows("Next up");
    expect(unavailable).toHaveTextContent("Recipient unavailable");
    expect(unavailable).not.toHaveTextContent(`Outside ${PRODUCT_NAME}`);
    expect(outside).toHaveTextContent(`Outside ${PRODUCT_NAME}`);
  });

  it.each([["en", en, ". "], ["zh", zh, "。"], ["ja", ja, "。"], ["ko", ko, ". "]] as const)(
    "adds a reason separator in %s only when needed",
    (locale, messages, separator) => {
      const endings = ["", ".", "。", "!", "?", "！", "？", "…", "！”"];
      mount(queueOf({ now: endings.map((ending, i) => active(String(i), {
        blockers: [{ kind: "manual_block", block: {
          reason: `Waiting${ending}`, since: "2027-01-01T00:00:00Z", setBy: null, until: null, pullRequest: null, waitingOn: null,
        } }],
      })) }), locale, messages as unknown as typeof en);
      rows(messages.agentQueue.now).forEach((row, i) => {
        const ending = endings[i];
        const between = ending ? separator.slice(1) : separator;
        expect(row).toHaveTextContent(`Waiting${ending}${between}${messages.agentQueue.blockers.outside}`);
      });
    },
  );

  it("describes task questions, approval requests, mentions and manual blocks across the groups", () => {
    const recipient = person("Mina", "viewer");
    const setter = person("Rowan");
    const block = { reason: "Sandbox account pending", since: "2027-01-01T00:00:00Z", setBy: setter, until: "2027-01-04T09:00:00Z", pullRequest: null, waitingOn: null };
    mount(queueOf({
      now: [active("a", { blockers: [
        humanGate("questions", { questionCount: 2, waitingFor: [recipient, setter] }),
        humanGate("approval_request", { waitingFor: [setter] }),
      ] })],
      inProgress: [idle("b", [], { blockers: [
        humanGate("mention", { waitingFor: [recipient] }),
        { kind: "manual_block", block },
      ] })],
      nextUp: [
        next("1", { ready: false, blockers: [{ kind: "manual_block", block: { ...block, waitingOn: recipient, until: null, setBy: null } }] }),
        next("2", { ...hidden, ready: false, blockers: [{ kind: "manual_block" }] }),
      ],
    }));
    const [current] = rows("Now");
    expect(current).toHaveTextContent("2 questions on this task wait for an answer from Mina (you) or Rowan.");
    expect(current).toHaveTextContent("An approval request on this task waits for an answer from Rowan.");
    expect(within(current).queryByText("Blocked")).toBeNull();
    for (const action of ["Open questions", "Open request"]) {
      expect(within(current).getByRole("link", { name: action })).toHaveAttribute("href", "/projects/project/tasks/a");
    }
    const [working] = rows("In progress, not active");
    expect(working).toHaveTextContent("A mention on this task waits for a reply from Mina (you).");
    expect(working).toHaveTextContent(`Blocked: Sandbox account pending. Outside ${PRODUCT_NAME} · Until Jan 4, 2027, 9:00 AM · Set by Rowan.`);
    const links = within(working).getAllByRole("link", { name: "Open task" });
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toHaveAttribute("href", "/projects/project/tasks/b");
    const [waiting, privateTask] = rows("Next up");
    expect(waiting).toHaveTextContent("Blocked: Sandbox account pending. Waiting for Mina (you).");
    expect(within(waiting).getByRole("link", { name: "Open task" })).toHaveAttribute("href", "/projects/project/tasks/1");
    expect(privateTask).toHaveTextContent("Private taskMediumBlocked");
    expect(within(privateTask).queryByRole("link")).toBeNull();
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
    const recipient = person("Mina", "viewer");
    const full = queueOf({
      now: [active("a", { blockers: [humanGate("questions", { questionCount: 2, waitingFor: [recipient] })] })],
      inProgress: [idle("b", ["Juno"], { blockers: [humanGate("mention"), humanGate("approval_request")] })],
      nextUp: nextUpTo(6, () => ({ ready: false, queued: true, blockers: [
        { kind: "dependency", task: blockerTask("Inventory", "waiting"), clearFirst: [
          blockerTask("Rates", "waits_for_review", { reviewers: [recipient] }), { hidden: true },
        ] },
        { kind: "manual_block", block: { reason: "API", waitingOn: null, setBy: recipient, since: "2027-01-01T00:00:00Z", until: null } },
      ] })),
      totals: { now: 1, inProgress: 1, nextUp: 120, waiting: 0 },
    });
    for (const queue of [full, queueOf({ inProgress: [idle("b")] }), queueOf({}), null]) {
      const { container, unmount } = mount(queue, locale, messages as unknown as typeof en);
      expect(container).not.toHaveTextContent(/agentQueue|Now|Next up|waiting|Blocked|Queued|Worked|tasks|\{|\}/);
      if (queue === full) {
        expect(within(container).getByRole("link", { name: messages.agentQueue.blockers.openQuestions })).toBeVisible();
        expect(within(container).getAllByRole("link", { name: messages.agentQueue.blockers.openTask })[0]).toBeVisible();
        expect(within(container).getByRole("link", { name: messages.agentQueue.blockers.openRequest })).toBeVisible();
      }
      unmount();
    }
  });
});

it("names the pull request that a flagged task waits for, below the reason", () => {
  const pullRequest = { url: "https://github.com/acme/mail-kit/pull/32", name: "acme/mail-kit#32", host: "GitHub", status: "closed" as const, problem: null };
  const block = { reason: "Needs the new API", since: "2027-01-01T00:00:00Z", setBy: null, until: null, waitingOn: null };
  mount(queueOf({ nextUp: [
    next("1", { ready: false, blockers: [{ kind: "manual_block", block: { ...block, pullRequest } }] }),
    next("2", { ready: false, blockers: [{ kind: "manual_block", block: { ...block, pullRequest: null } }] }),
  ] }));
  const [waits, other] = rows("Next up");
  expect(within(waits).getByRole("link", { name: "acme/mail-kit #32" })).toHaveAttribute("href", pullRequest.url);
  expect(waits).toHaveTextContent(/Needs the new API.*Closed\s*acme\/mail-kit #32/);
  expect(other).not.toHaveTextContent("mail-kit");
});
