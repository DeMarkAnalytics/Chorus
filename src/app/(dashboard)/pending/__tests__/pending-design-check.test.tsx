// @vitest-environment jsdom
//
// The approve window of the Pending page with the design check. It uses the same hook and block as the window of the
// proposal page; these tests cover what is wired here: which rows are checked, what the approval sends, and what a
// refusal, a stale row and a plain error do.

import "@testing-library/jest-dom/vitest";
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../messages/en.json";
import type { PendingItem } from "@/services/pending-actions.service";
import type { CheckedDesign, DesignCheck } from "@/services/design-plugins/design-check.service";

const actions = vi.hoisted(() => ({
  approveProposalFromPending: vi.fn(), rejectProposalFromPending: vi.fn(), verifyTaskFromPending: vi.fn(),
  reopenTaskFromPending: vi.fn(), getProposalScopeAction: vi.fn(), getTaskAcceptanceScopeAction: vi.fn(),
}));
vi.mock("../actions", () => actions);
vi.mock("@/app/(dashboard)/projects/review-notice", () => ({ loadReviewNotice: async () => null }));
vi.mock("../approval-request-actions", () => ({ answerApprovalRequestAction: vi.fn(), getApprovalRequestsAction: vi.fn() }));
// One `refresh` for all renders, as the real context gives: a new one each time would start the read on open again.
const pendingCount = vi.hoisted(() => ({ count: 0, generation: 0, refresh: () => {} }));
vi.mock("@/contexts/pending-count-context", () => ({ usePendingCount: () => pendingCount }));
vi.mock("@/components/collapsible-markdown", () => ({ CollapsibleMarkdown: () => null }));
// The read on open is answered by `opens` (see open-read.ts). Every read after it gets an empty list.
vi.mock("@/lib/auth-client", async () => {
  const { authFetchAfterOpen } = await import("./open-read");
  return { authFetch: authFetchAfterOpen(async () => ({ ok: true, json: async () => ({ success: true, data: { items: [] } }) })) };
});
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const check = vi.hoisted(() => vi.fn());
vi.mock("@/components/design-links/api", () => ({ designApi: { check } }));

import { PendingList } from "../pending-list";
import { forgetOpenRead, opens } from "./open-read";

const REFUSED = en.proposalValidation.DESIGN_CHANGED;
const VERSION = "2026-11-27T12:00:00.000Z";

function row(hasDesigns: boolean | undefined, type: "proposal_pending" | "task_to_verify" = "proposal_pending"): PendingItem {
  const proposal = type === "proposal_pending";
  return {
    key: `${type}:e1`, type, category: "human_wait", projectUuid: "pa", projectName: "Alpha",
    entity: { type: proposal ? "proposal" : "task", uuid: "e1", title: "Search for the help pages", href: "/projects/pa/x" },
    reason: proposal ? "pending.reason.proposalPending" : "pending.reason.taskToVerify",
    reasonParams: proposal ? undefined : { acTotal: 1, acPassed: 1, acDevPassed: 1, acRequiredUnmet: 0 },
    waitingSince: "2026-11-27T09:00:00.000Z", version: VERSION, evidence: [], impact: {},
    actions: proposal ? ["approve_proposal", "reject_proposal", "open"] : ["verify_task", "reopen_task", "open"],
    ...(hasDesigns !== undefined && { hasDesigns }),
  } as PendingItem;
}
function design(linkUuid: string, result: CheckedDesign["result"], over: Partial<CheckedDesign> = {}): CheckedDesign {
  return {
    linkUuid, title: `Frame ${linkUuid}`, kind: "frame", providerName: "OpenPencil", result, checked: true, failure: null,
    submitted: { snapshotUuid: `${linkUuid}-submitted`, imageUrl: `/api/design/snapshots/${linkUuid}-submitted/image`, savedAt: null },
    current: { snapshotUuid: `${linkUuid}-now`, imageUrl: `/api/design/snapshots/${linkUuid}-now/image`, savedAt: null }, ...over,
  };
}
const found = (...designs: CheckedDesign[]): DesignCheck => ({
  needsConfirmation: designs.some((one) => !["same", "unchecked"].includes(one.result)), submittedAt: "2026-12-31T10:05:00.000Z", designs,
});

const page = (item: PendingItem) => (
  <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
    <PendingList initialItems={opens([item])} initialProjectUuid={null} />
  </NextIntlClientProvider>
);
async function open(item: PendingItem, kind = "approve_proposal") {
  const user = userEvent.setup();
  const view = render(page(item));
  await user.click(screen.getByTestId(`pending-action-${kind}`));
  const dialog = await screen.findByTestId("pending-action-dialog");
  return { user, view, dialog, confirm: within(dialog).getByTestId("pending-dialog-confirm") as HTMLButtonElement, note: within(dialog).getByRole("textbox") as HTMLTextAreaElement };
}

