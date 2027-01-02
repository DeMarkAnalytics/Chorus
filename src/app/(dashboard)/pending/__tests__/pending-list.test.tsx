// @vitest-environment jsdom
// Rendering tests for the Pending list: item types, empty states, filters,
// permission-hidden actions and the confirm dialog with scope (D7, D10).

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../messages/en.json";
import zh from "../../../../../messages/zh.json";
import ja from "../../../../../messages/ja.json";
import ko from "../../../../../messages/ko.json";
import type { PendingItem } from "@/services/pending-actions.service";

const actions = vi.hoisted(() => ({
  approveProposalFromPending: vi.fn(),
  rejectProposalFromPending: vi.fn(),
  verifyTaskFromPending: vi.fn(),
  reopenTaskFromPending: vi.fn(),
  getProposalScopeAction: vi.fn(),
  getTaskAcceptanceScopeAction: vi.fn(),
}));
vi.mock("../actions", () => actions);
const loadReviewNotice = vi.hoisted(() => vi.fn());
vi.mock("@/app/(dashboard)/projects/review-notice", () => ({ loadReviewNotice }));

const requestActions = vi.hoisted(() => ({ answerApprovalRequestAction: vi.fn(), getApprovalRequestsAction: vi.fn() }));
vi.mock("../approval-request-actions", () => requestActions);
const pendingCount = vi.hoisted(() => ({ refresh: vi.fn(), generation: 0 }));
vi.mock("@/contexts/pending-count-context", async () => {
  const { refreshAfterOpen } = await import("./open-read");
  const refresh = refreshAfterOpen(() => pendingCount.refresh());
  return { usePendingCount: () => ({ count: 0, generation: pendingCount.generation, refresh }) };
});
// The Markdown renderer has its own tests.
vi.mock("@/components/collapsible-markdown", () => ({
  CollapsibleMarkdown: ({ content }: { content: string }) => <div data-testid="request-background">{content}</div>,
}));

const mockAuthFetch = vi.hoisted(() => vi.fn());
// The read on open is answered by `opens` (see open-read.ts). `mockAuthFetch` gets the reloads after it.
vi.mock("@/lib/auth-client", async () => {
  const { authFetchAfterOpen } = await import("./open-read");
  return { authFetch: authFetchAfterOpen(mockAuthFetch) };
});

const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { PendingList, filterPendingItems } from "../pending-list";
import { forgetOpenRead, opens } from "./open-read";

const NOW = new Date("2026-11-28T12:00:00.000Z").getTime();
const base = { reasonParams: undefined, evidence: [], impact: {}, version: "2026-11-27T12:00:00.000Z" };

function item(partial: Partial<PendingItem> & Pick<PendingItem, "type" | "key">): PendingItem {
  return {
    category: partial.type.startsWith("exec") || partial.type === "agent_offline" ? "execution" : "human_wait",
    projectUuid: "pa",
    projectName: "Alpha",
    entity: { type: "proposal", uuid: "e-" + partial.key, title: "Title " + partial.key, href: "/projects/pa/x" },
    reason: "pending.reason.proposalPending",
    waitingSince: new Date(NOW - 3 * 3600_000).toISOString(),
    actions: ["open"],
    ...base,
    ...partial,
  } as PendingItem;
}

const proposalItem = item({
  key: "proposal_pending:p1",
  type: "proposal_pending",
  entity: { type: "proposal", uuid: "p1", title: "Ship pending view", href: "/projects/pa/proposals/p1" },
  actor: { type: "agent", uuid: "a1", name: "Clay" },
  evidence: [{ label: "pending.evidence.drafts", href: "/projects/pa/proposals/p1" }],
  impact: { tasks: 3, documents: 2 },
  actions: ["approve_proposal", "reject_proposal", "open"],
});
const taskItem = item({
  key: "task_to_verify:t1",
  type: "task_to_verify",
  projectUuid: "pb",
  projectName: "Beta",
  entity: { type: "task", uuid: "t1", title: "Build badge", href: "/projects/pb/tasks/t1" },
  reason: "pending.reason.taskToVerify",
  reasonParams: { acTotal: 4, acPassed: 2, acDevPassed: 4, acRequiredUnmet: 2 },
  impact: { unblockedTasks: 1 },
  actions: ["verify_task", "reopen_task", "open"],
});
const elaborationItem = item({
  key: "elaboration_pending:i1",
  type: "elaboration_pending",
  entity: { type: "idea", uuid: "i1", title: "Pending idea", href: "/projects/pa/dashboard/i1" },
  reason: "pending.reason.elaborationPending",
  reasonParams: { roundNumber: 2 },
  impact: { ideaCanProceed: true },
  actions: ["answer_elaboration", "open"],
});
const failedTurnItem = item({
  key: "exec_failed_turn:x1",
  type: "exec_failed_turn",
  entity: { type: "idea", uuid: "i2", title: "Session", href: "/projects/pa/dashboard/i2" },
  reason: "pending.reason.execFailedTurn",
  reasonParams: { agentName: "Clay" },
  impact: { stalledItems: 1 },
  actions: ["open_session", "open"],
});
const offlineItem = item({
  key: "agent_offline:a1",
  type: "agent_offline",
  entity: { type: "agent", uuid: "a1", title: "Clay", href: "/settings" },
  reason: "pending.reason.agentOffline",
  reasonParams: { agentName: "Clay", stalledItems: 3 },
  impact: { stalledItems: 3 },
  actions: ["open"],
});
const all = [proposalItem, taskItem, elaborationItem, failedTurnItem, offlineItem];

