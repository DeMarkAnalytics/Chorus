// @vitest-environment jsdom
//
// The toast for a new notification reads its wording from the real en.json, so
// a type with no entry shows up here as a raw key. Every language is checked in
// src/i18n/__tests__/notification-type-wording.test.ts.

import React from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardEventProvider } from "@/contexts/dashboard-event-context";
import { NotificationProvider } from "@/contexts/notification-context";

const toast = vi.fn();
const router = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("@/lib/auth-client", () => ({
  authFetch: vi.fn(async () => ({
    ok: true,
    json: async () => ({ success: true, data: { unreadCount: 0 } }),
  })),
}));
vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => router,
}));
vi.mock("sonner", () => ({ toast: (...args: unknown[]) => toast(...args) }));
vi.mock("next-intl", async () => {
  const en = (await import("../../../messages/en.json")).default as Record<string, unknown>;
  // An unknown key comes back as the full key, as next-intl shows it on screen.
  const resolve = (fullKey: string) => {
    let node: unknown = en;
    for (const part of fullKey.split(".")) {
      node = node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined;
    }
    return typeof node === "string" ? node : fullKey;
  };
  // One stable function, as the real hook returns: the provider's effects depend on it.
  const t = (key: string, values: Record<string, string> = {}) => resolve(`notifications.${key}`).replace(/\{(\w+)\}/g, (_, name) => values[name]);
  return { useTranslations: () => t };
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

async function toastDescriptionFor(action: string, details?: object): Promise<string> {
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
        details,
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
    ["approval_requested", "Riker · Decision requested"],
    ["questions_requested", "Riker · Questions requested"],
    ["questions_answered", "Riker · Questions answered"],
  ])("%s reads as wording, not a key", async (action, expected) => {
    expect(await toastDescriptionFor(action)).toBe(expected);
  });

  it("names the pull request that it is about, as the list does", async () => {
    const details = { pullRequest: { repository: "acme/web", number: 7, url: null } };
    expect(await toastDescriptionFor("pull_request_ready", details)).toBe("Riker · PR #7 in acme/web can be merged.");
  });
});