beforeEach(() => {
  forgetOpenRead();
  for (const fn of [...Object.values(actions), check, toast.success, toast.warning, toast.error]) fn.mockReset();
  actions.getProposalScopeAction.mockResolvedValue({ success: false });
  actions.getTaskAcceptanceScopeAction.mockResolvedValue({ success: false });
  actions.approveProposalFromPending.mockResolvedValue({ success: true });
});
afterEach(cleanup);

it.each([false, undefined])("a plan without designs (hasDesigns %s) sends no check, starts on Approve and approves as before", async (hasDesigns) => {
  const { user, dialog, confirm } = await open(row(hasDesigns));
  expect(check).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(confirm);
  expect(within(dialog).queryByTestId("design-check-status")).toBeNull();
  expect(dialog.className).toContain("sm:max-w-lg");
  await user.click(confirm);
  await waitFor(() => expect(actions.approveProposalFromPending.mock.calls).toEqual([["e1", VERSION, undefined]]));
});

it("the reject window of a plan with designs, and the windows of a task, send no check", async () => {
  const first = await open(row(true), "reject_proposal");
  expect(within(first.dialog).queryByTestId("design-check-status")).toBeNull();
  cleanup();
  const second = await open(row(true, "task_to_verify"), "reopen_task");
  expect(within(second.dialog).queryByTestId("design-check-status")).toBeNull();
  expect(check).not.toHaveBeenCalled();
});