function renderList(items: PendingItem[], opts: { locale?: string; messages?: object; project?: string | null } = {}) {
  const onError = vi.fn();
  const utils = render(
    <NextIntlClientProvider locale={opts.locale ?? "en"} messages={opts.messages ?? en} onError={onError}>
      <PendingList initialItems={opens(items)} initialProjectUuid={opts.project ?? null} />
    </NextIntlClientProvider>,
  );
  return { ...utils, onError };
}

beforeEach(() => {
  forgetOpenRead();
  loadReviewNotice.mockReset().mockResolvedValue(null);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const fn of [...Object.values(actions), ...Object.values(requestActions), pendingCount.refresh]) fn.mockReset();
  for (const fn of [toast.success, toast.warning, toast.error]) fn.mockClear();
  pendingCount.generation = 0;
  mockAuthFetch.mockReset();
  mockAuthFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { items: [] } }) });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe.each(Object.entries({ en, zh }))("%s pending list", (locale, messages) => {
  it("renders every item type without missing translations", () => {
    const { onError } = renderList(all, { locale, messages });
    expect(screen.getAllByTestId("pending-item")).toHaveLength(5);
    expect(onError).not.toHaveBeenCalled();
  });

  it("renders the empty state without missing translations", () => {
    const { onError } = renderList([], { locale, messages });
    expect(screen.getByTestId("pending-empty")).toBeTruthy();
    expect(screen.getByText(messages.pending.empty.title)).toBeTruthy();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("PendingList (en)", () => {
  it("shows reason, actor, waiting duration, impact chips and evidence links", () => {
    renderList([proposalItem, taskItem]);
    const [proposalRow, taskRow] = screen.getAllByTestId("pending-item");
    const p = within(proposalRow);
    expect(p.getByText("Proposal approval")).toBeTruthy();
    expect(p.getByText("Ship pending view").closest("a")?.getAttribute("href")).toBe("/projects/pa/proposals/p1");
    expect(p.getByText("Proposal submitted and waiting for your approval")).toBeTruthy();
    expect(p.getByText("From Clay")).toBeTruthy();
    expect(p.getByText("Waiting 3h")).toBeTruthy();
    expect(p.getByText("3 tasks")).toBeTruthy();
    expect(p.getByText("2 documents")).toBeTruthy();
    expect(p.getByText("Drafts").closest("a")?.getAttribute("href")).toBe("/projects/pa/proposals/p1");
    const tk = within(taskRow);
    expect(tk.getByText("Submitted for verification · 2/4 criteria passed")).toBeTruthy();
    expect(tk.getByText("Unblocks 1 task")).toBeTruthy();
  });

  it("shows the agent's error text as plain text, and nothing when there is none", () => {
    const errorText = "{limit} reached <b>now</b> **see** https://example.com";
    const { onError } = renderList([{ ...failedTurnItem, reasonParams: { agentName: "Clay", errorText } }, { ...failedTurnItem, key: "exec_failed_turn:x2" }]);
    const [withText, without] = screen.getAllByTestId("pending-item").map((row) => within(row));
    expect(withText.getByText("Waking Clay failed")).toBeTruthy();
    const text = withText.getByTestId("pending-error-text");
    expect(text.textContent).toBe(errorText);
    expect(text.children).toHaveLength(0);
    expect(without.queryByTestId("pending-error-text")).toBeNull();
    expect(onError).not.toHaveBeenCalled();
  });

  it("links elaboration items to the idea's Elaboration tab", () => {
    renderList([elaborationItem]);
    const row = within(screen.getByTestId("pending-item"));
    expect(row.getByText("Answer questions").closest("a")?.getAttribute("href")).toBe("/projects/pa/dashboard/i1?tab=elaboration");
    expect(row.getByText("Pending idea").closest("a")?.getAttribute("href")).toBe("/projects/pa/dashboard/i1?tab=elaboration");
    expect(row.getByText("Idea can proceed")).toBeTruthy();
  });

  it("renders only the actions the service allowed (viewer without editor role)", () => {
    const viewerCopy = { ...proposalItem, actions: ["open"] as PendingItem["actions"] };
    renderList([viewerCopy]);
    expect(screen.queryByTestId("pending-action-approve_proposal")).toBeNull();
    expect(screen.queryByTestId("pending-action-reject_proposal")).toBeNull();
    expect(screen.getByText("Open")).toBeTruthy();
  });

  it("renders mutating actions for editors", () => {
    renderList([proposalItem, taskItem]);
    expect(screen.getByTestId("pending-action-approve_proposal")).toBeTruthy();
    expect(screen.getByTestId("pending-action-reject_proposal")).toBeTruthy();
    expect(screen.getByTestId("pending-action-verify_task")).toBeTruthy();
    expect(screen.getByTestId("pending-action-reopen_task")).toBeTruthy();
  });

  it("hides open-session without an agent presence provider", () => {
    renderList([failedTurnItem]);
    expect(screen.queryByText("Open session")).toBeNull();
    expect(screen.getByText("Waking Clay failed")).toBeTruthy();
  });

  it("filters by the initial project and shows a filtered empty state", () => {
    renderList(all, { project: "pb" });
    expect(screen.getAllByTestId("pending-item")).toHaveLength(1);
    cleanup();
    renderList(all, { project: "zz" });
    expect(screen.getByText("No pending items match the current filter.")).toBeTruthy();
  });

  it("adopts a new initial project on same-route navigation (digest click while on /pending)", () => {
    const { rerender } = renderList(all, { project: null });
    expect(screen.getAllByTestId("pending-item")).toHaveLength(5);
    rerender(
      <NextIntlClientProvider locale="en" messages={en}>
        <PendingList initialItems={all} initialProjectUuid="pb" />
      </NextIntlClientProvider>,
    );
    expect(screen.getAllByTestId("pending-item")).toHaveLength(1);
  });

  it.each([
    { kind: "approve_proposal", row: proposalItem, reasonRequired: false },
    { kind: "reject_proposal", row: proposalItem, reasonRequired: true },
    { kind: "reopen_task", row: taskItem, reasonRequired: false },
  ])("sets initial focus for $kind", async ({ kind, row, reasonRequired }) => {
    actions.getProposalScopeAction.mockResolvedValue({ success: false });
    actions.getTaskAcceptanceScopeAction.mockResolvedValue({ success: false });
    renderList([row]);

    const user = userEvent.setup();
    await user.click(screen.getByTestId(`pending-action-${kind}`));

    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByTestId("pending-dialog-confirm") as HTMLButtonElement;
    expect(document.activeElement).toBe(reasonRequired ? dialog : confirm);
    expect(confirm.disabled).toBe(reasonRequired);
    if (reasonRequired) {
      const note = within(dialog).getByRole("textbox");
      await user.tab();
      expect(document.activeElement).toBe(note);
      await user.keyboard("A reason");
      expect(confirm.disabled).toBe(false);
    }
  });

  it("opens the approve dialog with the approval scope and submits the seen version", async () => {
    actions.getProposalScopeAction.mockResolvedValue({
      success: true,
      data: {
        documents: [{ title: "PRD doc", type: "prd" }],
        tasks: [{ title: "Task A", priority: "high", acCount: 2 }],
        updatedAt: new Date(NOW - 5 * 60_000).toISOString(),
      },
    });
    actions.approveProposalFromPending.mockResolvedValue({ success: true });
    renderList([proposalItem]);
    fireEvent.click(screen.getByTestId("pending-action-approve_proposal"));
    const dialog = await screen.findByTestId("pending-action-dialog");
    await within(dialog).findByTestId("approval-scope");
    expect(within(dialog).getByText("PRD doc")).toBeTruthy();
    expect(within(dialog).getByText("1 task draft")).toBeTruthy();
    expect(within(dialog).getByText("2 criteria")).toBeTruthy();
    expect(within(dialog).getByText("Last updated 5 min ago")).toBeTruthy();
    fireEvent.click(within(dialog).getByTestId("pending-dialog-confirm"));
    await waitFor(() => expect(actions.approveProposalFromPending).toHaveBeenCalledWith("p1", proposalItem.version, undefined));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Proposal approved"));
    expect(mockAuthFetch).toHaveBeenCalledWith("/api/pending");
  });

  it("contains a 300-character task title inside the approve dialog and keeps it reachable on hover", async () => {
    const longTitle = "T".repeat(300);
    actions.getProposalScopeAction.mockResolvedValue({
      success: true,
      data: {
        documents: [{ title: longTitle, type: "prd" }],
        tasks: [{ title: longTitle, priority: "high", acCount: 1 }],
        updatedAt: new Date(NOW).toISOString(),
      },
    });
    renderList([{ ...proposalItem, entity: { ...proposalItem.entity, title: longTitle } }]);
    fireEvent.click(screen.getByTestId("pending-action-approve_proposal"));
    const dialog = await screen.findByTestId("pending-action-dialog");
    const scope = await within(dialog).findByTestId("approval-scope");

    const cls = dialog.className.split(/\s+/);
    expect(cls).toContain("grid-cols-[minmax(0,1fr)]");
    expect(cls).toContain("wrap-anywhere");
    expect(cls).toContain("sm:max-w-lg");
    expect(cls).toContain("max-w-[calc(100%-2rem)]");

    const spans = [...scope.querySelectorAll("span.truncate")] as HTMLElement[];
    expect(spans).toHaveLength(2);
    for (const span of spans) {
      expect(span.getAttribute("title")).toBe(longTitle);
      expect(span.className).toContain("min-w-0");
    }
  });

  const EMPTY_SCOPE = { success: true, data: { documents: [], tasks: [], updatedAt: new Date(NOW).toISOString() } };

  it.each(["selfReview", "noPass"] as const)("warns in the approve dialog (%s) and still approves", async (kind) => {
    loadReviewNotice.mockResolvedValue(kind);
    actions.getProposalScopeAction.mockResolvedValue(EMPTY_SCOPE);
    actions.approveProposalFromPending.mockResolvedValue({ success: true });
    renderList([proposalItem]);
    fireEvent.click(screen.getByTestId("pending-action-approve_proposal"));
    const dialog = await screen.findByTestId("pending-action-dialog");
    expect((await within(dialog).findByTestId("review-notice")).textContent).toContain(en.reviewWarnings.dialog[kind].proposal);
    expect(loadReviewNotice).toHaveBeenCalledWith("proposal", "p1");
    fireEvent.click(within(dialog).getByTestId("pending-dialog-confirm"));
    await waitFor(() => expect(actions.approveProposalFromPending).toHaveBeenCalled());
  });

  it("shows the approval scope together with the review status, also when that can't be loaded", async () => {
    const notice = Promise.withResolvers<string>();
    loadReviewNotice.mockReturnValue(notice.promise);
    actions.getProposalScopeAction.mockResolvedValue(EMPTY_SCOPE);
    renderList([proposalItem]);
    fireEvent.click(screen.getByTestId("pending-action-approve_proposal"));
    const dialog = await screen.findByTestId("pending-action-dialog");
    await act(async () => {});
    expect(within(dialog).queryByTestId("approval-scope")).toBeNull();
    await act(async () => notice.resolve("loadFailed"));
    expect(within(dialog).getByTestId("approval-scope")).toBeTruthy();
    expect(within(dialog).getByText(en.reviewWarnings.dialog.loadFailed)).toBeTruthy();
    expect((within(dialog).getByTestId("pending-dialog-confirm") as HTMLButtonElement).disabled).toBe(false);
  });

  it("does not look up the review for a rejection", async () => {
    loadReviewNotice.mockResolvedValue("noPass");
    actions.getProposalScopeAction.mockResolvedValue(EMPTY_SCOPE);
    renderList([proposalItem]);
    fireEvent.click(screen.getByTestId("pending-action-reject_proposal"));
    expect(await screen.findByTestId("approval-scope")).toBeTruthy();
    expect(screen.queryByTestId("review-notice")).toBeNull();
    expect(loadReviewNotice).not.toHaveBeenCalled();
  });

  it("requires a reason before rejecting", async () => {
    actions.getProposalScopeAction.mockResolvedValue({ success: true, data: { documents: [], tasks: [], updatedAt: new Date(NOW).toISOString() } });
    renderList([proposalItem]);
    fireEvent.click(screen.getByTestId("pending-action-reject_proposal"));
    const dialog = await screen.findByTestId("pending-action-dialog");
    const confirm = within(dialog).getByTestId("pending-dialog-confirm") as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Scope too big" } });
    expect(confirm.disabled).toBe(false);
  });

  it("shows the acceptance scope for verify and reports stale refusals", async () => {
    actions.getTaskAcceptanceScopeAction.mockResolvedValue({ success: true, data: { total: 4, passed: 2, requiredUnmet: 2 } });
    actions.verifyTaskFromPending.mockResolvedValue({ success: false, code: "stale" });
    renderList([taskItem]);
    fireEvent.click(screen.getByTestId("pending-action-verify_task"));
    const dialog = await screen.findByTestId("verify-task-dialog");
    await within(dialog).findByTestId("acceptance-scope");
    expect(within(dialog).getByText("2/4 acceptance criteria passed")).toBeTruthy();
    expect(within(dialog).getByText(/2 required criteria not yet passed/)).toBeTruthy();
    fireEvent.click(within(dialog).getByTestId("verify-task-confirm"));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(en.pending.stale));
    expect(actions.verifyTaskFromPending).toHaveBeenCalledWith("t1", taskItem.version);
  });

  it("keeps the dialog open with the server error (e.g. AC gate)", async () => {
    actions.getTaskAcceptanceScopeAction.mockResolvedValue({ success: true, data: { total: 1, passed: 0, requiredUnmet: 1 } });
    actions.verifyTaskFromPending.mockResolvedValue({ success: false, error: "Not all required acceptance criteria are passed" });
    renderList([taskItem]);
    fireEvent.click(screen.getByTestId("pending-action-verify_task"));
    const dialog = await screen.findByTestId("verify-task-dialog");
    fireEvent.click(within(dialog).getByTestId("verify-task-confirm"));
    expect(await within(dialog).findByRole("alert")).toHaveProperty("textContent", "Not all required acceptance criteria are passed");
  });

  it("passes the reopen note through", async () => {
    actions.getTaskAcceptanceScopeAction.mockResolvedValue({ success: true, data: { total: 0, passed: 0, requiredUnmet: 0 } });
    actions.reopenTaskFromPending.mockResolvedValue({ success: true });
    renderList([taskItem]);
    fireEvent.click(screen.getByTestId("pending-action-reopen_task"));
    const dialog = await screen.findByTestId("pending-action-dialog");
    expect(await within(dialog).findByText("No acceptance criteria")).toBeTruthy();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Fix lint" } });
    fireEvent.click(within(dialog).getByTestId("pending-dialog-confirm"));
    await waitFor(() => expect(actions.reopenTaskFromPending).toHaveBeenCalledWith("t1", taskItem.version, "Fix lint"));
  });

  it("lists the blockers of a refused reopen and keeps the note", async () => {
    actions.getTaskAcceptanceScopeAction.mockResolvedValue({ success: true, data: { total: 0, passed: 0, requiredUnmet: 0 } });
    actions.reopenTaskFromPending.mockResolvedValue({
      success: false, error: "Dependencies not resolved",
      blockers: [{ hidden: true }, { uuid: "b1", title: "Visible blocker", status: "open", assignee: null, sessionCheckin: null }],
    });
    renderList([taskItem]);
    fireEvent.click(screen.getByTestId("pending-action-reopen_task"));
    const dialog = await screen.findByTestId("pending-action-dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Fix lint" } });
    fireEvent.click(within(dialog).getByTestId("pending-dialog-confirm"));
    expect(await within(dialog).findByRole("alert")).toHaveProperty("textContent", en.tasks.dependencyBlocked);
    expect(within(dialog).getByText("Visible blocker")).toBeTruthy();
    expect(within(dialog).getByText(en.tasks.hiddenLinkedTask)).toBeTruthy();
    expect(within(dialog).getByRole("textbox")).toHaveProperty("value", "Fix lint");
  });
});

describe("filterPendingItems", () => {
  it("filters by project and type group", () => {
    expect(filterPendingItems(all, null, "all")).toHaveLength(5);
    expect(filterPendingItems(all, null, "approvals").map((i) => i.type)).toEqual(["proposal_pending", "task_to_verify"]);
    expect(filterPendingItems(all, null, "elaboration")).toHaveLength(1);
    expect(filterPendingItems(all, null, "execution")).toHaveLength(2);
    expect(filterPendingItems(all, "pb", "all")).toEqual([taskItem]);
    expect(filterPendingItems(all, "pb", "execution")).toEqual([]);
  });
});

// ===== Approval requests =====

const requestItem = item({
  key: "approval_requested:r1",
  type: "approval_requested",
  entity: { type: "task", uuid: "t9", title: "Ship the screens", href: "/projects/pa/tasks/t9" },
  reason: "pending.reason.approvalRequested",
  reasonParams: { question: "Merge the screens PR now?" },
  actor: { type: "agent", uuid: "a2", name: "Marvin" },
  actions: ["answer_request", "open"],
  request: {
    uuid: "r1",
    question: "Merge the screens PR now?",
    details: "CI is green and **two** reviews are in.",
    options: [
      { id: "merge", label: "Merge now", description: "Squash and merge" },
      { id: "hold", label: "Hold until Monday" },
    ],
    recommendedOptionId: "merge",
    links: [{ label: "Pull request", url: "https://example.com/pr/190" }],
  },
});
const closedByAda = {
  success: false, code: "ALREADY_CLOSED", error: "closed",
  closed: {
    answeredByCaller: false,
    request: {
      uuid: "r1", status: "answered", options: requestItem.request!.options, selectedOptionId: "hold", note: null,
      answeredByName: "Ada Admin", answeredAt: "2026-11-28T11:00:00.000Z", withdrawnAt: null, createdByName: "Marvin",
    },
  },
};
const savedAnswer = { uuid: "r1", status: "answered", selectedOptionId: "merge" };
const listReply = (items: PendingItem[]) => ({ ok: true, json: async () => ({ success: true, data: { items } }) });

describe.each(Object.entries({ en, zh, ja, ko }))("%s approval request row", (locale, messages) => {
  it("renders the row and its confirmation without missing translations", () => {
    const { onError } = renderList([requestItem, { ...requestItem, key: "approval_requested:r2", entity: { ...requestItem.entity, type: "document" } }], { locale, messages });
    expect(screen.getAllByTestId("pending-item")).toHaveLength(2);
    fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
    expect(within(screen.getByTestId("approval-answer-dialog")).getByText(messages.approvalRequests.dialog.title)).toBeTruthy();
    expect(screen.getAllByText(messages.approvalRequests.recommended).length).toBeGreaterThan(0);
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("PendingList approval requests", () => {
  it("shows the question, background, links, item, asker and age, with one button per answer", () => {
    renderList([requestItem]);
    const row = screen.getByTestId("pending-item");
    expect(row.getAttribute("data-type")).toBe("approval_requested");
    const r = within(row);
    expect(r.getByText("Approval request")).toBeTruthy();
    expect(r.getByText("Alpha")).toBeTruthy();
    expect(r.getByText("Waiting 3h")).toBeTruthy();
    expect(r.getByText("Merge the screens PR now?")).toBeTruthy();
    // The question is shown once, not again as a "Decision needed" line.
    expect(r.queryByText(/Decision needed/)).toBeNull();
    expect(r.getByTestId("request-background").textContent).toBe("CI is green and **two** reviews are in.");
    expect(r.getByText("Pull request").closest("a")?.getAttribute("href")).toBe("https://example.com/pr/190");
    expect(r.getByText("From Marvin")).toBeTruthy();
    expect(r.getByText("Task:")).toBeTruthy();
    // The links name the tab the request is on.
    expect(r.getByText("Ship the screens").closest("a")?.getAttribute("href")).toBe("/projects/pa/tasks/t9?tab=overview");

    const buttons = r.getAllByTestId("approval-answer-button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Merge nowRecommended", "Hold until Monday"]);
    expect(buttons[0].getAttribute("data-recommended")).toBe("true");
    expect(r.getByText("Squash and merge")).toBeTruthy();
    expect(r.getByText("Open").closest("a")?.getAttribute("href")).toBe("/projects/pa/tasks/t9?tab=overview");
  });

  it("links a request on an idea to the item as it is, with no tab", () => {
    renderList([{ ...requestItem, entity: { type: "idea", uuid: "i9", title: "Daily summary", href: "/projects/pa/dashboard/i9" } }]);
    const r = within(screen.getByTestId("pending-item"));
    expect(r.getByText("Idea:")).toBeTruthy();
    expect(r.getByText("Daily summary").closest("a")?.getAttribute("href")).toBe("/projects/pa/dashboard/i9");
    expect(r.getByText("Open").closest("a")?.getAttribute("href")).toBe("/projects/pa/dashboard/i9");
  });

  it.each([
    ["idea", "Idea:"], ["proposal", "Proposal:"], ["document", "Document:"],
  ] as const)("names the %s a request is on", (type, label) => {
    renderList([{ ...requestItem, entity: { ...requestItem.entity, type, title: "" }, actor: undefined }]);
    const row = within(screen.getByTestId("pending-item"));
    expect(row.getByText(label)).toBeTruthy();
    expect(row.getByText("Untitled")).toBeTruthy();
    expect(row.getByText("From Unknown")).toBeTruthy();
  });

  it("is under Approvals and counts in that tab", () => {
    renderList([requestItem, elaborationItem, failedTurnItem]);
    expect(screen.getByTestId("pending-tab-approvals").textContent).toBe("Approvals1");
    expect(screen.getByTestId("pending-tab-all").textContent).toBe("All3");
    expect(filterPendingItems([requestItem, elaborationItem, failedTurnItem], null, "approvals")).toEqual([requestItem]);
    expect(filterPendingItems([requestItem], null, "elaboration")).toEqual([]);
    expect(filterPendingItems([requestItem], null, "execution")).toEqual([]);
  });

  it("lists the answers as text when the service did not allow answering", () => {
    renderList([{ ...requestItem, actions: ["open"] }]);
    expect(screen.queryByTestId("approval-answer-button")).toBeNull();
    expect(screen.getAllByTestId("approval-answer-text")).toHaveLength(2);
    expect(screen.getByText("Open")).toBeTruthy();
  });

  it("confirms an answer with a note, then drops the row and refreshes the list and the sidebar count without a page reload", async () => {
    requestActions.answerApprovalRequestAction.mockResolvedValue({ success: true, data: savedAnswer });
    // The reload is slow: the row must already be gone before it returns.
    let finishReload: (value: unknown) => void = () => {};
    mockAuthFetch.mockReturnValue(new Promise((resolve) => { finishReload = resolve; }));
    renderList([requestItem, proposalItem]);
    expect(screen.getByTestId("pending-tab-approvals").textContent).toBe("Approvals2");

    fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
    const dialog = screen.getByTestId("approval-answer-dialog");
    expect(within(dialog).getByText("Merge now")).toBeTruthy();
    expect(requestActions.answerApprovalRequestAction).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText("Note (optional)"), { target: { value: "Go" } });
    fireEvent.click(within(dialog).getByTestId("approval-dialog-confirm"));

    await waitFor(() => expect(screen.getAllByTestId("pending-item")).toHaveLength(1));
    expect(requestActions.answerApprovalRequestAction).toHaveBeenCalledWith("r1", "merge", "Go");
    expect(screen.getByTestId("pending-item").getAttribute("data-type")).toBe("proposal_pending");
    expect(screen.getByTestId("pending-tab-approvals").textContent).toBe("Approvals1");
    expect(screen.queryByTestId("approval-answer-dialog")).toBeNull();
    expect(toast.success).toHaveBeenCalledWith("Answer sent to Marvin");
    expect(pendingCount.refresh).toHaveBeenCalledTimes(1);
    expect(mockAuthFetch).toHaveBeenCalledWith("/api/pending");

    await waitFor(() => finishReload(listReply([proposalItem])));
    await waitFor(() => expect(screen.getAllByTestId("pending-item")).toHaveLength(1));
  });

  it("shows who answered first, with no error, then reloads the list and the count", async () => {
    requestActions.answerApprovalRequestAction.mockResolvedValue(closedByAda);
    mockAuthFetch.mockResolvedValue(listReply([]));
    renderList([requestItem]);
    fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
    fireEvent.click(screen.getByTestId("approval-dialog-confirm"));

    const closed = await screen.findByTestId("approval-already-closed");
    expect(requestActions.getApprovalRequestsAction).not.toHaveBeenCalled();
    expect(closed.textContent).toContain("Hold until Monday");
    expect(closed.textContent).toContain("Ada Admin");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
    // No live update came, so the row is still there behind the confirmation.
    expect(screen.getByTestId("pending-item")).toBeTruthy();
    expect(mockAuthFetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("approval-dialog-close"));
    await waitFor(() => expect(screen.getByTestId("pending-empty")).toBeTruthy());
    expect(pendingCount.refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps the row when the answer could not be saved", async () => {
    requestActions.answerApprovalRequestAction.mockResolvedValue({ success: false, code: "CONFLICT", error: "moved" });
    renderList([requestItem]);
    fireEvent.click(screen.getAllByTestId("approval-answer-button")[1]);
    fireEvent.click(screen.getByTestId("approval-dialog-confirm"));
    expect((await screen.findByRole("alert")).textContent).toBe(en.approvalRequests.errors.conflict);
    fireEvent.click(within(screen.getByTestId("approval-answer-dialog")).getByText("Cancel"));
    expect(screen.getByTestId("pending-item")).toBeTruthy();
    expect(mockAuthFetch).not.toHaveBeenCalled();
    expect(pendingCount.refresh).not.toHaveBeenCalled();
  });

  it("marks a long question, five long answers and a long link to wrap inside the row", () => {
    const long = "Q".repeat(300);
    renderList([{
      ...requestItem,
      request: {
        ...requestItem.request!,
        question: long,
        options: Array.from({ length: 5 }, (_, i) => ({ id: `o${i}`, label: `${i}${"A".repeat(39)}`, description: "D".repeat(500) })),
        links: [{ label: "", url: `https://example.com/${"p".repeat(1_900)}` }],
      },
    }]);
    const row = screen.getByTestId("pending-item");
    // Each flex ancestor of the text may shrink, and every text part may break anywhere.
    expect(row.querySelector("[data-slot='card-content']")?.className).toContain("min-w-0");
    expect(within(row).getByTestId("approval-request-card").className).toContain("min-w-0");
    expect(within(row).getByText(long).className).toContain("[overflow-wrap:anywhere]");
    const buttons = within(row).getAllByTestId("approval-answer-button");
    expect(buttons).toHaveLength(5);
    for (const button of buttons) {
      expect(button.className).toContain("whitespace-normal");
      expect(button.className).toContain("max-w-full");
      expect(button.querySelector("span")?.className).toContain("[overflow-wrap:anywhere]");
    }
    expect(within(row).getByText("D".repeat(500), { selector: "li:first-child > span" }).className).toContain("[overflow-wrap:anywhere]");
    expect(within(row).getByRole("link", { name: /example\.com/ }).className).toContain("[overflow-wrap:anywhere]");
  });
  describe("when a live update drops a request whose confirmation is open", () => {
    // One array for each list of a test: a new array is a new list from the server, which is read again.
    const lists = new Map<string, PendingItem[]>();
    beforeEach(() => lists.clear());
    const tree = (items: PendingItem[]) => {
      const id = items.map((i) => i.key).join();
      if (!lists.has(id)) lists.set(id, opens(items));
      return (
        <NextIntlClientProvider locale="en" messages={en}>
          <PendingList initialItems={lists.get(id)!} />
        </NextIntlClientProvider>
      );
    };
    /** Opens the confirmation on the request, then delivers a live update whose list no longer has it. */
    async function openThenLoseTheRequest() {
      const view = render(tree([proposalItem, requestItem, taskItem]));
      fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
      fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "half-typed" } });
      mockAuthFetch.mockResolvedValue(listReply([proposalItem, taskItem]));
      pendingCount.generation += 1;
      view.rerender(tree([proposalItem, requestItem, taskItem]));
      await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByTestId("pending-tab-all").textContent).toBe("All2"));
      return view;
    }
    const types = () => screen.getAllByTestId("pending-item").map((row) => row.getAttribute("data-type"));

    it("drops the row behind the confirmation, which stays open with its note", async () => {
      await openThenLoseTheRequest();
      expect(types()).toEqual(["proposal_pending", "task_to_verify"]);
      expect(screen.getByTestId("approval-answer-dialog")).toBeTruthy();
      expect((screen.getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("half-typed");
    });

    it("says who answered when the person confirms, and reloads once when they close it", async () => {
      await openThenLoseTheRequest();
      requestActions.answerApprovalRequestAction.mockResolvedValue(closedByAda);
      fireEvent.click(screen.getByTestId("approval-dialog-confirm"));
      expect((await screen.findByTestId("approval-already-closed")).textContent).toContain("Ada Admin");
      fireEvent.click(screen.getByTestId("approval-dialog-close"));
      expect(screen.queryByTestId("approval-answer-dialog")).toBeNull();
      // One reload for the live update and one after closing.
      await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(2));
      expect(pendingCount.refresh).toHaveBeenCalledTimes(1);
      expect(types()).toEqual(["proposal_pending", "task_to_verify"]);
    });

    it("sends nothing and reloads nothing more when the person cancels instead", async () => {
      await openThenLoseTheRequest();
      fireEvent.click(within(screen.getByTestId("approval-answer-dialog")).getByText("Cancel"));
      expect(screen.queryByTestId("approval-answer-dialog")).toBeNull();
      expect(types()).toEqual(["proposal_pending", "task_to_verify"]);
      expect(mockAuthFetch).toHaveBeenCalledTimes(1);
      expect(pendingCount.refresh).not.toHaveBeenCalled();
      expect(requestActions.answerApprovalRequestAction).not.toHaveBeenCalled();
    });

    it("does not bring an answered row back when an older reload lands late", async () => {
      // A live update starts a reload that still sees the request.
      let finishOld: (value: unknown) => void = () => {};
      mockAuthFetch.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }));
      const view = render(tree([requestItem, proposalItem]));
      pendingCount.generation += 1;
      view.rerender(tree([requestItem, proposalItem]));
      await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));

      // The person answers meanwhile; the reload after it no longer has the request.
      requestActions.answerApprovalRequestAction.mockResolvedValue({ success: true, data: savedAnswer });
      mockAuthFetch.mockResolvedValue(listReply([proposalItem]));
      fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
      fireEvent.click(screen.getByTestId("approval-dialog-confirm"));
      await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(types()).toEqual(["proposal_pending"]));

      await act(async () => finishOld(listReply([requestItem, proposalItem])));
      expect(types()).toEqual(["proposal_pending"]);
    });

    it("does not bring an answered row back when the reload after the answer fails", async () => {
      let finishOld: (value: unknown) => void = () => {};
      mockAuthFetch.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }));
      const view = render(tree([requestItem, proposalItem]));
      pendingCount.generation += 1;
      view.rerender(tree([requestItem, proposalItem]));
      await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));

      requestActions.answerApprovalRequestAction.mockResolvedValue({ success: true, data: savedAnswer });
      mockAuthFetch.mockResolvedValue({ ok: false });
      fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
      fireEvent.click(screen.getByTestId("approval-dialog-confirm"));
      await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(types()).toEqual(["proposal_pending"]));

      await act(async () => finishOld(listReply([requestItem, proposalItem])));
      expect(types()).toEqual(["proposal_pending"]);
    });

    it("drops an older reply that lands after a newer one was shown, with no answer between them", async () => {
      // Two live updates overlap. The first reload is slow and still holds the request.
      let finishFirst: (value: unknown) => void = () => {};
      mockAuthFetch.mockReturnValueOnce(new Promise((resolve) => { finishFirst = resolve; }));
      mockAuthFetch.mockResolvedValueOnce(listReply([proposalItem]));
      const view = render(tree([requestItem, proposalItem]));
      for (let i = 0; i < 2; i += 1) {
        pendingCount.generation += 1;
        view.rerender(tree([requestItem, proposalItem]));
        await act(async () => {});
      }
      expect(mockAuthFetch).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(types()).toEqual(["proposal_pending"]));

      await act(async () => finishFirst(listReply([requestItem, proposalItem])));
      expect(types()).toEqual(["proposal_pending"]);
    });

    it("uses an older reply when a newer reload failed or is still running", async () => {
      // The first reload is slow; the second fails; the third never returns.
      let finishFirst: (value: unknown) => void = () => {};
      mockAuthFetch.mockReturnValueOnce(new Promise((resolve) => { finishFirst = resolve; }));
      mockAuthFetch.mockResolvedValueOnce({ ok: false });
      mockAuthFetch.mockReturnValueOnce(new Promise(() => {}));
      const view = render(tree([requestItem, proposalItem]));
      for (let i = 0; i < 3; i += 1) {
        pendingCount.generation += 1;
        view.rerender(tree([requestItem, proposalItem]));
        await act(async () => {});
      }
      expect(mockAuthFetch).toHaveBeenCalledTimes(3);

      await act(async () => finishFirst(listReply([proposalItem])));
      expect(types()).toEqual(["proposal_pending"]);
    });

    it("reloads nothing when a confirmation is cancelled, and drops the row on the next live update", async () => {
      const view = render(tree([requestItem, proposalItem]));
      fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
      fireEvent.click(within(screen.getByTestId("approval-answer-dialog")).getByText("Cancel"));
      expect(mockAuthFetch).not.toHaveBeenCalled();
      mockAuthFetch.mockResolvedValue(listReply([proposalItem]));
      pendingCount.generation += 1;
      view.rerender(tree([requestItem, proposalItem]));
      await waitFor(() => expect(types()).toEqual(["proposal_pending"]));
      expect(mockAuthFetch).toHaveBeenCalledTimes(1);
    });

    it("keeps showing a request that is still in the reloaded list", async () => {
      const view = render(tree([requestItem]));
      fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
      mockAuthFetch.mockResolvedValue(listReply([requestItem, proposalItem]));
      pendingCount.generation += 1;
      view.rerender(tree([requestItem]));
      await waitFor(() => expect(types()).toEqual(["approval_requested", "proposal_pending"]));
      fireEvent.click(within(screen.getByTestId("approval-answer-dialog")).getByText("Cancel"));
      expect(mockAuthFetch).toHaveBeenCalledTimes(1);
    });
  });

});

