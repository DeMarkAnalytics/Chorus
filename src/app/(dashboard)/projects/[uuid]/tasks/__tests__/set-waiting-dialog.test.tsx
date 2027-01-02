// @vitest-environment jsdom
// The "can't start yet" dialog of the Kanban and the task panel, for a task whose set waits.
import "@testing-library/jest-dom/vitest";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";
import ja from "../../../../../../../messages/ja.json";
import ko from "../../../../../../../messages/ko.json";
import zh from "../../../../../../../messages/zh.json";

const mocks = vi.hoisted(() => ({ force: vi.fn() }));
vi.mock("../actions", () => ({ forceMoveTaskToColumnAction: mocks.force }));
vi.mock("@/components/chorus-link", () => ({ ChorusLink: (props: ComponentProps<"a">) => <a {...props} /> }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), info: vi.fn() } }));

import { BLOCKER_STATUS_COLORS } from "@/lib/task-status-style";
import type { TaskSetOfTask } from "@/services/task-set-view.service";
import { DependencyBlockedDialog, type BlockedStart } from "../dependency-blocked-dialog";

const taskSet: TaskSetOfTask = {
  idea: { uuid: "i1", projectUuid: "p1" }, hasStarted: false, waits: true,
  sets: [{ uuid: "s1", position: 1, title: "Library", isMerged: false }, { uuid: "s2", position: 2, title: "App", isMerged: false }],
  set: {
    uuid: "s2", position: 2, title: "App", reason: "Needs the package", state: "waiting", taskCount: { finished: 0, total: 2 }, allowed: null, earlierFinished: false, isMerged: false,
    waitingFor: {
      tasks: [{ uuid: "t1", title: "Build Library", status: "in_progress", setPosition: 1 }],
      pullRequests: [{
        uuid: "r1", hostId: "github", repository: "acme/web", branch: "idea/csv-export", setPosition: 1, closed: true, label: null, pullRequest: { number: 7, url: "https://github.com/acme/web/pull/7" },
        status: { status: "closed", source: "report", at: "2026-12-25T09:00:00.000Z", by: { type: "agent", uuid: "a1", name: "Homer" }, problem: null },
      }],
    },
  },
};
const blocker = { uuid: "b1", title: "Other blocker", status: "open", assignee: null, sessionCheckin: null };
const block = { reason: "Waits for legal", waitingOn: null, until: null, pullRequest: null, since: "2026-12-24T08:00:00.000Z", setBy: null };
const start = (over: Partial<BlockedStart> = {}): BlockedStart => ({ taskUuid: "t2", expectedStatus: "assigned", title: "Build App", blockers: [], set: taskSet, ...over });
const onClose = vi.fn();
const onForced = vi.fn();
/** The footer's Close. The dialog's own X has the same name. */
const closeButton = () => screen.getAllByRole("button", { name: "Close" }).find((button) => !button.querySelector("svg"))!;

