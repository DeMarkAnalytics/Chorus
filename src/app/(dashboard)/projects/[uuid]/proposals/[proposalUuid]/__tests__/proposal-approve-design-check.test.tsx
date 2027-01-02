// @vitest-environment jsdom
//
// The approve window of the proposal page with the design check: when Approve works, what the approval sends, and
// what a refusal does to the open window.

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import messages from "../../../../../../../../messages/en.json";
import type { CheckedDesign, DesignCheck } from "@/services/design-plugins/design-check.service";

const mocks = vi.hoisted(() => ({ approve: vi.fn(), check: vi.fn(), refresh: vi.fn(), toastError: vi.fn(), pendingReadAgain: vi.fn() }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/hooks/use-open-question-round", () => ({ useOpenQuestionRound: () => null }));
vi.mock("@/hooks/use-review-notice", () => ({ useReviewNotice: () => null }));
vi.mock("@/components/design-links/api", () => ({ designApi: { check: mocks.check } }));
vi.mock("@/contexts/pending-count-context", () => ({
  usePendingCount: () => ({ count: 0, generation: 0, refresh: vi.fn(), refreshAll: mocks.pendingReadAgain }),
}));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: vi.fn() } }));
vi.mock("../actions", () => ({
  submitProposalAction: vi.fn(), approveProposalAction: mocks.approve, rejectProposalAction: vi.fn(),
  closeProposalAction: vi.fn(), revokeProposalAction: vi.fn(), deleteProposalAction: vi.fn(),
}));

import { ProposalActions } from "../proposal-actions";

const REFUSED = messages.proposalValidation.DESIGN_CHANGED;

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

async function open(hasDesigns = true) {
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <ProposalActions proposalUuid="proposal" projectUuid="project" status="pending" hasDesigns={hasDesigns} />
    </NextIntlClientProvider>,
  );
  await user.click(screen.getByRole("button", { name: messages.common.actions }));
  await user.click(screen.getByRole("menuitem", { name: messages.common.approve }));
  const dialog = screen.getByRole("dialog");
  return { user, dialog, approve: within(dialog).getByRole("button", { name: messages.common.approve }) as HTMLButtonElement, note: within(dialog).getByRole("textbox") as HTMLTextAreaElement };
}
/** A check that the test answers when it wants. */
function heldCheck() {
  let answer!: (check: DesignCheck) => void;
  mocks.check.mockReturnValueOnce(new Promise<DesignCheck>((resolve) => { answer = resolve; }));
  return (check: DesignCheck) => answer(check);
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.approve.mockResolvedValue({ success: true });
});
afterEach(cleanup);

it("a plan without designs sends no check, starts on Approve, and approves as before", async () => {
  const { user, dialog, approve, note } = await open(false);
  expect(mocks.check).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(approve);
  expect(approve).toBeEnabled();
  expect(within(dialog).queryByTestId("design-check-status")).toBeNull();
  expect(dialog.className).toContain("sm:max-w-md");
  await user.type(note, "Go ahead");
  await user.click(approve);
  // No third argument at all: the server checks the designs on its own.
  await waitFor(() => expect(mocks.approve.mock.calls).toEqual([["proposal", "Go ahead"]]));
});

