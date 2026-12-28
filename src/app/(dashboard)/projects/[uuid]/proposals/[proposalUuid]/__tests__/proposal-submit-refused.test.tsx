// @vitest-environment jsdom
// A refused submit or approval shows its error and keeps the confirm dialog open. A review warning never blocks approval.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ submit: vi.fn(), approve: vi.fn(), refresh: vi.fn(), toastError: vi.fn(), notice: vi.fn(async (): Promise<string | null> => null) }));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: vi.fn() } }));
vi.mock("next-intl", () => ({ useTranslations: () => (k: string) => k }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/components/ui/dropdown-menu", () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    DropdownMenu: Pass, DropdownMenuContent: Pass, DropdownMenuSeparator: () => null, DropdownMenuTrigger: Pass,
    DropdownMenuItem: ({ children, onClick }: { children?: React.ReactNode; onClick?: () => void }) =>
      <button type="button" onClick={onClick}>{children}</button>,
  };
});
vi.mock("../actions", () => ({
  submitProposalAction: mocks.submit,
  approveProposalAction: mocks.approve, rejectProposalAction: vi.fn(), closeProposalAction: vi.fn(),
  revokeProposalAction: vi.fn(), deleteProposalAction: vi.fn(),
}));

vi.mock("@/app/(dashboard)/projects/review-notice", () => ({ loadReviewNotice: mocks.notice }));

import { ProposalActions } from "../proposal-actions";

async function confirmSubmit() {
  render(<ProposalActions proposalUuid="pr" projectUuid="p" status="draft" />);
  fireEvent.click(screen.getByText("proposals.submitForReview"));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByText("proposals.submitForReview"));
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledWith("pr"));
}

describe("ProposalActions — refused submit", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it("toasts the OPEN_QUESTION_ROUND message and keeps the dialog open", async () => {
    const message = "Proposal pr has an open question round (round-1); answer or close it first.";
    mocks.submit.mockResolvedValue({ success: false, error: message });
    await confirmSubmit();
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(message));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("closes without a toast on success", async () => {
    mocks.submit.mockResolvedValue({ success: true });
    await confirmSubmit();
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
    expect(mocks.toastError).not.toHaveBeenCalled();
  });
});

describe("ProposalActions — refused approval", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it.each([
    ["the design reason", { error: "Frame missing", designCheckFailed: true }, "Frame missing"],
    ["a translated text for other errors", { error: "Proposal is not pending review" }, "pending.actionFailed"],
  ])("toasts %s and keeps the dialog open", async (_name, result, shown) => {
    mocks.approve.mockResolvedValue({ success: false, ...result });
    render(<ProposalActions proposalUuid="pr" projectUuid="p" status="pending" />);
    fireEvent.click(screen.getByText("common.approve"));
    fireEvent.click(within(await screen.findByRole("dialog")).getByText("common.approve"));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(shown));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

describe("ProposalActions — review warning", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  const scope = { documents: [], tasks: [], updatedAt: "2026-01-01T00:00:00.000Z" };
  const openApprove = async () => {
    render(<ProposalActions proposalUuid="pr" projectUuid="p" status="pending" approvalScope={scope} />);
    expect(mocks.notice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("common.approve"));
    return within(await screen.findByRole("dialog"));
  };

  it.each(["selfReview", "noPass", "unknownAuthor", "loadFailed"] as const)("shows %s and still approves", async (kind) => {
    mocks.approve.mockResolvedValue({ success: true });
    mocks.notice.mockResolvedValue(kind);
    const dialog = await openApprove();
    expect((await dialog.findByTestId("review-notice")).textContent).toBe(kind === "loadFailed" ? kind : `${kind}.title${kind}.proposal`);
    fireEvent.click(dialog.getByText("common.approve"));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
  });

  it("shows nothing without a warning", async () => {
    mocks.notice.mockResolvedValue(null);
    const dialog = await openApprove();
    expect(await dialog.findByTestId("approval-scope")).toBeTruthy();
    expect(dialog.queryByTestId("review-notice")).toBeNull();
  });

  it("shows the summary together with the warning, and asks again each time it opens", async () => {
    const first = Promise.withResolvers<string | null>();
    const second = Promise.withResolvers<string | null>();
    mocks.notice.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const dialog = await openApprove();
    expect(mocks.notice).toHaveBeenCalledWith("proposal", "pr");
    expect(dialog.queryByTestId("approval-scope")).toBeNull();
    await act(async () => first.resolve("noPass"));
    expect(dialog.getByTestId("approval-scope")).toBeTruthy();
    expect(dialog.getByTestId("review-notice")).toBeTruthy();

    fireEvent.click(dialog.getByText("common.cancel"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByText("common.approve"));
    const again = within(await screen.findByRole("dialog"));
    expect(again.queryByTestId("review-notice")).toBeNull();
    expect(again.queryByTestId("approval-scope")).toBeNull();
    await act(async () => second.resolve(null));
    expect(again.getByTestId("approval-scope")).toBeTruthy();
    expect(again.queryByTestId("review-notice")).toBeNull();
  });
});
