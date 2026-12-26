"use client";

import { useLayoutEffect, useMemo, useRef } from "react";

interface ReplyOrder {
  /** Call right before a request; its number goes to `accept` when the reply is there. */
  start: () => number;
  /**
   * Whether a usable reply may be shown: no newer one was accepted for this `key`, and `key` is
   * still the one shown. Not for a failed reply, which must not block an older good one.
   */
  accept: (request: number) => boolean;
  /** Makes every running request too old, after a change that their replies cannot hold yet. */
  outdateRunning: () => void;
  /** Whether `key` is still the one shown. */
  isShown: () => boolean;
}

/**
 * Keeps an old reply from replacing a newer one in a list that reloads. `key` names the item the
 * list belongs to; each key has its own order, also while another item is shown.
 */
export function useReplyOrder(key: string): ReplyOrder {
  const shown = useRef(key);
  useLayoutEffect(() => {
    shown.current = key;
  }, [key]);
  const started = useRef(0);
  const accepted = useRef(new Map<string, number>());

  return useMemo(() => {
    const isShown = () => shown.current === key;
    return {
      start: () => ++started.current,
      accept: (request) => {
        if (request < (accepted.current.get(key) ?? 0)) return false;
        accepted.current.set(key, request);
        return isShown();
      },
      outdateRunning: () => {
        accepted.current.set(key, ++started.current);
      },
      isShown,
    };
  }, [key]);
}
