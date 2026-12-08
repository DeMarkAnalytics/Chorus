"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Tracks an element's content-box width. Returns a callback ref and the width,
 * which stays null until the first measurement (and on the server, or where
 * ResizeObserver is unavailable), so the first client render matches SSR.
 */
export function useElementWidth<T extends Element>(): [(node: T | null) => void, number | null] {
  const [node, setNode] = useState<T | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  const ref = useCallback((next: T | null) => setNode(next), []);

  useEffect(() => {
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);

  return [ref, width];
}
