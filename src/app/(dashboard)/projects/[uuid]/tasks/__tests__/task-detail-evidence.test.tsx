// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  updateStatus: vi.fn(),
  verify: vi.fn(),
  loadScope: vi.fn(),
  refresh: vi.fn(),
  mark: vi.fn(),
  reset: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));

vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {}, useRealtimeEntityTypeEvent: () => {} }));
vi.mock("../[taskUuid]/actions", () => ({
  updateTaskStatusAction: mocks.updateStatus,
  verifyTaskAction: mocks.verify,
  createTaskAction: vi.fn(),
  updateTaskFieldsAction: vi.fn(),
  deleteTaskAction: vi.fn(),
  getTaskIdeaOptionsAction: vi.fn().mockResolvedValue({ success: true, data: [], hasMore: false }),
}));
vi.mock("@/app/(dashboard)/pending/actions", () => ({ getTaskAcceptanceScopeAction: mocks.loadScope }));
vi.mock("../[taskUuid]/criteria-actions", () => ({
  markCriteriaAction: mocks.mark, selfCheckCriteriaAction: vi.fn(), resetCriterionAction: mocks.reset,
}));
vi.mock("../[taskUuid]/activity-actions", () => ({ getTaskActivitiesAction: vi.fn().mockResolvedValue({ activities: [] }) }));
vi.mock("../[taskUuid]/source-actions", () => ({
  getTaskSourceAction: vi.fn().mockResolvedValue(null),
  getTaskIdeaSourceAction: vi.fn().mockResolvedValue(null),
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
vi.mock("next/link", () => import("@/__test-utils__/next-link"));
vi.mock("@/components/mention-renderer", () => ({ ContentWithMentions: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { TaskDetailPanel } from "../task-detail-panel";

const description = "Criterion text stays **plain**";
const markdown = [
  "#### Receipt check",
  "- **Order lines** match the `receipt`.",
  "![Receipt](https://shots.example/receipt.png)",
  "| Order |\n| --- |\n| 1042 |",
].join("\n\n");

function panel(devEvidence: string | null, evidence: string | null) {
  return (
    <NextIntlClientProvider locale="en" messages={en}>
      <TaskDetailPanel
        task={{
          uuid: "task-1", title: "Send receipt", description: null, status: "to_verify",
          priority: "medium", storyPoints: null, proposalUuid: null, ideaUuid: null, assignee: null,
          acceptanceCriteriaItems: [{
            uuid: "criterion-1", description, required: true, devStatus: "passed",
            devEvidence, status: "failed", evidence, sortOrder: 0,
          }],
        }}
        projectUuid="project-1"
        currentUserUuid="user-1"
        onClose={vi.fn()}
      />
    </NextIntlClientProvider>
  );
}

async function renderEvidence(devEvidence: string | null, evidence: string | null) {
  return act(async () => render(panel(devEvidence, evidence)));
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, data: { block: null } })));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("renders guarded Markdown in both evidence boxes and leaves the criterion text literal", async () => {
  await renderEvidence(markdown, markdown);
  expect(screen.getByText(description).children).toHaveLength(0);

  for (const label of ["Dev Evidence", "Verify Evidence"]) {
    const box = screen.getByText(label).parentElement!;
    const evidence = within(box);
    expect(evidence.getByRole("heading", { level: 4 }).textContent).toBe("Receipt check");
    expect(evidence.getByRole("listitem").querySelector("[data-streamdown=strong]")?.textContent).toBe("Order lines");
    expect(evidence.getByRole("listitem").querySelector("code")?.textContent).toBe("receipt");
    expect(evidence.getByRole("table").textContent).toContain("1042");
    expect(evidence.getByTestId("outside-host").textContent).toContain("shots.example");
    expect(evidence.getByRole("button", { name: /image not loaded/i }).dataset.streamdown).toBe("link");
    expect(box.querySelector("[src], [srcset]")).toBeNull();
  }
});

it("refreshes formatted evidence after a same-length edit", async () => {
  const view = await renderEvidence("**All tests pass.**", "**All cases pass.**");
  await act(async () => view.rerender(panel("**One test fails.**", "**One case fails.**")));

  expect(screen.queryByText("All tests pass.")).toBeNull();
  expect(screen.queryByText("All cases pass.")).toBeNull();
  expect(screen.getByText("One test fails.").dataset.streamdown).toBe("strong");
  expect(screen.getByText("One case fails.").dataset.streamdown).toBe("strong");
});

it("expands and collapses each long evidence independently", async () => {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(200);
  await renderEvidence(markdown, markdown);
  const dev = within(screen.getByText("Dev Evidence").parentElement!);
  const verify = within(screen.getByText("Verify Evidence").parentElement!);

  fireEvent.click(dev.getByRole("button", { name: "Show more" }));
  expect(verify.getByRole("button", { name: "Show more" })).toBeTruthy();
  fireEvent.click(verify.getByRole("button", { name: "Show more" }));
  fireEvent.click(dev.getByRole("button", { name: "Show less" }));
  expect(dev.getByRole("button", { name: "Show more" })).toBeTruthy();
  expect(verify.getByRole("button", { name: "Show less" })).toBeTruthy();
});

it.each([null, ""])("omits empty evidence (%s) and keeps short evidence expanded without a toggle", async (empty) => {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(16);
  await renderEvidence(empty, "The receipt arrived.");
  expect(screen.queryByText("Dev Evidence")).toBeNull();
  expect(screen.getByText("The receipt arrived.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
});
