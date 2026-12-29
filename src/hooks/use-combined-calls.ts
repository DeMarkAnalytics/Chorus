"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * Turns calls that arrive close together into one run. The first call starts a wait of `waitMs`; calls during the wait
 * add nothing, and `run` is called once when it ends. So `run` always starts after the last call it stands for, and a
 * steady stream of calls gives one run per wait, never none. A wait that is still open when the component goes is dropped.
 */
export function useCombinedCalls(run: () => void, waitMs: number): () => void {
  const runRef = useRef(run);
  useEffect(() => { runRef.current = run; });

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  return useCallback(() => {
    if (timer.current !== null) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      runRef.current();
    }, waitMs);
  }, [waitMs]);
}
