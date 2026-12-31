// @vitest-environment jsdom
// The proposal Submit control is disabled, with a tooltip naming the round, while a question round is open.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({ getRounds: vi.fn(), onEntityEvent: null as null | (() => void) }));

vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityEvent: (_t: string, _u: string, cb: () => void) => { mocks.onEntityEvent = cb; },
  useRealtimeEntityTypeEvent: () => {},
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({ getQuestionRoundsAction: mocks.getRounds }));
vi.mock("@/components/ui/dropdown-menu", () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    DropdownMenu: Pass, DropdownMenuContent: Pass, DropdownMenuSeparator: () => null, DropdownMenuTrigger: Pass,
    DropdownMenuItem: React.forwardRef<HTMLButtonElement, Record<string, unknown>>(function Item(
      { children, onClick, onSelect, className: _c, variant: _v, ...rest }, ref,
    ) {
      return (
        <button ref={ref} type="button" {...rest} onClick={(e) => {
          (onSelect as ((e: { preventDefault(): void }) => void) | undefined)?.(e);
          (onClick as ((e: unknown) => void) | undefined)?.(e);
        }}>{children as React.ReactNode}</button>
      );
    }),
  };
});
vi.mock("../actions", () => ({
  submitProposalAction: vi.fn(), approveProposalAction: vi.fn(), rejectProposalAction: vi.fn(),
  closeProposalAction: vi.fn(), revokeProposalAction: vi.fn(), deleteProposalAction: vi.fn(),
}));

import { ProposalActions } from "../proposal-actions";

const SUBMIT = messages.proposals.submitForReview;
const blockedText = (n: number) => messages.questions.submitBlocked.replace("{number}", String(n));

function renderActions(openQuestionRoundNumber: number | null) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ProposalActions proposalUuid="pr" projectUuid="p" status="draft" openQuestionRoundNumber={openQuestionRoundNumber} />
    </NextIntlClientProvider>,
  );
}

describe("ProposalActions with an open question round", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it("disables Submit, names the round, and does not open the confirm dialog", async () => {
    renderActions(3);
    const item = screen.getByTestId("proposal-submit-blocked");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(item.getAttribute("aria-describedby")!)!.textContent).toBe(blockedText(3));
    fireEvent.click(item);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("re-enables Submit when a realtime event shows the round closed", async () => {
    renderActions(3);
    mocks.getRounds.mockResolvedValue({ success: true, data: { rounds: [], open: false, pendingRoundUuid: null, viewer: { type: "user", uuid: "u" } } });
    await act(async () => mocks.onEntityEvent!());
    await waitFor(() => expect(screen.queryByTestId("proposal-submit-blocked")).toBeNull());
    expect(mocks.getRounds).toHaveBeenCalledWith("proposal", "pr");
    fireEvent.click(screen.getByText(SUBMIT));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("keeps Submit enabled with no open round", () => {
    renderActions(null);
    expect(screen.queryByTestId("proposal-submit-blocked")).toBeNull();
    expect(screen.getByText(SUBMIT)).toBeTruthy();
  });
});
