// @vitest-environment jsdom
// The task drafts of a proposal with sets, grouped by set, and the plain list of one without sets.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../../messages/en.json";
import type { TaskSetDraft } from "@/types/task-set";

const page = vi.hoisted(() => ({ notify: undefined as ((event: { action: string }) => Promise<void>) | undefined, refresh: vi.fn(), latest: {} as object }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: page.refresh, push: vi.fn() }) }));
vi.mock("@/hooks/use-presence", () => ({ usePresence: () => ({ getPresence: () => [] }), injectPresence: vi.fn() }));
vi.mock("@/hooks/use-dark-class", () => ({ useDarkClass: () => false }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: (_type: string, _uuid: string, notify: typeof page.notify) => { page.notify = notify; } }));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => true }));
vi.mock("@/components/ui/presence-indicator", () => ({ PresenceIndicator: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/components/export-dropdown", () => ({ ExportDropdown: () => null }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: () => null }));
vi.mock("@xyflow/react/dist/style.css", () => ({}));
vi.mock("../task-draft-detail-panel", () => ({ TaskDraftDetailPanel: () => null }));
vi.mock("../actions", () => ({ getProposalDraftsAction: async () => page.latest }));

import { ProposalEditor } from "../proposal-editor";

const TASKS = ["a", "b", "c", "d"].map((uuid) => ({ uuid, title: `Task ${uuid}` }));
const set = (title: string, taskDraftUuids: string[], reason: string | null = null): TaskSetDraft => ({ uuid: `set-${title}`, title, reason, taskDraftUuids });
const SETS = [set("One", ["a"]), set("Two", ["b"], "Needs the package"), set("Three", ["c"], "Needs the deploy"), set("Four", ["d"], "Needs it too")];

const show = (taskSetDrafts?: TaskSetDraft[], status = "draft") => render(
  <NextIntlClientProvider locale="en" messages={en}>
    <ProposalEditor proposalUuid="p" projectUuid="x" status={status} documentDrafts={null} taskDrafts={TASKS} taskSetDrafts={taskSetDrafts} />
  </NextIntlClientProvider>,
);
/** Title of each group with the text around it and its cards. */
const groups = () => screen.queryAllByRole("heading", { level: 3 }).map((heading) => heading.closest("section")!);
const cards = (group: HTMLElement) => within(group).getAllByText(/^Task /).map((card) => card.textContent);
const update = async (latest: object) => {
  page.latest = { status: "draft", documentDrafts: [], ...latest };
  await act(async () => { await page.notify!({ action: "updated" }); });
};

describe("task drafts by set", () => {
  beforeEach(() => { vi.useFakeTimers(); page.refresh.mockClear(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it("shows each set with its reason and the sets it waits for", () => {
    show(SETS, "pending");
    const texts = groups().map((group) => group.textContent);
    expect(texts).toHaveLength(4);
    expect(texts[0]).toMatch(/^Set 1One1 task/);
    expect(texts[0]).not.toMatch(/Reason|Waits/);
    expect(texts[1]).toMatch(/^Set 2Two1 taskReason: Needs the packageWaits for set 1/);
    expect(texts[2]).toMatch(/Reason: Needs the deployWaits for sets 1 and 2/);
    expect(texts[3]).toMatch(/Waits for sets 1 to 3/);
    expect(groups().map(cards)).toEqual([["Task a"], ["Task b"], ["Task c"], ["Task d"]]);
  });

  it("is one plain list without sets", () => {
    for (const none of [undefined, []]) {
      show(none);
      expect(groups()).toEqual([]);
      expect(screen.getAllByText(/^Task [a-d]$/)).toHaveLength(4);
      expect(screen.queryByText(/Waits for|Not in a set/)).toBeNull();
      cleanup();
    }
  });

  it("shows the drafts that are in no set after the sets", () => {
    show([set("One", ["a", "b"]), set("Two", ["c"], "r")]);
    expect(groups().map(cards)).toEqual([["Task a", "Task b"], ["Task c"], ["Task d"]]);
    expect(groups()[2].textContent).toMatch(/^Not in a set1 task/);
  });

  it("follows a change of the sets, and has the checklist read again", async () => {
    show();
    await update({ taskDrafts: TASKS, taskSetDrafts: SETS });
    expect(groups()).toHaveLength(4);
    expect(page.refresh).toHaveBeenCalledTimes(1);
    await update({ taskDrafts: TASKS, taskSetDrafts: SETS });
    expect(page.refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps a removed draft in its set until it has faded out", async () => {
    const two = [set("One", ["a", "b"]), set("Two", ["c", "d"], "r")];
    show(two);
    await update({ taskDrafts: TASKS.filter(({ uuid }) => uuid !== "b"), taskSetDrafts: [set("One", ["a"]), two[1]] });
    expect(groups().map(cards)).toEqual([["Task a", "Task b"], ["Task c", "Task d"]]);
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(groups().map(cards)).toEqual([["Task a"], ["Task c", "Task d"]]);
  });
});
