"use client";

import { useCallback, useState } from "react";

/**
 * Whether the element given `ref` is at least `minWidth` CSS px wide, kept current as it resizes.
 * True until the element is measured.
 */
export function useFitsWidth<T extends HTMLElement>(minWidth: number) {
  const [fits, setFits] = useState(true);
  const ref = useCallback((element: T | null) => {
    if (!element) return;
    const measure = () => {
      // A hidden element measures 0, which says nothing about the space it will have.
      if (element.clientWidth > 0) setFits(element.clientWidth >= minWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [minWidth]);
  return [ref, fits] as const;
}
