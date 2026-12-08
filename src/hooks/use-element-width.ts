"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Observes an element's content-box width and keeps `select(width)`, so callers re-render only
 * when the selected value changes. Null on the server and until the first measurement.
 */
export function useElementWidth<T extends Element, R>(
  select: (width: number) => R,
): [(node: T | null) => void, R | null] {
  const [node, setNode] = useState<T | null>(null);
  const [selected, setSelected] = useState<R | null>(null);
  const ref = useCallback((next: T | null) => setNode(next), []);

  useEffect(() => {
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSelected(select(entry.contentRect.width));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, select]);

  return [ref, selected];
}
