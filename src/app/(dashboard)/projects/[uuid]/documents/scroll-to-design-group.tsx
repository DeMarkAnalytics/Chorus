"use client";

import { useEffect } from "react";

// True until the first list has been drawn since the app loaded in this browser page.
let firstList = true;

/**
 * After a reload, or when the address is opened directly, scrolls to the group named in the address (`#designs-…`).
 * The dashboard draws its content only once it has loaded the user, which is after the browser has looked for the group.
 * Only the first list drawn since the app loaded does this. A later one is left alone: a move inside the app scrolls by
 * itself, and after "Retry" the reader stays where they are.
 */
export function ScrollToDesignGroup() {
  useEffect(() => {
    if (!firstList) return;
    firstList = false;
    // A group's id is plain text, so the address is compared as it is written. Decoding it would throw on a mistyped "%".
    const id = window.location.hash.slice(1);
    if (id.startsWith("designs-")) document.getElementById(id)?.scrollIntoView();
  }, []);
  return null;
}
