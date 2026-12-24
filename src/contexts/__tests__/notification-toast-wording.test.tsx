// @vitest-environment jsdom
//
// The toast for a new notification reads its wording from the real language
// files, so a type with no entry shows up here as a raw key.

import React from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardEventProvider } from "@/contexts/dashboard-event-context";
import { NotificationProvider } from "@/contexts/notification-context";

const toast = vi.fn();
const state = vi.hoisted(() => ({ locale: "en", router: { push: vi.fn() } }));

vi.mock("@/lib/auth-client", () => ({
  authFetch: vi.fn(async () => ({
    ok: true,
    json: async () => ({ success: true, data: { unreadCount: 0 } }),
  })),
}));
vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => state.router,
}));
vi.mock("sonner", () => ({ toast: (...args: unknown[]) => toast(...args) }));
vi.mock("next-intl", async () => {
  const messages: Record<string, Record<string, unknown>> = {
    en: (await import("../../../messages/en.json")).default,
    zh: (await import("../../../messages/zh.json")).default,
    ja: (await import("../../../messages/ja.json")).default,
    ko: (await import("../../../messages/ko.json")).default,
  };
  // An unknown key comes back as the full key, as next-intl shows it on screen.
  const resolve = (fullKey: string) => {
    let node: unknown = messages[state.locale];
    for (const part of fullKey.split(".")) {
      node = node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined;
    }
    return typeof node === "string" ? node : fullKey;
  };
  const translators = new Map<string, (key: string) => string>();
  return {
    useTranslations: (namespace: string) => {
      const cacheKey = `${state.locale}:${namespace}`;
      if (!translators.has(cacheKey)) translators.set(cacheKey, (key) => resolve(`${namespace}.${key}`));
      return translators.get(cacheKey)!;
    },
  };
});

class MockEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static instances: MockEventSource[] = [];
  readyState = MockEventSource.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor(public url: string) {
    MockEventSource.instances.push(this);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  MockEventSource.instances = [];
  vi.stubGlobal("EventSource", MockEventSource);
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function toastDescriptionFor(locale: string, action: string): Promise<string> {
  state.locale = locale;
  const view = render(
    <DashboardEventProvider>
      <NotificationProvider>
        <div />
      </NotificationProvider>
    </DashboardEventProvider>,
  );
  await act(async () => Promise.resolve());
  act(() => {
    MockEventSource.instances[0].onmessage?.({
      data: JSON.stringify({
        type: "new_notification",
        unreadCount: 1,
        action,
        actorName: "Riker",
        entityTitle: "SMOKE finish",
      }),
    } as MessageEvent);
  });
  expect(toast).toHaveBeenCalledTimes(1);
  expect(toast.mock.calls[0][0]).toBe("SMOKE finish");
  view.unmount();
  return (toast.mock.calls[0][1] as { description: string }).description;
}

describe("NotificationProvider toast wording", () => {
  it.each([
    ["en", "approval_requested", "Riker · Decision requested"],
    ["en", "questions_requested", "Riker · Questions requested"],
    ["en", "questions_answered", "Riker · Questions answered"],
    ["zh", "approval_requested", "Riker · 请求你做出决定"],
    ["zh", "questions_requested", "Riker · 收到提问"],
    ["zh", "questions_answered", "Riker · 问题已回答"],
    ["ja", "approval_requested", "Riker · 判断の依頼"],
    ["ja", "questions_requested", "Riker · 質問が届きました"],
    ["ja", "questions_answered", "Riker · 質問に回答がありました"],
    ["ko", "approval_requested", "Riker · 결정 요청"],
    ["ko", "questions_requested", "Riker · 질문이 요청됨"],
    ["ko", "questions_answered", "Riker · 질문에 답변함"],
  ])("%s %s reads as wording, not a key", async (locale, action, expected) => {
    const description = await toastDescriptionFor(locale, action);
    expect(description).toBe(expected);
    expect(description).not.toContain("notifications.types");
  });
});
