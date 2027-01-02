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

/** What a save outside the Pending page calls, and what the Pending page calls next to its own reload. */
function Refreshers() {
  const { refresh, refreshAll } = usePendingCount();
  return (
    <>
      <span data-testid="refresh" onClick={refresh} />
      <span data-testid="refresh-all" onClick={refreshAll} />
    </>
  );
}

/** A reply the test delivers when it wants. */
function heldReply() {
  let finish: (total: number) => void = () => {};
  const promise = new Promise((resolve) => {
    finish = (total) => resolve({ ok: true, json: async () => ({ success: true, data: { items: [], counts: { total } } }) });
  });
  return { promise, finish };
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

  describe("when the browser tab becomes visible again", () => {
    const show = (state: "visible" | "hidden") => {
      Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
    };
    afterEach(() => {
      Reflect.deleteProperty(document, "visibilityState");
    });

    it("reads the badge number and has the list read again", async () => {
      respond(1);
      render(<PendingCountProvider><PendingNavBadge /><Generation /></PendingCountProvider>);
      await flush();
      expect(mockAuthFetch).toHaveBeenCalledTimes(1);

      // Settled elsewhere while the tab was hidden, and no event told this page.
      respond(0);
      show("visible");
      await flush();
      expect(mockAuthFetch).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId("pending-nav-badge")).toBeNull();
      expect(screen.getByTestId("generation").textContent).toBe("1");
    });

    it("reads nothing when the tab is hidden", async () => {
      respond(1);
      render(<PendingCountProvider><PendingNavBadge /><Generation /></PendingCountProvider>);
      await flush();
      show("hidden");
      await flush();
      expect(mockAuthFetch).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("generation").textContent).toBe("0");
    });
  });

  it("refreshAll reads the number and has the list read again; refresh reads the number only", async () => {
    respond(1);
    render(<PendingCountProvider><PendingNavBadge /><Generation /><Refreshers /></PendingCountProvider>);
    await flush();

    respond(2);
    act(() => screen.getByTestId("refresh").click());
    await flush();
    expect(mockAuthFetch).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("pending-nav-badge").textContent).toBe("2");
    expect(screen.getByTestId("generation").textContent).toBe("0");

    respond(3);
    act(() => screen.getByTestId("refresh-all").click());
    await flush();
    expect(mockAuthFetch).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId("pending-nav-badge").textContent).toBe("3");
    expect(screen.getByTestId("generation").textContent).toBe("1");
  });

  it("drops an older number that lands after a newer one", async () => {
    // The read on open is slow and still counts an item that is settled meanwhile.
    const old = heldReply();
    mockAuthFetch.mockReturnValueOnce(old.promise);
    render(<PendingCountProvider><PendingNavBadge /><Refreshers /></PendingCountProvider>);
    await flush();

    respond(1);
    act(() => screen.getByTestId("refresh-all").click());
    await flush();
    expect(screen.getByTestId("pending-nav-badge").textContent).toBe("1");

    await act(async () => old.finish(2));
    expect(screen.getByTestId("pending-nav-badge").textContent).toBe("1");
  });

  it("uses an older number when the newer read failed, and keeps the number when a read fails", async () => {
    const old = heldReply();
    mockAuthFetch.mockReturnValueOnce(old.promise);
    render(<PendingCountProvider><PendingNavBadge /><Refreshers /></PendingCountProvider>);
    await flush();

    mockAuthFetch.mockResolvedValue({ ok: false });
    act(() => screen.getByTestId("refresh").click());
    await flush();
    await act(async () => old.finish(2));
    expect(screen.getByTestId("pending-nav-badge").textContent).toBe("2");

    mockAuthFetch.mockRejectedValue(new Error("offline"));
    act(() => screen.getByTestId("refresh-all").click());
    await flush();
    expect(screen.getByTestId("pending-nav-badge").textContent).toBe("2");
  });

  it("gives a component outside the provider the same functions on every render", () => {
    const seen: Array<ReturnType<typeof usePendingCount>> = [];
    function Probe() {
      seen.push(usePendingCount());
      return null;
    }
    const view = render(<Probe />);
    view.rerender(<Probe />);
    expect(seen).toHaveLength(2);
    expect(seen[1].refresh).toBe(seen[0].refresh);
    expect(seen[1].refreshAll).toBe(seen[0].refreshAll);
    expect(() => seen[0].refreshAll()).not.toThrow();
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
