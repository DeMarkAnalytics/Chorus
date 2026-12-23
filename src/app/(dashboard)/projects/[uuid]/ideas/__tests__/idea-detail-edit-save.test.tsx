// @vitest-environment jsdom
//
// UI tests for what the /ideas route IdeaDetailPanel edit form saves. It sends only the fields the user
// changed, together with the values the form loaded, and it keeps the typed text when the server
// refuses the save.

import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { refreshMock, getTasksForIdeaActionMock } = vi.hoisted(() => ({
  refreshMock: vi.fn(),
  getTasksForIdeaActionMock: vi.fn(),
}));

const {
  getElaborationActionMock,
  skipElaborationActionMock,
  verifyElaborationActionMock,
  getIdeaActivitiesActionMock,
  updateIdeaActionMock,
  deleteIdeaActionMock,
} = vi.hoisted(() => ({
  getElaborationActionMock: vi.fn(),
  skipElaborationActionMock: vi.fn(),
  verifyElaborationActionMock: vi.fn(),
  getIdeaActivitiesActionMock: vi.fn(),
  updateIdeaActionMock: vi.fn(),
  deleteIdeaActionMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock, push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => ({ refresh: refreshMock, push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/elaboration-actions", () => ({
  getElaborationAction: (...args: unknown[]) => getElaborationActionMock(...args),
  skipElaborationAction: (...args: unknown[]) => skipElaborationActionMock(...args),
  verifyElaborationAction: (...args: unknown[]) => verifyElaborationActionMock(...args),
}));

vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/activity-actions", () => ({
  getIdeaActivitiesAction: (...args: unknown[]) => getIdeaActivitiesActionMock(...args),
}));

vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/actions", () => ({
  updateIdeaAction: (...args: unknown[]) => updateIdeaActionMock(...args),
  deleteIdeaAction: (...args: unknown[]) => deleteIdeaActionMock(...args),
}));

vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityTypeEvent: () => {},
  useRealtimeEntityEvent: () => {},
}));

// Stub heavy children — not under test here.
vi.mock("@/components/elaboration-panel", () => ({ ElaborationPanel: () => <div data-testid="elaboration-panel" /> }));
vi.mock("@/components/unified-comments", () => ({ UnifiedComments: () => <div /> }));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => <div /> }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/mention-renderer", () => ({ ContentWithMentions: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/assign-idea-modal", () => ({
  AssignIdeaModal: () => <div data-testid="assign-idea-modal" />,
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/dashboard/panels/move-idea-dialog", () => ({ MoveIdeaDialog: () => <div /> }));
vi.mock("@/app/(dashboard)/projects/[uuid]/dashboard/panels/actions", () => ({
  getProposalsForIdeaAction: vi.fn().mockResolvedValue({ success: true, data: [] }),
  getTasksForProposalAction: vi.fn().mockResolvedValue({ success: true, data: [] }),
  getTasksForIdeaAction: (...args: unknown[]) => getTasksForIdeaActionMock(...args),
}));

vi.mock("next-intl", async () => {
  const en = (await import("../../../../../../../messages/en.json")).default as Record<string, unknown>;
  function resolveKey(ns: string, key: string): string {
    const path = ns ? `${ns}.${key}`.split(".") : key.split(".");
    let node: unknown = en;
    for (const p of path) {
      if (node && typeof node === "object" && p in (node as Record<string, unknown>)) {
        node = (node as Record<string, unknown>)[p];
      } else {
        return `${ns ? ns + "." : ""}${key}`;
      }
    }
    return typeof node === "string" ? node : `${ns ? ns + "." : ""}${key}`;
  }
  const tCache = new Map<string, (key: string, values?: Record<string, unknown>) => string>();
  return {
    useTranslations: (ns?: string) => {
      const k = ns ?? "";
      let fn = tCache.get(k);
      if (!fn) {
        fn = (key) => resolveKey(k, key);
        tCache.set(k, fn);
      }
      return fn;
    },
  };
});

import { IdeaDetailPanel } from "../idea-detail-panel";

const IDEA_UUID = "00000000-0000-4000-8000-000000000111";
const PROJECT_UUID = "00000000-0000-4000-8000-0000000000aa";
const USER_UUID = "00000000-0000-4000-8000-0000000000bb";

function idea(over: Record<string, unknown> = {}) {
  return {
    uuid: IDEA_UUID,
    title: "My Idea",
    content: "body",
    status: "elaborating",
    elaborationStatus: "validating",
    assignee: { type: "agent", uuid: "agent-1", name: "PM Bot", assignedAt: null, assignedBy: null },
    createdAt: "2026-06-20T00:00:00.000Z",
    ...over,
  };
}

function elaborationResponse(roundStatus: string) {
  return {
    success: true as const,
    data: {
      ideaUuid: IDEA_UUID,
      depth: "standard",
      status: "pending_answers",
      rounds: [
        {
          uuid: "round-1",
          roundNumber: 1,
          status: roundStatus,
          isAppended: false,
          createdBy: { type: "agent", uuid: "agent-1" },
          validatedAt: null,
          questions: [],
          createdAt: "2026-06-20T00:00:00.000Z",
        },
      ],
      summary: { totalQuestions: 1, answeredQuestions: 1, validatedRounds: 0, pendingRound: null },
    },
  };
}

const panel = (over: Record<string, unknown> = {}) => (
  <IdeaDetailPanel
    idea={idea(over) as never}
    projectUuid={PROJECT_UUID}
    currentUserUuid={USER_UUID}
    isUsedInProposal={false}
    onClose={vi.fn()}
  />
);
const LOADED = { title: "My Idea", content: "body" };

/** Opens the edit form of the idea. */
async function edit(over: Record<string, unknown> = {}) {
  const user = userEvent.setup();
  const view = render(panel(over));
  await user.click(view.container.querySelector("svg.lucide-pencil")!.closest("button")!);
  const text = screen.getByLabelText("Content") as HTMLTextAreaElement;
  const save = () => user.click(screen.getByRole("button", { name: "Save Changes" }));
  return { user, view, text, save };
}

beforeEach(() => {
  vi.clearAllMocks();
  getIdeaActivitiesActionMock.mockResolvedValue({ activities: [] });
  getTasksForIdeaActionMock.mockResolvedValue({ success: true, data: [] });
  getElaborationActionMock.mockResolvedValue(elaborationResponse("answered"));
  verifyElaborationActionMock.mockResolvedValue({ success: true, data: {} });
  // Verify Elaborate now runs through pin-then-wake, which fetches
  // GET /api/ideas/:uuid/wake-preview. Default to the `direct` outcome so verify
  // wakes with no picker/reassign (the branch logic is unit-tested separately),
  // and jsdom's fetch doesn't log an "Invalid URL" error for the relative path.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        success: true,
        data: { outcome: "direct", assigneeAgentUuid: null, onlineInstances: [] },
      }),
    })),
  );
});

