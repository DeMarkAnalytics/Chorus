// @vitest-environment jsdom
//
// Task detail panel tabs: ?tab=, else Overview; comment deep link, edits survive a switch.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { expectResizedPanel, mockDesktopPanelViewport } from "@/__test-utils__/resizable-panel";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  createTask: vi.fn(),
  updateFields: vi.fn(),
  ideaOptions: vi.fn(),
  ideaSource: vi.fn(),
  proposalSource: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({
  getOpenQuestionTargetsAction: vi.fn(async () => ({ success: true, data: [] })),
  getQuestionRoundsAction: vi.fn(async () => ({ success: true, data: { rounds: [], open: false, pendingRoundUuid: null, viewer: { type: "user", uuid: "u" } } })),
}));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
// Like the App Router: history.replaceState updates useSearchParams.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useSearchParams: () => {
    const [search, setSearch] = React.useState(() => window.location.search);
    React.useEffect(() => {
      const replace = window.history.replaceState;
      window.history.replaceState = function (...args: Parameters<History["replaceState"]>) {
        replace.apply(this, args);
        setSearch(window.location.search);
      };
      return () => { window.history.replaceState = replace; };
    }, []);
    return new URLSearchParams(search);
  },
}));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {}, useRealtimeEntityTypeEvent: () => {} }));
vi.mock("../[taskUuid]/actions", () => ({
  updateTaskStatusAction: vi.fn(),
  createTaskAction: mocks.createTask,
  updateTaskFieldsAction: mocks.updateFields,
  deleteTaskAction: vi.fn(),
  getTaskIdeaOptionsAction: mocks.ideaOptions,
}));
vi.mock("../[taskUuid]/criteria-actions", () => ({
  markCriteriaAction: vi.fn(), selfCheckCriteriaAction: vi.fn(), resetCriterionAction: vi.fn(),
}));
vi.mock("../[taskUuid]/activity-actions", () => ({ getTaskActivitiesAction: vi.fn().mockResolvedValue({ activities: [] }) }));
vi.mock("../[taskUuid]/source-actions", () => ({
  getTaskSourceAction: mocks.proposalSource,
  getTaskIdeaSourceAction: mocks.ideaSource,
}));
vi.mock("../[taskUuid]/dependency-actions", () => ({
  getTaskDependenciesAction: vi.fn().mockResolvedValue({ dependsOn: [], dependedBy: [] }),
  addTaskDependencyAction: vi.fn(),
  removeTaskDependencyAction: vi.fn(),
  getProjectTasksForDependencyAction: vi.fn().mockResolvedValue({ tasks: [] }),
}));
vi.mock("../session-actions", () => ({ getTaskSessionsAction: vi.fn().mockResolvedValue({ success: true, data: [] }) }));
vi.mock("../assign-task-modal", () => ({ AssignTaskModal: () => null }));
const commentCountReport = vi.hoisted(() => ({ value: 2 as number | null }));
vi.mock("@/components/unified-comments", () => ({
  UnifiedComments: ({ onCountChange }: { onCountChange?: (n: number) => void }) => {
    React.useEffect(() => {
      if (commentCountReport.value !== null) onCountChange?.(commentCountReport.value);
    }, [onCountChange]);
    return <div data-testid="comments" />;
  },
}));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => null }));
vi.mock("@/components/branches/branches-section", () => ({
  BranchesSection: ({ targetType, targetUuid }: { targetType: string; targetUuid: string }) => <div data-testid="branches" data-target={`${targetType}:${targetUuid}`} />,
}));
vi.mock("@/components/approval-requests-section", () => import("@/__test-utils__/approval-requests-section"));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/mention-renderer", () => ({ ContentWithMentions: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { TaskDetailPanel } from "../task-detail-panel";
import { usePanelUrl } from "@/hooks/use-panel-url";

const task = {
  uuid: "task-1",
  title: "Tabbed task",
  description: "Body text",
  status: "open",
  priority: "medium",
  storyPoints: null,
  proposalUuid: null as string | null,
  ideaUuid: null as string | null,
  acceptanceCriteriaItems: [],
  assignee: null,
};

interface HostProps { urlTab?: string | null; onTabChange?: (tab: string) => void }

const panel = (shown: typeof task, props: HostProps = {}) => (
  <NextIntlClientProvider locale="en" messages={en}>
    <TaskDetailPanel task={shown} projectUuid="project-1" currentUserUuid="user-1" onClose={vi.fn()} {...props} />
  </NextIntlClientProvider>
);
const renderPanel = (props?: HostProps) => render(panel(task, props));

