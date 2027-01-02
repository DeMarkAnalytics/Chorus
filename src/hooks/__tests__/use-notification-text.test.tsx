// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import ja from "../../../messages/ja.json";
import ko from "../../../messages/ko.json";
import zh from "../../../messages/zh.json";
import type { NotificationDetails } from "@/types/notification-details";
import { useNotificationText } from "../use-notification-text";

const MESSAGES = { en, zh, ja, ko } as Record<string, typeof en>;
const details = (over: Partial<NotificationDetails> = {}): NotificationDetails =>
  ({ pullRequest: { repository: "acme/web", number: 1234, url: "https://github.com/acme/web/pull/1234" }, ...over });

function textIn(locale: string) {
  const onError = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) =>
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} onError={onError}>{children}</NextIntlClientProvider>;
  const { result } = renderHook(() => useNotificationText(), { wrapper });
  return { textOf: result.current, onError };
}

describe("the sentence of a notification about a pull request", () => {
  it("names the pull request and what is new", () => {
    const { textOf } = textIn("en");
    expect(textOf({ action: "pull_request_ready", entityType: "idea", details: details() })).toBe("PR #1234 in acme/web can be merged.");
    expect(textOf({ action: "pull_request_too_large", entityType: "idea", details: details() })).toBe("PR #1234 in acme/web is very large.");
    expect(textOf({ action: "pull_request_needs_work", entityType: "idea", details: details({ news: ["changes_requested", "checks_failed"], failedChecks: 2 }) }))
      .toBe("PR #1234 in acme/web needs work: changes requested, 2 checks failed. No agent is assigned, so this comes to you.");
    expect(textOf({ action: "pull_request_needs_work", entityType: "task", details: details({ news: ["closed"] }) }))
      .toBe("PR #1234 in acme/web was closed without a merge. The task stays blocked.");
  });

  it("is the text of the type for an older notification, and for every other type", () => {
    const { textOf } = textIn("en");
    for (const action of ["pull_request_ready", "pull_request_needs_work", "task_assigned"] as const) {
      expect(textOf({ action, entityType: "idea" })).toBe(en.notifications.types[action]);
    }
    expect(textOf({ action: "pull_request_needs_work", details: details() })).toBe(en.notifications.types.pull_request_needs_work);
    expect(textOf({ action: "task_assigned", details: details() })).toBe(en.notifications.types.task_assigned);
  });

  it.each(Object.keys(MESSAGES))("is complete in %s", (locale) => {
    const { textOf, onError } = textIn(locale);
    const { news } = MESSAGES[locale].notifications.pullRequest;
    const all = ["changes_requested", "review", "conflict", "checks_failed", "closed"] as const;
    const texts = [
      textOf({ action: "pull_request_ready", details: details() }), textOf({ action: "pull_request_too_large", details: details() }),
      textOf({ action: "pull_request_needs_work", entityType: "task", details: details({ news: ["closed"] }) }),
      textOf({ action: "pull_request_needs_work", entityType: "idea", details: details({ news: [...all], failedChecks: 3 }) }),
    ];
    for (const text of texts) {
      expect(text).toContain("#1234");
      expect(text).toContain("acme/web");
      expect(text).not.toMatch(/[{}]|notifications\./);
    }
    for (const kind of ["changes_requested", "review", "conflict", "closed"] as const) expect(texts[3]).toContain(news[kind]);
    expect(texts[3]).toContain("3");
    expect(onError).not.toHaveBeenCalled();
  });
});