describe("/ideas IdeaDetailPanel — saving the edit form", { timeout: 20_000 }, () => {
  beforeEach(() => {
    updateIdeaActionMock.mockResolvedValue({ success: true });
    // The scroll area measures itself once the user types.
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  });

  it("sends only the title when only the title changed, with what the form loaded", async () => {
    const { user, save } = await edit();
    const title = screen.getByLabelText("Title");
    await user.clear(title);
    await user.type(title, "My better idea");
    await save();

    await waitFor(() => expect(updateIdeaActionMock).toHaveBeenCalledWith({
      ideaUuid: IDEA_UUID, projectUuid: PROJECT_UUID, title: "My better idea", loaded: LOADED,
    }));
  });

  it("sends the text when the user changed it, and a cleared text as no text", async () => {
    const first = await edit();
    await first.user.type(first.text, " and more");
    await first.save();
    await waitFor(() => expect(updateIdeaActionMock).toHaveBeenCalledWith({
      ideaUuid: IDEA_UUID, projectUuid: PROJECT_UUID, content: "body and more", loaded: LOADED,
    }));

    first.view.unmount();
    const second = await edit({ content: null });
    await second.user.type(second.text, "  ");
    await second.save();
    // Whitespace around the text is not a change.
    await waitFor(() => expect(updateIdeaActionMock).toHaveBeenLastCalledWith({
      ideaUuid: IDEA_UUID, projectUuid: PROJECT_UUID, loaded: { title: "My Idea", content: null },
    }));

    second.view.unmount();
    const third = await edit();
    await third.user.clear(third.text);
    await third.save();
    await waitFor(() => expect(updateIdeaActionMock).toHaveBeenLastCalledWith({
      ideaUuid: IDEA_UUID, projectUuid: PROJECT_UUID, content: null, loaded: LOADED,
    }));
  });

  it("shows that the idea changed and keeps the typed text when the save is refused", async () => {
    updateIdeaActionMock.mockResolvedValue({ success: false, error: "Idea changed after it was loaded.", reason: "changedSinceLoaded" });
    const { user, text, save } = await edit();
    await user.type(text, " and my long answer");
    await save();

    expect(await screen.findByText(/This idea changed while you were editing it/)).toBeTruthy();
    expect(text.value).toBe("body and my long answer");
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("shows another failure as before", async () => {
    updateIdeaActionMock.mockResolvedValue({ success: false, error: "Failed to update idea" });
    const { save } = await edit();
    await save();

    expect(await screen.findByText("Failed to update idea")).toBeTruthy();
  });

  it("keeps the form and the typed text when the idea changes while the form is open", async () => {
    const { user, view, text, save } = await edit();
    await user.type(text, " mine");

    view.rerender(panel({ title: "Theirs", content: "Their text" }));

    expect(text.value).toBe("body mine");
    await save();
    // The save names what this form loaded, so the server can refuse it.
    await waitFor(() => expect(updateIdeaActionMock).toHaveBeenCalledWith({
      ideaUuid: IDEA_UUID, projectUuid: PROJECT_UUID, content: "body mine", loaded: LOADED,
    }));
  });

  it("closes the form when the panel shows another idea", async () => {
    const { view } = await edit();

    view.rerender(panel({ uuid: "00000000-0000-4000-8000-000000000222", title: "Other idea" }));

    await waitFor(() => expect(screen.queryByLabelText("Content")).toBeNull());
  });
});
