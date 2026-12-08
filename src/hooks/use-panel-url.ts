"use client";

import { useCallback, useState } from "react";
import { useSearchParams } from "next/navigation";

/**
 * Manages browser URL for side-panel navigation using History API.
 *
 * Uses query params (?panel={id}&tab={tab}) instead of pathname segments
 * because Next.js App Router intercepts pathname changes via pushState/replaceState
 * and triggers soft navigation, which remounts components and resets state.
 * Query param changes do NOT trigger soft navigation.
 *
 * The selected panel/tab is derived from `useSearchParams()` — the App Router's
 * reactive source of truth for the query string. It updates on every navigation
 * kind: soft navigation (router.push / <Link>), browser back/forward, and direct
 * load. This is what makes an external `?panel={id}` link (notifications, search,
 * toast, agent-presence) actually open/switch the panel: those use soft navigation,
 * which changes the URL WITHOUT firing `popstate`, so a popstate-only listener
 * never saw them.
 *
 * - openPanel(id, tab?): replaceState with ?panel={id}&tab={tab}
 * - closePanel(): replaceState removing panel & tab params
 * - switchTab(tab): replaceState updating only ?tab=
 * - Preserves other query params (filters, etc.)
 *
 * `initialSelectedId` seeds the selection when the URL has no `?panel=` (path
 * routes such as /tasks/<id>, and the server prerender). It is dropped once the URL
 * carries a panel param or `closePanel` runs. A `<Suspense>` boundary above this
 * hook is required by Next.js so the rest of the route can still be statically
 * prerendered.
 *
 * Writes use `window.history.replaceState` (not router.replace): per the Next.js
 * App Router docs, this updates `useSearchParams()` reactively WITHOUT a soft
 * navigation / RSC round-trip, so the subtree is not remounted and transient
 * state (scroll, view mode) survives — preserving the query-param design above.
 */
export function usePanelUrl(basePath: string, initialSelectedId?: string | null) {
  const searchParams = useSearchParams();

  // The seed covers path routes (/tasks/<id>) and the server prerender, which have
  // no ?panel=. It holds until the URL carries a panel param or the panel closes,
  // so a removed ?panel= can never resolve back to it.
  const [seed, setSeed] = useState<string | null>(initialSelectedId ?? null);
  const [seedSource, setSeedSource] = useState(initialSelectedId ?? null);
  if (seedSource !== (initialSelectedId ?? null)) {
    // A new path route (/tasks/a -> /tasks/b) on a reused instance re-seeds.
    setSeedSource(initialSelectedId ?? null);
    setSeed(initialSelectedId ?? null);
  }
  const panelParam = searchParams.get("panel");
  if (panelParam !== null && seed !== null) setSeed(null);
  const selectedId = panelParam ?? seed;
  const selectedTab = searchParams.get("tab");

  /** Build URL with query params, preserving existing non-panel/tab params */
  const buildUrl = useCallback(
    (id: string | null, tab?: string | null) => {
      const params = new URLSearchParams(window.location.search);
      if (id) {
        params.set("panel", id);
      } else {
        params.delete("panel");
      }
      if (tab) {
        params.set("tab", tab);
      } else {
        params.delete("tab");
      }
      const search = params.toString();
      return search ? `${basePath}?${search}` : basePath;
    },
    [basePath]
  );

  const openPanel = useCallback(
    (id: string, tab?: string) => {
      window.history.replaceState(null, "", buildUrl(id, tab));
    },
    [buildUrl]
  );

  const closePanel = useCallback(() => {
    setSeed(null);
    window.history.replaceState(null, "", buildUrl(null));
  }, [buildUrl]);

  const switchTab = useCallback(
    (tab: string) => {
      if (!selectedId) return;
      window.history.replaceState(null, "", buildUrl(selectedId, tab));
    },
    [buildUrl, selectedId]
  );

  return { selectedId, selectedTab, openPanel, closePanel, switchTab };
}