// ===== The list from the server =====
// These tests are about the read on open, so they render without `opens` and answer that read themselves.

describe("PendingList and the list from the server", () => {
  const page = (items: PendingItem[]) => (
    <NextIntlClientProvider locale="en" messages={en}>
      <PendingList initialItems={items} />
    </NextIntlClientProvider>
  );
  const types = () => screen.queryAllByTestId("pending-item").map((row) => row.getAttribute("data-type"));
  const held = () => {
    let finish: (value: unknown) => void = () => {};
    const promise = new Promise((resolve) => { finish = resolve; });
    return { promise, finish };
  };

  it("reads the list and the badge number once when it opens, and shows what the reply has", async () => {
    // The browser kept this page (Back). The task in it was verified since.
    mockAuthFetch.mockResolvedValue(listReply([proposalItem]));
    render(page([proposalItem, taskItem]));
    expect(types()).toEqual(["proposal_pending", "task_to_verify"]);
    await waitFor(() => expect(types()).toEqual(["proposal_pending"]));
    expect(mockAuthFetch).toHaveBeenCalledTimes(1);
    expect(mockAuthFetch).toHaveBeenCalledWith("/api/pending");
    expect(pendingCount.refresh).toHaveBeenCalledTimes(1);
  });

  it("reads both again for each new list from the server, and shows the reply instead of that list", async () => {
    const opened = [proposalItem, taskItem];
    mockAuthFetch.mockResolvedValue(listReply(opened));
    const view = render(page(opened));
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));
    await act(async () => {});

    // Pending is clicked while it is open. The list that comes was made before the proposal was approved.
    const early = [taskItem, proposalItem];
    mockAuthFetch.mockResolvedValue(listReply([taskItem]));
    view.rerender(page(early));
    // It has no order among the replies of reloads, so it is not shown in place of the current list.
    expect(types()).toEqual(["proposal_pending", "task_to_verify"]);
    await waitFor(() => expect(types()).toEqual(["task_to_verify"]));
    expect(mockAuthFetch).toHaveBeenCalledTimes(2);
    expect(pendingCount.refresh).toHaveBeenCalledTimes(2);

    // Rendering again with the same list reads nothing.
    view.rerender(page(early));
    await act(async () => {});
    expect(mockAuthFetch).toHaveBeenCalledTimes(2);
    expect(pendingCount.refresh).toHaveBeenCalledTimes(2);
  });

  it("keeps the list from the server when the read on open fails", async () => {
    mockAuthFetch.mockResolvedValue({ ok: false });
    render(page([proposalItem, taskItem]));
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(types()).toEqual(["proposal_pending", "task_to_verify"]);
  });

  it("does not bring back a row that was settled while the read on open was still running", async () => {
    const first = held();
    mockAuthFetch.mockReturnValueOnce(first.promise);
    render(page([requestItem, proposalItem]));
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));

    // The person answers before that read is back. The reload after the answer no longer has the request.
    requestActions.answerApprovalRequestAction.mockResolvedValue({ success: true, data: savedAnswer });
    mockAuthFetch.mockResolvedValue(listReply([proposalItem]));
    fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
    fireEvent.click(screen.getByTestId("approval-dialog-confirm"));
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(types()).toEqual(["proposal_pending"]));

    await act(async () => first.finish(listReply([requestItem, proposalItem])));
    expect(types()).toEqual(["proposal_pending"]);
  });

  it("keeps an open dialog, its typed note and the keyboard focus when a new list drops the row", async () => {
    actions.getProposalScopeAction.mockResolvedValue({ success: false });
    const opened = [proposalItem, taskItem];
    mockAuthFetch.mockResolvedValue(listReply(opened));
    const view = render(page(opened));
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));

    const user = userEvent.setup();
    await user.click(screen.getByTestId("pending-action-reject_proposal"));
    const note = within(screen.getByRole("dialog")).getByRole("textbox") as HTMLTextAreaElement;
    await user.click(note);
    await user.keyboard("half-typed");
    expect(document.activeElement).toBe(note);

    // The proposal was rejected elsewhere. The server sends the page again, and the read it starts has one row.
    mockAuthFetch.mockResolvedValue(listReply([taskItem]));
    view.rerender(page([proposalItem, taskItem]));
    await waitFor(() => expect(types()).toEqual(["task_to_verify"]));
    expect(screen.getByTestId("pending-action-dialog")).toBeTruthy();
    expect(note.isConnected).toBe(true);
    expect(note.value).toBe("half-typed");
    expect(document.activeElement).toBe(note);
  });
});
