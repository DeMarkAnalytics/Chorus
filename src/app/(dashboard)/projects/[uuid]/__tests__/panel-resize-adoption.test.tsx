// @vitest-environment jsdom
// Shared resize adoption in panels without their own suites: stored width, handle, side-by-side offset.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectResizedPanel, mockDesktopPanelViewport } from "@/__test-utils__/resizable-panel";
import { PANEL_WIDTH_STORAGE_KEY } from "@/hooks/use-resizable-panel-width";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/unified-comments", () => ({ UnifiedComments: () => <div data-testid="comments" /> }));
vi.mock("@/components/ui/presence-indicator", () => ({ PresenceIndicator: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {} }));
vi.mock("@/app/(dashboard)/projects/comment-actions", () => ({ getCommentsAction: vi.fn().mockResolvedValue({ success: true, total: 0 }) }));
vi.mock("../proposals/[proposalUuid]/actions", () => ({
  updateTaskDraftAction: vi.fn(),
  addTaskDraftAction: vi.fn(),
  removeTaskDraftAction: vi.fn(),
}));

import { DocumentPanel } from "../dashboard/panels/document-panel";
import { TaskDraftDetailPanel } from "../proposals/[proposalUuid]/task-draft-detail-panel";
import { DiscussionDrawer } from "../proposals/[proposalUuid]/discussion-drawer";

let restore: () => void;
beforeEach(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  restore = mockDesktopPanelViewport(640);
});
afterEach(() => {
  cleanup();
  restore();
});

describe("shared resize adoption", () => {
  it("document panel applies the stored width and offsets side-by-side by it", () => {
    render(<DocumentPanel title="Doc" type="prd" content="Body" onClose={vi.fn()} />);
    expectResizedPanel(640);
    cleanup();
    // 1600px viewport: a docked panel caps at 640 even when 700 is saved.
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, "700");
    render(<DocumentPanel title="Doc" type="prd" content="Body" mode="sidebyside" onClose={vi.fn()} />);
    expect(expectResizedPanel(640).style.right).toBe("640px");
  });

  it("task draft panel applies the stored width with a handle", () => {
    const draft = { uuid: "d1", title: "Draft", description: "", priority: "medium", acceptanceCriteriaItems: [] };
    render(
      <TaskDraftDetailPanel taskDraft={draft} allTaskDrafts={[draft]} proposalUuid="p1" canEdit={false} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    expectResizedPanel(640);
  });

  it("proposal discussion drawer applies the stored width with a handle", async () => {
    render(<DiscussionDrawer proposalUuid="p1" commentCount={0} />);
    const trigger = screen.getByRole("button", { name: /proposals\.discussion/ });
    await userEvent.setup().click(trigger);
    expectResizedPanel(640);
    // The trigger still points at the open sheet.
    expect(screen.getByRole("dialog").id).toBe(trigger.getAttribute("aria-controls"));
  });

  it("panels stay full width with no handle below md", () => {
    restore();
    restore = () => {};
    render(<DocumentPanel title="Doc" type="prd" content="Body" onClose={vi.fn()} />);
    expect(screen.queryByRole("separator")).toBeNull();
  });
});
