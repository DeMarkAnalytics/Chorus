// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../messages/en.json";

const loadScope = vi.hoisted(() => vi.fn());
vi.mock("@/app/(dashboard)/pending/actions", () => ({ getTaskAcceptanceScopeAction: loadScope }));
const loadStatus = vi.hoisted(() => vi.fn());
vi.mock("@/app/(dashboard)/projects/review-status-actions", () => ({ getReviewStatusAction: loadStatus }));

import { VerifyTaskDialog } from "../verify-task-dialog";

const NO_WARNING = { success: true, applies: false, state: "no_current_pass" };
beforeEach(() => {
  vi.clearAllMocks();
  loadStatus.mockResolvedValue(NO_WARNING);
});
afterEach(cleanup);

function renderDialog(props: Partial<React.ComponentProps<typeof VerifyTaskDialog>> = {}) {
  const onConfirm = props.onConfirm ?? vi.fn().mockResolvedValue({ success: true });
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <VerifyTaskDialog open onOpenChange={vi.fn()} taskUuid="t1" onConfirm={onConfirm} {...props} />
    </NextIntlClientProvider>,
  );
  return onConfirm;
}

describe("VerifyTaskDialog", () => {
  it("loads the acceptance scope when none is provided", async () => {
    loadScope.mockResolvedValue({ success: true, data: { total: 2, passed: 2, requiredUnmet: 0 } });
    renderDialog();
    expect(screen.getByText(en.pending.scope.loading)).toBeTruthy();
    expect(await screen.findByText("2/2 acceptance criteria passed")).toBeTruthy();
    expect(screen.getByText(en.pending.dialog.verifyDescriptionGeneric)).toBeTruthy();
    expect(loadScope).toHaveBeenCalledWith("t1");
  });

  it("shows a load failure message", async () => {
    loadScope.mockResolvedValue({ success: false, error: "nope" });
    renderDialog();
    expect(await screen.findByText(en.pending.scope.loadFailed)).toBeTruthy();
  });

  it("routes stale results to onStale and successes to onSuccess", async () => {
    const onStale = vi.fn();
    const onSuccess = vi.fn();
    renderDialog({
      scope: { total: 0, passed: 0, requiredUnmet: 0 },
      taskTitle: "T",
      onConfirm: vi.fn().mockResolvedValue({ success: false, code: "stale" }),
      onStale,
      onSuccess,
    });
    fireEvent.click(screen.getByTestId("verify-task-confirm"));
    await waitFor(() => expect(onStale).toHaveBeenCalled());
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(loadScope).not.toHaveBeenCalled();
  });

  it("falls back to a localized error when the result has none", async () => {
    renderDialog({ scope: { total: 1, passed: 0, requiredUnmet: 1 }, onConfirm: vi.fn().mockResolvedValue({ success: false }) });
    fireEvent.click(screen.getByTestId("verify-task-confirm"));
    expect((await screen.findByRole("alert")).textContent).toBe(en.pending.actionFailed);
  });

  const scope = { total: 3, passed: 3, requiredUnmet: 0 };
  const texts = en.reviewWarnings.dialog;

  it.each([
    ["only a self-review", { success: true, applies: true, state: "self_pass_only", reviewWarning: { code: "self_pass_only", message: "" } }, texts.selfReview.title],
    ["no current PASS", { success: true, applies: true, state: "no_current_pass", reviewWarning: { code: "no_current_pass", message: "" } }, texts.noPass.title],
    ["a status that could not be loaded", { success: false }, texts.loadFailed],
  ])("warns about %s and still verifies", async (_name, status, text) => {
    loadStatus.mockResolvedValue(status);
    const onConfirm = renderDialog({ scope });
    expect(await screen.findByText(text)).toBeTruthy();
    expect(loadStatus).toHaveBeenCalledWith("task", "t1");
    fireEvent.click(screen.getByTestId("verify-task-confirm"));
    await waitFor(() => expect(onConfirm).toHaveBeenCalled());
  });

  it("shows no review box without a warning", async () => {
    renderDialog({ scope });
    expect(await screen.findByTestId("acceptance-scope")).toBeTruthy();
    expect(screen.queryByTestId("review-notice")).toBeNull();
  });

  it("holds the summary until the review status is there, with the buttons usable", async () => {
    const status = Promise.withResolvers<unknown>();
    loadStatus.mockReturnValue(status.promise);
    const onConfirm = renderDialog({ scope });
    expect(screen.getByText(en.pending.scope.loading)).toBeTruthy();
    expect(screen.queryByTestId("acceptance-scope")).toBeNull();
    fireEvent.click(screen.getByTestId("verify-task-confirm"));
    await waitFor(() => expect(onConfirm).toHaveBeenCalled());

    await act(async () => status.resolve({ success: false }));
    expect(screen.getByTestId("acceptance-scope")).toBeTruthy();
    expect(screen.getByTestId("review-notice")).toBeTruthy();
  });

  it("uses a warning the caller already has", () => {
    renderDialog({ scope, reviewNotice: "unknownAuthor" });
    expect(screen.getByText(texts.unknownAuthor.title)).toBeTruthy();
    expect(loadStatus).not.toHaveBeenCalled();
  });
});
