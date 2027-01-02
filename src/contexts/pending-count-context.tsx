"use client";

// The count of pending actions for the sidebar badge (openspec add-pending-actions-view D10).
// `generation` changes on every refresh event, so the Pending page reloads its list in step.
// `refresh` reads the number only. `refreshAll` also raises `generation`.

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
import { useReplyOrder } from "@/hooks/use-reply-order";

interface PendingCountValue {
  count: number;
  generation: number;
  /** Reads the number again. For the Pending page, which reloads its own list next to it. */
  refresh: () => void;
  /** Reads the number again and has the Pending page reload its list. For a save made anywhere else. */
  refreshAll: () => void;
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

  // Several reads can run at once. An older reply that lands late must not bring an old number back.
  const order = useReplyOrder("pending-count");
  const fetchCount = useCallback(async () => {
    const mine = order.start();
    try {
      const res = await authFetch("/api/pending");
      if (!res.ok) return;
      const data = await res.json();
      if (data?.success && typeof data.data?.counts?.total === "number" && order.accept(mine)) {
        setCount(data.data.counts.total);
      }
    } catch {
      // Best-effort: retried on the next notification event or visibility change.
    }
  }, [order]);

  const refreshAll = useCallback(() => {
    void fetchCount();
    setGeneration((g) => g + 1);
  }, [fetchCount]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let entityTimer: ReturnType<typeof setTimeout> | undefined;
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
      } else if (isNotificationEvent(data) || data.type === "swarm_run_changed") bump(); // A swarm plan sends no notification
      else if (isPendingEntityChange(data)) bumpForEntityChange();
    });
    // No event reaches a hidden tab for sure, so the list is read again too.
    const onVisibility = () => {
      if (document.visibilityState === "visible") refreshAll();
    };
    void fetchCount();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      unsubscribe?.();
      clearTimeout(timer);
      clearTimeout(entityTimer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [subscribe, fetchCount, refreshAll]);

  const refresh = useCallback(() => {
    void fetchCount();
  }, [fetchCount]);

  const value = useMemo(() => ({ count, generation, refresh, refreshAll }), [count, generation, refresh, refreshAll]);
  return <PendingCountContext.Provider value={value}>{children}</PendingCountContext.Provider>;
}

// One object, so a component outside the provider gets the same functions on every render.
const FALLBACK: PendingCountValue = { count: 0, generation: 0, refresh: () => {}, refreshAll: () => {} };

export function usePendingCount(): PendingCountValue {
  return useContext(PendingCountContext) ?? FALLBACK;
}
