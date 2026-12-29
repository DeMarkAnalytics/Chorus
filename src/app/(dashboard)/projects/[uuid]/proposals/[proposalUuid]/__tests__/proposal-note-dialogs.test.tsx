// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../../../../../../../../messages/en.json";
import { ProposalActions } from "../proposal-actions";

vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/hooks/use-open-question-round", () => ({ useOpenQuestionRound: () => null }));
vi.mock("@/hooks/use-review-notice", () => ({ useReviewNotice: () => null }));
vi.mock("../actions", () => ({
  submitProposalAction: vi.fn(), approveProposalAction: vi.fn(), rejectProposalAction: vi.fn(),
  closeProposalAction: vi.fn(), revokeProposalAction: vi.fn(), deleteProposalAction: vi.fn(),
}));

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
