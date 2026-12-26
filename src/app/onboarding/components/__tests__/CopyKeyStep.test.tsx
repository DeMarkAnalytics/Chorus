// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../messages/en.json";
import { copyText } from "@/lib/copy-text";
import { CopyKeyStep } from "../CopyKeyStep";

vi.mock("@/lib/copy-text", () => ({ copyText: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.mocked(copyText).mockReset();
});

describe("onboarding API key copy", () => {
  it.each([
    { name: "an older failure and then a successful retry", newerSucceeds: true, newerFinishesFirst: false },
    { name: "a newer failure and then an older success", newerSucceeds: false, newerFinishesFirst: true },
    { name: "a newer success and then an older failure", newerSucceeds: true, newerFinishesFirst: true },
  ])("shows the latest click’s outcome after $name", async ({ newerSucceeds, newerFinishesFirst }) => {
    const older = Promise.withResolvers<void>();
    const newer = Promise.withResolvers<void>();
    vi.mocked(copyText).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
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

    async function finish(attempt: typeof older, succeeded: boolean) {
      await act(async () => {
        if (succeeded) attempt.resolve();
        else attempt.reject(new Error("Clipboard unavailable"));
      });
    }

    if (newerFinishesFirst) {
      await finish(newer, newerSucceeds);
      await finish(older, !newerSucceeds);
    } else {
      await finish(older, !newerSucceeds);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: en.onboarding.copyKey.copied })).not.toBeInTheDocument();
      await finish(newer, newerSucceeds);
    }

    if (newerSucceeds) {
      expect(screen.getByRole("button", { name: en.onboarding.copyKey.copied })).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    } else {
      expect(screen.getByRole("alert")).toHaveTextContent(en.common.copyFailed);
      expect(screen.queryByRole("button", { name: en.onboarding.copyKey.copied })).not.toBeInTheDocument();
    }
  });
});
