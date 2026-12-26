"use client";

import { useEffect } from "react";

// True until the first list of this browser page has been drawn.
let pageJustLoaded = true;

/**
 * Scrolls to the group named in the address (`#designs-…`) after a reload or when the address is opened directly.
 * The dashboard draws its content only once it has loaded the user, which is after the browser has looked for the group.
 * A move inside the app already scrolls by itself, and Back keeps the place the reader left, so both are left alone.
 */
export function ScrollToDesignGroup() {
  useEffect(() => {
    if (!pageJustLoaded) return;
    pageJustLoaded = false;
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (id.startsWith("designs-")) document.getElementById(id)?.scrollIntoView();
  }, []);
  return null;
}
