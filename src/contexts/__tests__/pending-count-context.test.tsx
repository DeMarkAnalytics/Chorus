// @vitest-environment jsdom
// Sidebar Pending badge: count from GET /api/pending, hidden at zero, refreshed
// on the notification SSE event (add-pending-actions-view D10), and throttled
// on idea/proposal/task/document change events (fork).

import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockAuthFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-client", () => ({ authFetch: mockAuthFetch }));

let subscriber: ((e: Record<string, unknown>) => void) | null = null;
// Stable like the real provider's memoized subscribe, so re-renders don't resubscribe.
const events = {
  subscribe: (cb: (e: Record<string, unknown>) => void) => {
    subscriber = cb;
    return () => {
      subscriber = null;
    };
  },
};
vi.mock("@/contexts/dashboard-event-context", () => ({
  STREAM_RESET_EVENT: "stream_reset",
  useDashboardEventsOptional: () => events,
}));

import { PendingCountProvider, isNotificationEvent, isPendingEntityChange, usePendingCount } from "../pending-count-context";
import { PendingNavBadge } from "@/components/pending-nav-badge";

function respond(total: number) {
  mockAuthFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { items: [], counts: { total } } }) });
}

function Generation() {
  return <span data-testid="generation">{usePendingCount().generation}</span>;
}

beforeEach(() => {
  vi.useFakeTimers();
  mockAuthFetch.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const flush = async () => {
  await act(async () => {
    await vi.runOnlyPendingTimersAsync();
  });
};

describe("PendingCountProvider + PendingNavBadge", () => {
  it("is hidden when there are no pending items", async () => {
    respond(0);
    render(<PendingCountProvider><PendingNavBadge /></PendingCountProvider>);
    await flush();
    expect(mockAuthFetch).toHaveBeenCalledWith("/api/pending");
    expect(screen.queryByTestId("pending-nav-badge")).toBeNull();
  });

  it("shows the count and refreshes on a notification event only", async () => {
    respond(2);
    render(<PendingCountProvider><PendingNavBadge /><Generation /></PendingCountProvider>);
    await flush();
    expect(screen.getByTestId("pending-nav-badge").textContent).toBe("2");

    respond(150);
    act(() => subscriber?.({ type: "execution_update" }));
    await flush();
    expect(screen.getByTestId("pending-nav-badge").textContent).toBe("2");

    act(() => subscriber?.({ type: "new_notification", action: "proposal_submitted" }));
    await flush();
    expect(screen.getByTestId("pending-nav-badge").textContent).toBe("99+");
    expect(screen.getByTestId("generation").textContent).toBe("1");
  });

  it("refreshes the badge and the list when the event stream reconnects, but not when it first opens", async () => {
    respond(0);
    render(<PendingCountProvider><PendingNavBadge /><Generation /></PendingCountProvider>);
    await flush();
    const opens = () => act(() => subscriber?.({ type: "stream_reset" }));
    opens();
    await flush();
    expect(screen.getByTestId("generation").textContent).toBe("0");
    expect(mockAuthFetch).toHaveBeenCalledTimes(1);

    // Raised while the stream was down, so no event told this page.
    respond(1);
    opens();
    await flush();
    expect(screen.getByTestId("generation").textContent).toBe("1");
    expect(screen.getByTestId("pending-nav-badge").textContent).toBe("1");
  });

  it("refreshes the badge and bumps the list generation on a proposal_submitted notification", async () => {
    respond(0);
    render(<PendingCountProvider><PendingNavBadge /><Generation /></PendingCountProvider>);
    await flush();
    expect(screen.queryByTestId("pending-nav-badge")).toBeNull();
    const fetchesBefore = mockAuthFetch.mock.calls.length;

    // The SSE payload the notification service emits for the new proposal_submitted row.
    respond(1);
    act(() => subscriber?.({ type: "new_notification", action: "proposal_submitted", entityType: "proposal", entityUuid: "prop-1", unreadCount: 1 }));
    await flush();
    expect(mockAuthFetch.mock.calls.length).toBeGreaterThan(fetchesBefore);
    expect(screen.getByTestId("pending-nav-badge").textContent).toBe("1");
    expect(screen.getByTestId("generation").textContent).toBe("1");
  });

  it("refreshes on entity changes that can close a wait without a notification, throttled", async () => {
    respond(1);
    render(<PendingCountProvider><PendingNavBadge /><Generation /></PendingCountProvider>);
    await flush();
    expect(screen.getByTestId("pending-nav-badge").textContent).toBe("1");
    const fetchesBefore = mockAuthFetch.mock.calls.length;

    // The viewer answered a task question round: the change event reaches every
    // dashboard, but the questions_answered notification goes to the agent opener.
    respond(0);
    act(() => {
      for (let i = 0; i < 5; i++) subscriber?.({ entityType: "task", entityUuid: "T-q", action: "updated", projectUuid: "p" });
    });
    await flush();
    expect(mockAuthFetch.mock.calls.length).toBe(fetchesBefore + 1);
    expect(screen.queryByTestId("pending-nav-badge")).toBeNull();
    expect(screen.getByTestId("generation").textContent).toBe("1");
  });

  it("classifies entity-change payloads that can affect pending items", () => {
    expect(isPendingEntityChange({ entityType: "task", entityUuid: "t", action: "updated" })).toBe(true);
    expect(isPendingEntityChange({ entityType: "document", entityUuid: "d", action: "updated" })).toBe(true);
    expect(isPendingEntityChange({ entityType: "project", entityUuid: "p", action: "updated" })).toBe(false);
    expect(isPendingEntityChange({ type: "presence", entityType: "task", entityUuid: "t", action: "x" })).toBe(false);
    expect(isPendingEntityChange({ type: "execution_update" })).toBe(false);
  });

  it("returns a zero fallback outside the provider", () => {
    render(<PendingNavBadge />);
    expect(screen.queryByTestId("pending-nav-badge")).toBeNull();
  });

  it("classifies notification payloads", () => {
    expect(isNotificationEvent({ unreadCount: 3 })).toBe(true);
    expect(isNotificationEvent({ type: "count_update" })).toBe(true);
    expect(isNotificationEvent({ type: "new_notification" })).toBe(true);
    expect(isNotificationEvent({ type: "presence" })).toBe(false);
  });
});
