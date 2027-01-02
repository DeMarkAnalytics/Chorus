// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import messages from "../../../../../../../../messages/en.json";
import { ProposalActions } from "../proposal-actions";
import { approveProposalAction, closeProposalAction, rejectProposalAction, revokeProposalAction } from "../actions";

vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/hooks/use-open-question-round", () => ({ useOpenQuestionRound: () => null }));
vi.mock("@/hooks/use-review-notice", () => ({ useReviewNotice: () => null }));
vi.mock("../actions", () => ({
  submitProposalAction: vi.fn(), approveProposalAction: vi.fn(), rejectProposalAction: vi.fn(),
  closeProposalAction: vi.fn(), revokeProposalAction: vi.fn(), deleteProposalAction: vi.fn(),
}));

const pendingList = vi.hoisted(() => ({ refreshAll: vi.fn(), refresh: vi.fn() }));
vi.mock("@/contexts/pending-count-context", () => ({
  usePendingCount: () => ({ count: 0, generation: 0, refresh: pendingList.refresh, refreshAll: pendingList.refreshAll }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

it.each([
  { status: "pending", action: messages.common.approve, reasonRequired: false },
  { status: "pending", action: messages.common.reject, reasonRequired: true },
  { status: "pending", action: messages.proposals.closeProposal, reasonRequired: true },
  { status: "approved", action: messages.proposals.revokeProposal, reasonRequired: false },
])("opens $action from the menu and gives the dialog focus", async ({ status, action, reasonRequired }) => {
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ProposalActions proposalUuid="proposal" projectUuid="project" status={status} />
    </NextIntlClientProvider>,
  );
  const trigger = screen.getByRole("button", { name: messages.common.actions });
  await user.click(trigger);
  await user.click(screen.getByRole("menuitem", { name: action }));

  const dialog = screen.getByRole("dialog");
  const confirm = within(dialog).getByRole("button", { name: action }) as HTMLButtonElement;
  expect(document.activeElement).toBe(reasonRequired ? dialog : confirm);
  expect(confirm.disabled).toBe(reasonRequired);
  if (reasonRequired) {
    const note = within(dialog).getByRole("textbox");
    await user.tab();
    expect(document.activeElement).toBe(note);
    await user.keyboard("A reason");
    expect(confirm.disabled).toBe(false);
  }

  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(trigger));

  if (reasonRequired) {
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: action }));
    const reopened = within(screen.getByRole("dialog"));
    expect((reopened.getByRole("textbox") as HTMLTextAreaElement).value).toBe("A reason");
    expect(document.activeElement).toBe(reopened.getByRole("button", { name: action }));
  }
});

// Each decision can take the proposal, or the tasks it made, out of the list of the Pending page.
const decisions = [
  { status: "pending", action: messages.common.approve, save: approveProposalAction, reasonRequired: false },
  { status: "pending", action: messages.common.reject, save: rejectProposalAction, reasonRequired: true },
  { status: "pending", action: messages.proposals.closeProposal, save: closeProposalAction, reasonRequired: true },
  { status: "approved", action: messages.proposals.revokeProposal, save: revokeProposalAction, reasonRequired: false },
];

/** Opens the dialog of `action` and confirms it. The save stays open until the returned function is called. */
async function decide({ status, action, save, reasonRequired }: (typeof decisions)[number]) {
  let finish: (result: unknown) => void = () => {};
  vi.mocked(save).mockReturnValue(new Promise((resolve) => { finish = resolve; }) as never);
  const user = userEvent.setup();
  const view = render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ProposalActions proposalUuid="proposal" projectUuid="project" status={status} />
    </NextIntlClientProvider>,
  );
  await user.click(screen.getByRole("button", { name: messages.common.actions }));
  await user.click(screen.getByRole("menuitem", { name: action }));
  const dialog = within(screen.getByRole("dialog"));
  if (reasonRequired) await user.type(dialog.getByRole("textbox"), "A reason");
  await user.click(dialog.getByRole("button", { name: action }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  return { view, finish };
}

it.each(decisions)("has the Pending page read its list again after $action, also when this page was left during the save", async (decision) => {
  const { view, finish } = await decide(decision);
  expect(pendingList.refreshAll).not.toHaveBeenCalled();
  // The person goes to the Pending page while the decision is being saved.
  view.unmount();
  await act(async () => finish({ success: true }));
  expect(pendingList.refreshAll).toHaveBeenCalledTimes(1);
  expect(pendingList.refresh).not.toHaveBeenCalled();
});

it.each(decisions)("leaves the Pending list alone when $action is refused", async (decision) => {
  const { finish } = await decide(decision);
  await act(async () => finish({ success: false, error: "refused" }));
  expect(pendingList.refreshAll).not.toHaveBeenCalled();
});