it("without a change: Approve is off only while the check runs, the focus stays on the window, and no block or extra click follows", async () => {
  let answer!: (value: DesignCheck) => void;
  check.mockReturnValueOnce(new Promise<DesignCheck>((resolve) => { answer = resolve; }));
  const { user, dialog, confirm } = await open(row(true));
  expect(check).toHaveBeenCalledExactlyOnceWith("e1");
  expect(confirm).toBeDisabled();
  expect(document.activeElement).toBe(dialog);
  answer(found(design("a", "same")));
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(document.activeElement).toBe(dialog);
  expect(within(dialog).queryByTestId("design-check-changed")).toBeNull();
  expect(within(dialog).queryByTestId("design-check-confirm")).toBeNull();
  expect(dialog.className).toContain("sm:max-w-lg");
  await user.click(confirm);
  await waitFor(() => expect(actions.approveProposalFromPending).toHaveBeenCalledExactlyOnceWith("e1", VERSION, undefined, {
    seen: [{ linkUuid: "a", snapshotUuid: "a-now", result: "same" }], confirmed: false,
  }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Proposal approved"));
});

it("with a change: wide, Approve only after the confirmation; a refusal shows the new state, asks again and keeps the note", async () => {
  check.mockResolvedValue(found(design("a", "changed"), design("b", "same")));
  const { user, dialog, confirm, note } = await open(row(true));
  await within(dialog).findByTestId("design-check-changed");
  expect(dialog.className).toContain("sm:max-w-2xl");
  expect(dialog.className).not.toContain("sm:max-w-lg");
  expect(confirm).toBeDisabled();
  await user.type(note, "Phone layout first.");
  await user.click(within(dialog).getByRole("checkbox", { name: "I have looked at this design" }));
  expect(confirm).toBeEnabled();

  actions.approveProposalFromPending.mockResolvedValueOnce({ success: false, error: REFUSED, designCheck: found(
    design("a", "changed", { changedSinceShown: true, current: { snapshotUuid: "a-newer", imageUrl: "/api/design/snapshots/a-newer/image", savedAt: null } }),
    design("b", "same", { changedSinceShown: false }),
  ) });
  await user.click(confirm);
  expect(await within(dialog).findByTestId("design-check-refused")).toHaveTextContent("Not approved: the designs changed while this window was open");
  expect(actions.approveProposalFromPending).toHaveBeenLastCalledWith("e1", VERSION, "Phone layout first.", {
    seen: [{ linkUuid: "a", snapshotUuid: "a-now", result: "changed" }, { linkUuid: "b", snapshotUuid: "b-now", result: "same" }], confirmed: true,
  });
  expect(within(dialog).getByTestId("design-mark-fresh")).toBeInTheDocument();
  expect(within(dialog).getByRole("checkbox")).not.toBeChecked();
  expect(confirm).toBeDisabled();
  expect(note.value).toBe("Phone layout first.");
  // The block says it; the red line under the note is for other errors.
  expect(within(dialog).queryByText(REFUSED)).toBeNull();
  expect(toast.success).not.toHaveBeenCalled();

  await user.click(within(dialog).getByRole("checkbox"));
  await user.click(confirm);
  await waitFor(() => expect(actions.approveProposalFromPending).toHaveBeenLastCalledWith("e1", VERSION, "Phone layout first.", {
    seen: [{ linkUuid: "a", snapshotUuid: "a-newer", result: "changed" }, { linkUuid: "b", snapshotUuid: "b-now", result: "same" }], confirmed: true,
  }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Proposal approved"));
});

it("typing the note does not draw the list again", async () => {
  check.mockResolvedValue(found(design("a", "changed"), design("b", "changed")));
  const { user, dialog, note } = await open(row(true));
  await within(dialog).findByTestId("design-check-changed");
  // Every row writes its times when it is drawn.
  const written = vi.spyOn(Date.prototype, "toLocaleString");
  try {
    await user.type(note, "Build the phone layout first.");
    expect(written).not.toHaveBeenCalled();
    // A list that is drawn does write them: the confirmation changes what the check holds.
    await user.click(within(dialog).getByRole("checkbox"));
    expect(written).toHaveBeenCalled();
  } finally {
    written.mockRestore();
  }
});

it("a failed check request: Approve sends no list, and a refusal brings the list with the reason in the window", async () => {
  check.mockRejectedValueOnce(new Error("offline"));
  const { user, dialog, confirm } = await open(row(true));
  await within(dialog).findByTestId("design-check-failed");
  expect(confirm).toBeEnabled();
  actions.approveProposalFromPending.mockResolvedValueOnce({ success: false, error: REFUSED, designCheck: found(design("a", "changed")) });
  await user.click(confirm);
  await within(dialog).findByTestId("design-check-changed");
  expect(actions.approveProposalFromPending.mock.calls[0]).toEqual(["e1", VERSION, undefined]);
  expect(within(dialog).queryByTestId("design-check-refused")).toBeNull();
  expect(within(dialog).getByText(REFUSED)).toBeInTheDocument();
  expect(confirm).toBeDisabled();
});

it("a refusal without its own text falls back to the general one", async () => {
  check.mockRejectedValueOnce(new Error("offline"));
  const { user, dialog, confirm } = await open(row(true));
  await within(dialog).findByTestId("design-check-failed");
  actions.approveProposalFromPending.mockResolvedValueOnce({ success: false, designCheck: found(design("a", "changed")) });
  await user.click(confirm);
  expect(await within(dialog).findByText(en.pending.actionFailed)).toBeInTheDocument();
});

it("a plan that was decided or submitted again during the check is stale: the window closes", async () => {
  check.mockResolvedValue(found(design("a", "same")));
  const { user, confirm } = await open(row(true));
  await waitFor(() => expect(confirm).toBeEnabled());
  actions.approveProposalFromPending.mockResolvedValueOnce({ success: false, code: "stale" });
  await user.click(confirm);
  await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(en.pending.stale));
  await waitFor(() => expect(screen.queryByTestId("pending-action-dialog")).toBeNull());
});

it("another error keeps the list and shows under the note", async () => {
  check.mockResolvedValue(found(design("a", "changed")));
  const { user, dialog, confirm } = await open(row(true));
  await user.click(await within(dialog).findByRole("checkbox"));
  actions.approveProposalFromPending.mockResolvedValueOnce({ success: false, error: "The design could not be captured" });
  await user.click(confirm);
  expect(await within(dialog).findByText("The design could not be captured")).toBeInTheDocument();
  expect(within(dialog).getByRole("checkbox")).toBeChecked();
  expect(within(dialog).getAllByTestId("design-check-row")).toHaveLength(1);
});

it("a list that is read again while the window is open keeps the check, the confirmation and the note", async () => {
  check.mockResolvedValue(found(design("a", "changed")));
  const item = row(true);
  const { user, view, dialog, confirm, note } = await open(item);
  await user.click(await within(dialog).findByRole("checkbox"));
  await user.type(note, "Phone layout first.");

  // The page comes from the server again, as after a save elsewhere, and the list reads itself again.
  view.rerender(page({ ...item, entity: { ...item.entity, title: "Search for the help pages, second draft" } }));
  await screen.findByText("Search for the help pages, second draft");

  expect(screen.getByTestId("pending-action-dialog")).toBe(dialog);
  expect(check).toHaveBeenCalledOnce();
  expect(within(dialog).getByRole("checkbox")).toBeChecked();
  expect(note.value).toBe("Phone layout first.");
  expect(confirm).toBeEnabled();
});