function show(blocked: BlockedStart | null, locale = "en", messages: object = en) {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages as typeof en} timeZone="UTC" onError={(error) => { throw error; }}>
      <DependencyBlockedDialog blocked={blocked} onClose={onClose} onForced={onForced} onStatusChanged={vi.fn()} />
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.setSystemTime(new Date("2026-12-25T12:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the dialog for a task whose set waits", () => {
  it("names the set and what it waits for", () => {
    show(start());
    const dialog = screen.getByRole("dialog", { name: "This task can't start yet" });
    expect(dialog).toHaveTextContent("“Build App” is in set 2, “App”. The tasks of this set can't start until every task in the earlier sets is finished and the recorded PRs are merged.");
    expect(dialog).toHaveTextContent("Reason: Needs the package");
    expect(dialog).toHaveTextContent("Waiting");
    const rows = within(within(dialog).getByRole("list", { name: "Set 2 waits for 1 task and 1 PR:" })).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Build Library");
    expect(rows[1]).toHaveTextContent("acme/web");
    expect(rows[1]).toHaveTextContent("Reported by Homer · 3 h ago");
    expect(rows[1]).toHaveTextContent("Closed without merging. Set 2 keeps waiting until a PR that replaces it is merged.");
    expect(within(rows[1]).getByRole("link", { name: "PR #7" })).toBeInTheDocument();
    expect(dialog).toHaveTextContent("A person who can edit the project can let the set start on the idea's page, with a reason.");
  });

  it("shows the awaited task's status in the colours of the list of blocking tasks", () => {
    show(start());
    const badge = within(screen.getByRole("dialog")).getByText("In Progress");
    for (const name of BLOCKER_STATUS_COLORS.in_progress.split(" ")) expect(badge).toHaveClass(name);
  });

  it("offers no forced move, and links to the idea's page", async () => {
    show(start());
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.queryByRole("button", { name: "Start anyway" })).toBeNull();
    expect(dialog.queryByRole("button", { name: "Cancel" })).toBeNull();
    const link = dialog.getByRole("link", { name: "Open the idea" });
    expect(link).toHaveAttribute("href", "/projects/p1/dashboard?panel=i1&tab=overview#sets");
    link.addEventListener("click", (event) => event.preventDefault());
    await userEvent.click(link);
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(closeButton());
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(mocks.force).not.toHaveBeenCalled();
    expect(onForced).not.toHaveBeenCalled();
  });

  it("reaches the link and Close with the keyboard, and closes with Escape", async () => {
    show(start());
    const dialog = within(screen.getByRole("dialog"));
    const stops: (Element | null)[] = [];
    for (let i = 0; i < 5; i++) {
      await userEvent.tab();
      stops.push(document.activeElement);
    }
    expect(stops).toContain(dialog.getByRole("link", { name: "PR #7" }));
    expect(stops).toContain(closeButton());
    expect(stops).toContain(dialog.getByRole("link", { name: "Open the idea" }));
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves the link out when the viewer can't open the idea's project", () => {
    show(start({ set: { ...taskSet, idea: null } }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.queryByRole("link", { name: "Open the idea" })).toBeNull();
    expect(closeButton()).toBeInTheDocument();
    expect(dialog.queryByRole("button", { name: "Start anyway" })).toBeNull();
  });

  it("lists the task's other unfinished dependencies too, each task once, and still offers no forced move", () => {
    show(start({ blockers: [blocker] }));
    const dialog = screen.getByRole("dialog", { name: "This task can't start yet" });
    expect(dialog).toHaveTextContent("“Build App” has unresolved dependencies, and it is in set 2, “App”, which waits for earlier work.");
    expect(within(dialog).getAllByText("Other blocker")).toHaveLength(1);
    expect(within(dialog).getAllByText("Build Library")).toHaveLength(1);
    expect(within(dialog).queryByRole("button", { name: "Start anyway" })).toBeNull();
  });

  it("shows a manual block with the set", () => {
    show(start({ block }));
    const dialog = screen.getByRole("dialog", { name: "This task can't start yet" });
    expect(dialog).toHaveTextContent("The tasks of this set can't start until every task in the earlier sets is finished and the recorded PRs are merged. It is also marked as blocked.");
    expect(dialog).toHaveTextContent("Waits for legal");
    expect(within(dialog).queryByRole("button", { name: "Start anyway" })).toBeNull();
  });

  it("keeps the dialog of a start that only dependencies stop as it was", () => {
    show(start({ set: null, blockers: [blocker] }));
    const dialog = within(screen.getByRole("dialog", { name: "This task is blocked" }));
    expect(dialog.getByRole("button", { name: "Start anyway" })).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(dialog.queryByRole("link", { name: "Open the idea" })).toBeNull();
    expect(screen.getByRole("dialog")).not.toHaveTextContent("Set 2");
  });

  it("shows nothing while no start is refused", () => {
    show(null);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([["zh", zh], ["ja", ja], ["ko", ko]] as const)("has every text in %s", (locale, messages) => {
    const t = createTranslator({ locale, messages: messages as typeof en, namespace: "taskSets" });
    show(start({ blockers: [blocker], block }), locale, messages);
    const dialog = screen.getByRole("dialog", { name: t("blocked.title") });
    expect(dialog).toHaveTextContent(t("blocked.both", { task: "Build App", position: 2, title: "App" }));
    expect(dialog).toHaveTextContent(t("blocked.alsoFlag"));
    expect(dialog).toHaveTextContent(t("blocked.hint"));
    expect(dialog).toHaveTextContent(t("closedWithoutMerging", { position: 2 }));
    expect(within(dialog).getByRole("link", { name: t("blocked.openIdea") })).toBeInTheDocument();
    for (const text of [t("blocked.title"), t("blocked.hint"), t("blocked.openIdea")]) expect(text).not.toBe(en.taskSets.blocked.title);
    expect(t("blocked.hint")).not.toBe(en.taskSets.blocked.hint);
  });
});
