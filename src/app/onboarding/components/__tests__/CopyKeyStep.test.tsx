// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../messages/en.json";
import { copyText } from "@/lib/copy-text";
import { CopyKeyStep } from "../CopyKeyStep";

vi.mock("@/lib/copy-text", () => ({ copyText: vi.fn() }));

afterEach(cleanup);

describe("onboarding API key copy", () => {
  it("replaces the failure feedback when an overlapping copy succeeds", async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    vi.mocked(copyText).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <CopyKeyStep apiKey="test-api-key" onNext={() => {}} />
      </NextIntlClientProvider>,
    );

    const copy = screen.getByRole("button", { name: en.onboarding.copyKey.copy });
    fireEvent.click(copy);
    fireEvent.click(copy);
    expect(copyText).toHaveBeenNthCalledWith(1, "test-api-key");
    expect(copyText).toHaveBeenNthCalledWith(2, "test-api-key");

    await act(async () => { first.reject(new Error("Clipboard unavailable")); });
    expect(screen.getByRole("alert")).toHaveTextContent(en.common.copyFailed);
    expect(screen.queryByRole("button", { name: en.onboarding.copyKey.copied })).not.toBeInTheDocument();

    await act(async () => { second.resolve(); });
    expect(screen.getByRole("button", { name: en.onboarding.copyKey.copied })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
