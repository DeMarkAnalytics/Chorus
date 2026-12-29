"use client";

import { useEffect, useState } from "react";

function readVisibleViewport() {
  const viewport = typeof window === "undefined" ? undefined : window.visualViewport;
  return viewport && viewport.scale <= 1
    ? { top: viewport.offsetTop, height: viewport.height }
    : null;
}

export function useVisibleViewport() {
  const [visible, setVisible] = useState(readVisibleViewport);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;

    let frame: number | undefined;
    function scheduleUpdate() {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const next = readVisibleViewport();
        setVisible((current) =>
          current?.top === next?.top && current?.height === next?.height ? current : next
        );
      });
    }

    viewport.addEventListener("resize", scheduleUpdate);
    viewport.addEventListener("scroll", scheduleUpdate);
    scheduleUpdate();
    return () => {
      viewport.removeEventListener("resize", scheduleUpdate);
      viewport.removeEventListener("scroll", scheduleUpdate);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, []);

  return visible;
}