it("while the check runs Approve is off and the focus is on the window; the end of the check moves neither the focus nor the text being typed", async () => {
  const answer = heldCheck();
  const { user, dialog, approve, note } = await open();
  expect(mocks.check).toHaveBeenCalledExactlyOnceWith("proposal");
  expect(approve).toBeDisabled();
  expect(document.activeElement).toBe(dialog);
  expect(within(dialog).getByTestId("design-check-checking")).toBeInTheDocument();

  await user.click(note);
  await user.keyboard("Typed while ");
  answer(found(design("a", "same"), design("b", "same")));
  await waitFor(() => expect(approve).toBeEnabled());
  await user.keyboard("the check ended.");
  expect(document.activeElement).toBe(note);
  expect(note.value).toBe("Typed while the check ended.");

  // Without a change: no new block, no extra click, the width of a window without designs.
  expect(within(dialog).queryByTestId("design-check-changed")).toBeNull();
  expect(within(dialog).queryByTestId("design-check-confirm")).toBeNull();
  expect(within(dialog).getByTestId("design-check-status")).toHaveTextContent("The designs look the same as at submission.");
  expect(dialog.className).toContain("sm:max-w-md");
  await user.click(approve);
  await waitFor(() => expect(mocks.approve).toHaveBeenCalledExactlyOnceWith("proposal", "Typed while the check ended.", {
    seen: [{ linkUuid: "a", snapshotUuid: "a-now", result: "same" }, { linkUuid: "b", snapshotUuid: "b-now", result: "same" }], confirmed: false,
  }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

it("with a change listed, Approve works only after the confirmation, which the approval sends with the list", async () => {
  mocks.check.mockResolvedValue(found(design("a", "changed"), design("b", "same")));
  const { user, dialog, approve } = await open();
  await within(dialog).findByTestId("design-check-changed");
  expect(approve).toBeDisabled();
  // Wide while the block shows pictures.
  expect(dialog.className).toContain("sm:max-w-2xl");
  expect(dialog.className).not.toContain("sm:max-w-md");
  // The end of the check left the focus on the window.
  expect(document.activeElement).toBe(dialog);

  await user.click(approve);
  expect(mocks.approve).not.toHaveBeenCalled();
  const box = within(dialog).getByRole("checkbox", { name: "I have looked at this design" });
  await user.click(box);
  expect(approve).toBeEnabled();
  await user.click(box);
  expect(approve).toBeDisabled();
  await user.click(box);
  await user.click(approve);
  await waitFor(() => expect(mocks.approve).toHaveBeenCalledExactlyOnceWith("proposal", undefined, {
    seen: [{ linkUuid: "a", snapshotUuid: "a-now", result: "changed" }, { linkUuid: "b", snapshotUuid: "b-now", result: "same" }], confirmed: true,
  }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("a design that changed while the window was open: the click does not approve, the window shows the new state, asks again and keeps the note", async () => {
  mocks.check.mockResolvedValue(found(design("a", "changed"), design("b", "same")));
  const { user, dialog, approve, note } = await open();
  await within(dialog).findByTestId("design-check-changed");
  await user.type(note, "Build the phone layout first.");
  await user.click(within(dialog).getByRole("checkbox"));

  const again = found(
    design("a", "changed", { changedSinceShown: false }),
    design("b", "changed", { changedSinceShown: true, current: { snapshotUuid: "b-newer", imageUrl: "/api/design/snapshots/b-newer/image", savedAt: null } }),
  );
  mocks.approve.mockResolvedValueOnce({ success: false, error: REFUSED, designChanged: true, designCheck: again });
  await user.click(approve);

  const banner = await within(dialog).findByTestId("design-check-refused");
  expect(banner).toHaveTextContent("Not approved: the designs changed while this window was open");
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(mocks.refresh).not.toHaveBeenCalled();
  // The window says it itself, so no second message.
  expect(mocks.toastError).not.toHaveBeenCalled();
  expect(note.value).toBe("Build the phone layout first.");
  const rows = within(dialog).getAllByTestId("design-check-row");
  expect(rows).toHaveLength(2);
  expect(within(rows[0]).queryByTestId("design-mark-fresh")).toBeNull();
  expect(within(rows[1]).getByTestId("design-mark-fresh")).toHaveTextContent("New since you looked");
  const box = within(dialog).getByRole("checkbox", { name: "I have looked at the 2 changed designs" });
  expect(box).not.toBeChecked();
  expect(approve).toBeDisabled();
  // The focus stays inside the window.
  expect(dialog.contains(document.activeElement)).toBe(true);

  await user.click(box);
  await user.click(approve);
  await waitFor(() => expect(mocks.approve).toHaveBeenLastCalledWith("proposal", "Build the phone layout first.", {
    seen: [{ linkUuid: "a", snapshotUuid: "a-now", result: "changed" }, { linkUuid: "b", snapshotUuid: "b-newer", result: "changed" }], confirmed: true,
  }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("Esc in the large view of a picture closes that view only: the approve window behind it stays open with its note", async () => {
  mocks.check.mockResolvedValue(found(design("a", "changed")));
  const { user, dialog, note } = await open();
  await within(dialog).findByTestId("design-check-changed");
  await user.type(note, "Kept");
  const [tile] = within(dialog).getAllByTestId("design-check-picture");
  await user.click(tile);
  expect(await screen.findByTestId("design-check-large")).toBeInTheDocument();

  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByTestId("design-check-large")).toBeNull());
  expect(dialog).toBeInTheDocument();
  expect(screen.getAllByRole("dialog")).toEqual([dialog]);
  expect(within(dialog).getByTestId("design-check-changed")).toBeInTheDocument();
  expect(note.value).toBe("Kept");
  await waitFor(() => expect(document.activeElement).toBe(tile));

  // The next Esc is for the approve window itself.
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(mocks.approve).not.toHaveBeenCalled();
});

it("typing the note does not draw the list again", async () => {
  mocks.check.mockResolvedValue(found(design("a", "changed"), design("b", "changed")));
  const { user, dialog, note } = await open();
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

it("the window was closed while the approval ran, and the approval is refused: the reason comes as a message, and the next opening checks anew", async () => {
  mocks.check.mockResolvedValue(found(design("a", "changed")));
  const { user, dialog, approve } = await open();
  await user.click(await within(dialog).findByRole("checkbox"));
  let refuse!: (result: unknown) => void;
  mocks.approve.mockReturnValueOnce(new Promise((resolve) => { refuse = resolve; }));
  await user.click(approve);
  await waitFor(() => expect(mocks.approve).toHaveBeenCalledOnce());
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  const again = found(design("a", "changed", { changedSinceShown: true, current: { snapshotUuid: "a-newer", imageUrl: "/api/design/snapshots/a-newer/image", savedAt: null } }));
  refuse({ success: false, error: REFUSED, designChanged: true, designCheck: again });
  // No window shows the new list, so the person is told, as for every approval that fails.
  await waitFor(() => expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(REFUSED));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(mocks.refresh).not.toHaveBeenCalled();

  // The next opening asks the server itself. It does not start with the list of the refusal.
  const answer = heldCheck();
  await user.click(screen.getByRole("button", { name: messages.common.actions }));
  await user.click(screen.getByRole("menuitem", { name: messages.common.approve }));
  const reopened = screen.getByRole("dialog");
  expect(within(reopened).getByTestId("design-check-checking")).toBeInTheDocument();
  expect(within(reopened).queryByTestId("design-check-refused")).toBeNull();
  answer(found(design("a", "changed")));
  await within(reopened).findByTestId("design-check-changed");
  expect(within(reopened).queryByTestId("design-check-refused")).toBeNull();
  expect(within(reopened).queryByTestId("design-mark-fresh")).toBeNull();
});

it("refused, and the designs look as at submission again: the message alone, and Approve works without a checkbox", async () => {
  mocks.check.mockResolvedValue(found(design("a", "changed")));
  const { user, dialog, approve } = await open();
  await user.click(await within(dialog).findByRole("checkbox"));
  mocks.approve.mockResolvedValueOnce({ success: false, error: REFUSED, designChanged: true, designCheck: found(design("a", "same", { changedSinceShown: true })) });
  await user.click(approve);
  expect(await within(dialog).findByTestId("design-check-refused")).toHaveTextContent("The designs now look the same as at submission. You can approve.");
  expect(within(dialog).queryByRole("checkbox")).toBeNull();
  expect(within(dialog).queryByTestId("design-check-row")).toBeNull();
  expect(dialog.className).toContain("sm:max-w-md");
  // Once the refused approval has ended.
  await waitFor(() => expect(approve).toBeEnabled());
  await user.click(approve);
  await waitFor(() => expect(mocks.approve).toHaveBeenLastCalledWith("proposal", undefined, { seen: [{ linkUuid: "a", snapshotUuid: "a-now", result: "same" }], confirmed: false }));
});

it("a failed check request: Approve works and sends no list; a refusal then brings the list, with the reason as a message", async () => {
  mocks.check.mockRejectedValueOnce(new Error("offline"));
  const { user, dialog, approve } = await open();
  expect(await within(dialog).findByTestId("design-check-failed")).toHaveTextContent("The designs could not be checked");
  expect(approve).toBeEnabled();
  expect(dialog.className).toContain("sm:max-w-md");

  mocks.approve.mockResolvedValueOnce({ success: false, error: REFUSED, designChanged: true, designCheck: found(design("a", "changed")) });
  await user.click(approve);
  await within(dialog).findByTestId("design-check-changed");
  expect(mocks.approve.mock.calls[0]).toEqual(["proposal", undefined]);
  // Nothing was shown before, so nothing changed "while the window was open".
  expect(within(dialog).queryByTestId("design-check-refused")).toBeNull();
  expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(REFUSED);
  expect(approve).toBeDisabled();
  await user.click(within(dialog).getByRole("checkbox"));
  await user.click(approve);
  await waitFor(() => expect(mocks.approve).toHaveBeenLastCalledWith("proposal", undefined, { seen: [{ linkUuid: "a", snapshotUuid: "a-now", result: "changed" }], confirmed: true }));
});

it("a failed check request and an approval that goes through", async () => {
  mocks.check.mockRejectedValueOnce(new Error("offline"));
  const { user, dialog, approve } = await open();
  await within(dialog).findByTestId("design-check-failed");
  await user.click(approve);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(mocks.approve.mock.calls).toEqual([["proposal", undefined]]);
});

it("Check again puts the window back into checking, and the new result replaces the list and the confirmation", async () => {
  mocks.check.mockResolvedValueOnce(found(design("a", "changed"), design("b", "unchecked", { checked: false, failure: "timeout" })));
  const { user, dialog, approve } = await open();
  await user.click(await within(dialog).findByRole("checkbox"));
  expect(approve).toBeEnabled();

  const answer = heldCheck();
  await user.click(within(dialog).getByRole("button", { name: "Check again" }));
  expect(within(dialog).getByTestId("design-check-checking")).toBeInTheDocument();
  expect(within(dialog).queryByTestId("design-check-row")).toBeNull();
  expect(approve).toBeDisabled();
  expect(dialog.contains(document.activeElement)).toBe(true);
  answer(found(design("a", "changed"), design("b", "same")));
  await within(dialog).findByTestId("design-check-changed");
  expect(within(dialog).queryByTestId("design-check-unchecked")).toBeNull();
  expect(within(dialog).getByRole("checkbox")).not.toBeChecked();
  expect(approve).toBeDisabled();
});

it("another failure of the approval leaves the list and says so", async () => {
  mocks.check.mockResolvedValue(found(design("a", "same")));
  const { user, dialog, approve } = await open();
  await waitFor(() => expect(approve).toBeEnabled());
  mocks.approve.mockResolvedValueOnce({ success: false, error: "The design could not be captured", designCheckFailed: true });
  await user.click(approve);
  await waitFor(() => expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith("The design could not be captured"));
  mocks.approve.mockResolvedValueOnce({ success: false, conflict: true });
  await user.click(approve);
  await waitFor(() => expect(mocks.toastError).toHaveBeenLastCalledWith(messages.pending.actionFailed));
  expect(screen.getByRole("dialog")).toBe(dialog);
});

it("closing the window and opening it again checks again", async () => {
  mocks.check.mockResolvedValue(found(design("a", "changed")));
  const { user, dialog } = await open();
  await user.click(await within(dialog).findByRole("checkbox"));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(screen.getByRole("button", { name: messages.common.actions }));
  await user.click(screen.getByRole("menuitem", { name: messages.common.approve }));
  const reopened = within(screen.getByRole("dialog"));
  expect(await reopened.findByRole("checkbox")).not.toBeChecked();
  expect(mocks.check).toHaveBeenCalledTimes(2);
});

// The proposal is a row in the list of the Pending page until it is approved.
it("an approval that names the designs shown has the Pending page read its list again, also when this page was left during the save", async () => {
  mocks.check.mockResolvedValue(found(design("a", "changed")));
  const { user, dialog, approve } = await open();
  await user.click(await within(dialog).findByRole("checkbox"));
  let finish!: (result: unknown) => void;
  mocks.approve.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  await user.click(approve);
  await waitFor(() => expect(mocks.approve).toHaveBeenCalledExactlyOnceWith("proposal", undefined, {
    seen: [{ linkUuid: "a", snapshotUuid: "a-now", result: "changed" }], confirmed: true,
  }));
  expect(mocks.pendingReadAgain).not.toHaveBeenCalled();
  // The person goes to the Pending page while the approval is being saved.
  cleanup();
  await act(async () => finish({ success: true }));
  expect(mocks.pendingReadAgain).toHaveBeenCalledOnce();
});

it("an approval that is refused for its designs leaves the Pending list alone; the one that goes through has it read again, once", async () => {
  mocks.check.mockResolvedValue(found(design("a", "changed")));
  const { user, dialog, approve } = await open();
  await user.click(await within(dialog).findByRole("checkbox"));

  // A design changed while the window was open.
  mocks.approve.mockResolvedValueOnce({ success: false, error: REFUSED, designChanged: true, designCheck: found(
    design("a", "changed", { changedSinceShown: true, current: { snapshotUuid: "a-newer", imageUrl: "/api/design/snapshots/a-newer/image", savedAt: null } }),
  ) });
  await user.click(approve);
  await within(dialog).findByTestId("design-check-refused");
  expect(mocks.pendingReadAgain).not.toHaveBeenCalled();

  // A design could not be captured.
  await user.click(within(dialog).getByRole("checkbox"));
  await waitFor(() => expect(approve).toBeEnabled());
  mocks.approve.mockResolvedValueOnce({ success: false, error: "The design could not be captured", designCheckFailed: true });
  await user.click(approve);
  await waitFor(() => expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith("The design could not be captured"));
  expect(mocks.pendingReadAgain).not.toHaveBeenCalled();

  await waitFor(() => expect(approve).toBeEnabled());
  await user.click(approve);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(mocks.approve).toHaveBeenCalledTimes(3);
  expect(mocks.pendingReadAgain).toHaveBeenCalledOnce();
});

it("a refusal that brings the first list, after a failed check request, leaves the Pending list alone", async () => {
  mocks.check.mockRejectedValueOnce(new Error("offline"));
  const { user, dialog, approve } = await open();
  await within(dialog).findByTestId("design-check-failed");
  mocks.approve.mockResolvedValueOnce({ success: false, error: REFUSED, designChanged: true, designCheck: found(design("a", "changed")) });
  await user.click(approve);
  await within(dialog).findByTestId("design-check-changed");
  await waitFor(() => expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(REFUSED));
  expect(mocks.pendingReadAgain).not.toHaveBeenCalled();
});
