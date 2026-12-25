"use client";

// Pending-actions count for the sidebar badge (openspec add-pending-actions-view D10).
// Mounted once in the dashboard shell under DashboardEventProvider. The count is
// re-fetched from GET /api/pending whenever a notification SSE event arrives —
// resource transitions that open or close a wait already emit notifications —
// when the event stream reconnects, and when the tab becomes visible again.
// `generation` bumps on each such event so the Pending page can re-fetch its list
// in step with the badge.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { authFetch } from "@/lib/auth-client";
import { STREAM_RESET_EVENT, useDashboardEventsOptional, type DashboardEvent } from "@/contexts/dashboard-event-context";

interface PendingCountValue {
  count: number;
  generation: number;
  refresh: () => void;
}

const PendingCountContext = createContext<PendingCountValue | null>(null);

/** True for the payloads NotificationProvider treats as notification events. */
export function isNotificationEvent(data: DashboardEvent): boolean {
  return (
    typeof data.unreadCount === "number" ||
    data.type === "new_notification" ||
    data.type === "count_update"
  );
}

const PENDING_ENTITY_TYPES = new Set(["idea", "proposal", "task", "document"]);

/**
 * True for entity-change payloads that can open or close a pending item without
 * notifying this viewer, e.g. answering a task question round (the
 * questions_answered notification goes to the round opener, often an agent).
 */
export function isPendingEntityChange(data: DashboardEvent): boolean {
  return (
    data.type !== "presence" &&
    data.type !== "execution" &&
    typeof data.entityType === "string" &&
    PENDING_ENTITY_TYPES.has(data.entityType) &&
    typeof data.entityUuid === "string" &&
    typeof data.action === "string"
  );
}

/** Entity changes are frequent while agents work, so they refresh at most this often. */
export const ENTITY_CHANGE_REFRESH_MS = 3_000;

export function PendingCountProvider({ children }: { children: ReactNode }) {
  const dashboardEvents = useDashboardEventsOptional();
  const subscribe = dashboardEvents?.subscribe;
  const [count, setCount] = useState(0);
  const [generation, setGeneration] = useState(0);

  const fetchCount = useCallback(async () => {
    try {
      const res = await authFetch("/api/pending");
      if (!res.ok) return;
      const data = await res.json();
      if (data?.success && typeof data.data?.counts?.total === "number") {
        setCount(data.data.counts.total);
      }
    } catch {
      // Best-effort: retried on the next notification event or visibility change.
    }
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let entityTimer: ReturnType<typeof setTimeout> | undefined;
    const refreshAll = () => {
      void fetchCount();
      setGeneration((g) => g + 1);
    };
    const bump = () => {
      clearTimeout(timer);
      timer = setTimeout(refreshAll, 500);
    };
    // Throttle, not debounce: a steady stream of agent changes must still refresh.
    const bumpForEntityChange = () => {
      if (entityTimer !== undefined) return;
      entityTimer = setTimeout(() => {
        entityTimer = undefined;
        refreshAll();
      }, ENTITY_CHANGE_REFRESH_MS);
    };
    let streamOpened = false;
    const unsubscribe = subscribe?.((data) => {
      if (data.type === STREAM_RESET_EVENT) {
        // Not the first open: the fetch below covers that one. A later one may follow missed events.
        if (streamOpened) bump();
        streamOpened = true;
      } else if (isNotificationEvent(data)) bump();
      else if (isPendingEntityChange(data)) bumpForEntityChange();
    });
    const onVisibility = () => {
      if (document.visibilityState === "visible") void fetchCount();
    };
    void fetchCount();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      unsubscribe?.();
      clearTimeout(timer);
      clearTimeout(entityTimer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [subscribe, fetchCount]);

  const refresh = useCallback(() => {
    void fetchCount();
  }, [fetchCount]);

  const value = useMemo(() => ({ count, generation, refresh }), [count, generation, refresh]);
  return <PendingCountContext.Provider value={value}>{children}</PendingCountContext.Provider>;
}

export function usePendingCount(): PendingCountValue {
  return useContext(PendingCountContext) ?? { count: 0, generation: 0, refresh: () => {} };
}