/** Keeps the task and the tab in the address, as the board, the list and the dependency view do. */
function AddressHost({ title }: { title: string }) {
  const { selectedId, selectedTab, openPanel, switchTab } = usePanelUrl("/projects/project-1/tasks");
  return (
    <>
      <button onClick={() => openPanel("task-2")}>open task-2</button>
      {panel({ ...task, uuid: selectedId!, title }, { urlTab: selectedTab, onTabChange: switchTab })}
    </>
  );
}

const tab = (name: string) => screen.getByRole("tab", { name: new RegExp(`^${name}`) });
const expectOpen = (open: "overview" | "activity") => {
  for (const name of ["overview", "activity"] as const) {
    expect(tab(en.tasks.tabs[name]).getAttribute("aria-selected"), name).toBe(String(name === open));
  }
};

beforeEach(() => {
  vi.clearAllMocks();
  commentCountReport.value = 2;
  window.localStorage.clear();
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  mocks.ideaOptions.mockResolvedValue({ success: true, data: [], hasMore: false });
  mocks.ideaSource.mockResolvedValue(null);
  mocks.proposalSource.mockResolvedValue(null);
  mocks.updateFields.mockResolvedValue({ success: true });
});
afterEach(cleanup);

describe("TaskDetailPanel tabs", () => {
  it("shows Overview and Activity tabs from i18n, Overview by default", async () => {
    renderPanel();
    expect(tab(en.tasks.tabs.overview).getAttribute("aria-selected")).toBe("true");
    expect(tab(en.tasks.tabs.activity).getAttribute("aria-selected")).toBe("false");
    expect(screen.getByTestId("comments").closest("[role=tabpanel]")?.getAttribute("data-state")).toBe("inactive");
  });

  it("shows the task's approval requests on the Overview tab", () => {
    renderPanel();
    const approvals = screen.getByTestId("approval-requests");
    expect(approvals.getAttribute("data-target")).toBe("task:task-1");
    expect(approvals.closest("[role=tabpanel]")?.getAttribute("data-state")).toBe("active");
  });

  it("shows the task's branches and PRs on the Overview tab", () => {
    renderPanel();
    const branches = screen.getByTestId("branches");
    expect(branches.getAttribute("data-target")).toBe("task:task-1");
    expect(branches.closest("[role=tabpanel]")?.getAttribute("data-state")).toBe("active");
  });

  it("reaches comments in one click and shows the comment count", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(tab(en.tasks.tabs.activity));
    expect(screen.getByTestId("comments").closest("[role=tabpanel]")?.getAttribute("data-state")).toBe("active");
    expect(tab(en.tasks.tabs.activity).textContent).toContain("2");
  });

  it("?tab=activity opens Activity", () => {
    renderPanel({ urlTab: "activity" });
    expectOpen("activity");
  });

  it.each([undefined, null, "elaboration"])("opens Overview when ?tab= is %j, whatever an earlier version saved", (urlTab) => {
    window.localStorage.setItem("chorus.panel.tab.task", "activity");
    renderPanel({ urlTab });
    expectOpen("overview");
  });

  it("follows a later ?tab= change (comment deep link while open)", () => {
    const view = renderPanel({ urlTab: null });
    expect(tab(en.tasks.tabs.overview).getAttribute("aria-selected")).toBe("true");
    view.rerender(
      <NextIntlClientProvider locale="en" messages={en}>
        <TaskDetailPanel task={task} projectUuid="project-1" currentUserUuid="user-1" onClose={vi.fn()} urlTab="activity" />
      </NextIntlClientProvider>,
    );
    expect(tab(en.tasks.tabs.activity).getAttribute("aria-selected")).toBe("true");
  });

  it("a user switch is reported to the host and saved nowhere", async () => {
    const user = userEvent.setup();
    const onTabChange = vi.fn();
    renderPanel({ onTabChange });
    const saved = { ...window.localStorage };
    await user.click(tab(en.tasks.tabs.activity));
    expectOpen("activity");
    expect(onTabChange).toHaveBeenCalledWith("activity");
    expect({ ...window.localStorage }).toEqual(saved);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("without a tab in the address, an update keeps the open tab and another task opens on Overview", async () => {
    const user = userEvent.setup();
    const view = render(panel(task));
    await user.click(tab(en.tasks.tabs.activity));
    view.rerender(panel({ ...task, title: "Renamed", status: "in_progress" }));
    expect(screen.getAllByText("Renamed").length).toBeGreaterThan(0);
    expectOpen("activity");
    view.rerender(panel({ ...task, uuid: "task-2" }));
    expectOpen("overview");
  });

  it("with the tab in the address, an update and a reload keep it and another task opens on Overview", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/projects/project-1/tasks?panel=task-1");
    let view = render(<AddressHost title="Tabbed task" />);
    await user.click(tab(en.tasks.tabs.activity));
    expect(window.location.search).toBe("?panel=task-1&tab=activity");
    view.rerender(<AddressHost title="Renamed" />);
    expect(screen.getAllByText("Renamed").length).toBeGreaterThan(0);
    expectOpen("activity");

    view.unmount();
    view = render(<AddressHost title="Renamed" />);
    expectOpen("activity");

    await user.click(screen.getByText("open task-2"));
    expect(window.location.search).toBe("?panel=task-2");
    expectOpen("overview");
  });

  it("keeps unsaved edits across tab switches", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole("button", { name: en.common.edit }));
    const title = screen.getByLabelText(en.tasks.titleLabel) as HTMLInputElement;
    await user.clear(title);
    await user.type(title, "Edited title");
    await user.click(tab(en.tasks.tabs.activity));
    await user.click(tab(en.tasks.tabs.overview));
    expect((screen.getByLabelText(en.tasks.titleLabel) as HTMLInputElement).value).toBe("Edited title");
    await user.click(screen.getByRole("button", { name: en.tasks.saveChanges }));
    await waitFor(() => expect(mocks.updateFields).toHaveBeenCalledWith(expect.objectContaining({ title: "Edited title" })));
  });

  it("starting an edit from Activity returns to Overview", async () => {
    const user = userEvent.setup();
    const onTabChange = vi.fn();
    renderPanel({ urlTab: "activity", onTabChange });
    await user.click(screen.getByRole("button", { name: en.common.edit }));
    expect(tab(en.tasks.tabs.overview).getAttribute("aria-selected")).toBe("true");
    expect(onTabChange).toHaveBeenCalledWith("overview");
  });

  it("a failed save from Activity returns to Overview so the error is visible", async () => {
    const user = userEvent.setup();
    mocks.updateFields.mockResolvedValue({ success: false, error: "Save exploded" });
    renderPanel();
    await user.click(screen.getByRole("button", { name: en.common.edit }));
    await user.click(tab(en.tasks.tabs.activity));
    await user.click(screen.getByRole("button", { name: en.tasks.saveChanges }));
    await waitFor(() => expect(tab(en.tasks.tabs.overview).getAttribute("aria-selected")).toBe("true"));
    expect(screen.getByText("Save exploded").closest("[role=tabpanel]")?.getAttribute("data-state")).toBe("active");
  });

  it("does not show the previous task's comment count after switching tasks", () => {
    const view = renderPanel();
    expect(tab(en.tasks.tabs.activity).textContent).toContain("2");
    commentCountReport.value = null;
    view.rerender(
      <NextIntlClientProvider locale="en" messages={en}>
        <TaskDetailPanel task={{ ...task, uuid: "task-2" }} projectUuid="project-1" currentUserUuid="user-1" onClose={vi.fn()} />
      </NextIntlClientProvider>,
    );
    expect(tab(en.tasks.tabs.activity).textContent).not.toContain("2");
  });
});

describe("TaskDetailPanel — shared resize", () => {
  it("applies the stored width with a handle on desktop", async () => {
    const restore = mockDesktopPanelViewport(640);
    try {
      renderPanel();
      await waitFor(() => expectResizedPanel(640));
    } finally {
      restore();
    }
  });

  it("offsets a side-by-side panel by the shared width", async () => {
    // 1600px viewport: two docked panels cap at 640 each.
    const restore = mockDesktopPanelViewport(700);
    try {
      render(
        <NextIntlClientProvider locale="en" messages={en}>
          <TaskDetailPanel task={task} projectUuid="project-1" currentUserUuid="user-1" onClose={vi.fn()} mode="sidebyside" />
        </NextIntlClientProvider>,
      );
      await waitFor(() => expect(expectResizedPanel(640).style.right).toBe("640px"));
    } finally {
      restore();
    }
  });
});
