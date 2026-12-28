// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../messages/en.json";
import ja from "../../../messages/ja.json";
import ko from "../../../messages/ko.json";
import zh from "../../../messages/zh.json";
import { ReviewNotice } from "../review-notice";

afterEach(cleanup);

describe.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)("ReviewNotice in %s", (locale, messages) => {
  const show = (props: React.ComponentProps<typeof ReviewNotice>) => {
    const onError = vi.fn();
    render(
      <NextIntlClientProvider locale={locale} messages={messages} onError={onError}><ReviewNotice {...props} /></NextIntlClientProvider>,
    );
    expect(onError).not.toHaveBeenCalled();
    return screen.getByTestId("review-notice").textContent;
  };
  const texts = messages.reviewWarnings.dialog;

  it.each(["selfReview", "unknownAuthor", "noPass"] as const)("says %s for a task and for a proposal", (kind) => {
    expect(show({ kind, targetType: "task" })).toBe(texts[kind].title + texts[kind].task);
    cleanup();
    expect(show({ kind, targetType: "proposal" })).toBe(texts[kind].title + texts[kind].proposal);
  });

  it("says in one line that the status could not be loaded", () => {
    expect(show({ kind: "loadFailed", targetType: "task" })).toBe(texts.loadFailed);
  });
});
