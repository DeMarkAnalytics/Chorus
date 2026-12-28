"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { TaskBlock } from "@/lib/task-block";
import type { TaskLink } from "@/services/task.service";
import {
  Lightbulb,
  ClipboardList,
  CheckSquare,
  FileText,
  Maximize2,
  Minimize2,
  Search,
  X,
  ChevronUp,
  ChevronDown,
  SlidersHorizontal,
  Network,
  Waypoints,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { AnimatedEmptyState } from "@/components/animated-empty-state";
import { usePanelUrl } from "@/hooks/use-panel-url";
import { useIsMobile } from "@/hooks/use-mobile";
import { isImeComposing } from "@/lib/ime";
import { useRealtimeEntityTypeEvent } from "@/contexts/realtime-context";
import { buildResourceGraphChains, type ResourceGraphChains } from "@/lib/resource-graph-chains";
import { computeVisibleSet } from "@/lib/resource-graph-visible-set";
import {
  computeSearchMatches,
  expandAncestorsForMatches,
  orderMatchIdsByOutline,
} from "@/lib/resource-graph-search";
import { computeTreeLayout } from "@/lib/resource-graph-tree-layout";
import { shouldShowExpandAffordance } from "./expand-affordance";
import type {
  ResourceGraphResult,
  ResourceGraphNodeType as NodeType,
} from "@/services/resource-graph.service";
import { clientLogger } from "@/lib/logger-client";
import { IdeaDetailPanel } from "@/app/(dashboard)/projects/[uuid]/dashboard/panels/idea-detail-panel";
import { TaskDetailPanel } from "@/app/(dashboard)/projects/[uuid]/tasks/task-detail-panel";
import { DocumentPanel } from "@/app/(dashboard)/projects/[uuid]/dashboard/panels/document-panel";
import { getTaskAction } from "@/app/(dashboard)/projects/[uuid]/dashboard/panels/actions";
import type { ForceNode, ForceLink } from "./mindmap-canvas";

// The mind-map canvas paints to a DOM <canvas> and uses ResizeObserver at
// mount, so it must be client-only. Dynamic import with ssr:false keeps it out
// of the server bundle; the rest of this component (data, panels, filter) is
// SSR-safe.
const ForceGraphCanvas = dynamic(
  () => import("./mindmap-canvas").then((m) => m.ForceGraphCanvas),
  {
    ssr: false,
    loading: () => (
      <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
        …
      </div>
    ),
  },
);

// Per-type filter swatch (just a small color dot). The rich type colors
// live inside the node painter; this is purely for the filter UI. The `dark`
// hue mirrors the canvas painter's `TYPE_COLOR_DARK` (lifted for the charcoal
// surface) so the legend dot matches the card chip in both themes. Applied via
// a CSS custom property + a `.dark`-scoped rule (inline styles carry no `dark:`
// — same pattern as `.project-icon`); see the `.graph-swatch` rule in globals.css.
const FILTER_SWATCH: Record<
  NodeType,
  { color: string; darkColor: string; textColor?: string; Icon: typeof Lightbulb }
> = {
  idea: { color: "#7C4DFF", darkColor: "#9B82FF", Icon: Lightbulb },
  proposal: { color: "#2563EB", darkColor: "#5A8DEF", Icon: ClipboardList },
  task: { color: "#E8833A", darkColor: "#F0964E", textColor: "#A74F13", Icon: CheckSquare },
  document: { color: "#00897B", darkColor: "#1CA695", textColor: "#00766B", Icon: FileText },
};

// --- Component -------------------------------------------------------------

interface ResourceGraphProps {
  projectUuid: string;
  /** Resolved server-side from auth; needed by IdeaDetailPanel + TaskDetailPanel. */
  currentUserUuid: string;
}

type VisibleTypes = Record<NodeType, boolean>;
type ClosedHubs = { ideas: Set<string>; proposals: Set<string> };

const ALL_VISIBLE: VisibleTypes = {
  idea: true,
  proposal: true,
  task: true,
  document: true,
};

// Task shape needed by TaskDetailPanel — same prop contract as the host in
// dashboard/panels/idea-detail-panel.tsx (kept in sync; if that surface
// changes, this needs to track it).
interface TaskForPanel {
  uuid: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  storyPoints: number | null;
  isDeploy?: boolean;
  acceptanceCriteria?: string | null;
  acceptanceCriteriaItems?: {
    uuid: string;
    description: string;
    required: boolean;
    devStatus: string;
    devEvidence: string | null;
    status: string;
    evidence: string | null;
    sortOrder: number;
  }[];
  acceptanceStatus?: string;
  acceptanceSummary?: {
    total: number;
    required: number;
    passed: number;
    failed: number;
    pending: number;
    requiredPassed: number;
    requiredFailed: number;
    requiredPending: number;
  };
  proposalUuid: string | null;
  assignee: {
    type: string;
    uuid: string;
    name: string;
    assignedAt: string | null;
    assignedBy: { type: string; uuid: string; name: string } | null;
  } | null;
  dependsOn?: TaskLink[];
  block?: TaskBlock | null;
  dependedBy?: TaskLink[];
}

interface DocumentForPanel {
  title: string;
  type: string;
  content: string;
}

export function ResourceGraph({ projectUuid, currentUserUuid }: ResourceGraphProps) {
  const t = useTranslations();
  const router = useRouter();

  // Narrow-viewport signal. Reuses the project's existing breakpoint convention
  // — the `useIsMobile` hook matches `(max-width: 767px)`, the same boundary the
  // dashboard layout uses for its mobile chrome. The Canvas-2D mind-map renders
  // on every viewport now (the DOM outline was abandoned); this flag only drives
  // the mobile control-panel collapse (the fixed card would otherwise overlay
  // the canvas on a narrow screen).
  const isMobile = useIsMobile();

  const [graph, setGraph] = useState<ResourceGraphResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [visible, setVisible] = useState<VisibleTypes>(ALL_VISIBLE);

  // The address picks the open panel (?panel=, ?tab=), as in idea-tracker.tsx. The graph has no first
  // selection from the server, hence null.
  const basePath = `/projects/${projectUuid}/graph`;
  const {
    selectedId: urlPanelUuid,
    selectedTab: urlPanelTab,
    openPanel,
    closePanel,
  } = usePanelUrl(basePath, null);

  // State-driven panels: Task + Document panels are not URL-routed in
  // their existing hosts (see dashboard/panels/idea-detail-panel.tsx —
  // openTask / openDoc use setState there too). We mirror that here so the
  // panels behave identically to elsewhere in the app.
  const [taskSelection, setTaskSelection] = useState<{ uuid: string; data: TaskForPanel | null } | null>(null);
  const selectedTaskUuid = taskSelection?.uuid;
  const selectedTask = taskSelection?.data;
  const [taskReloadKey, setTaskReloadKey] = useState(0);
  const [selectedDoc, setSelectedDoc] = useState<DocumentForPanel | null>(null);
  const [selectedDocUuid, setSelectedDocUuid] = useState<string | null>(null);

  const [closed, setClosed] = useState<ClosedHubs>(() => ({
    ideas: new Set<string>(),
    proposals: new Set<string>(),
  }));
  const [fitRequest, setFitRequest] = useState(0);
  const [clickedNode, setClickedNode] = useState<{ id: string; panelUuid?: string } | null>(null);
  const [chainRootId, setChainRootId] = useState<string | null>(null);
  const [actionSource, setActionSource] = useState<"selection" | "search">("selection");
  const chainBarRef = useRef<HTMLDivElement>(null);
  const chainActionRef = useRef<HTMLButtonElement>(null);
  const searchClearRef = useRef<HTMLButtonElement>(null);
  const chainShortcutTarget = useRef<HTMLButtonElement | null>(null);

  // --- Node search state (Tech Design D1/D3/D5/D6) --------------------------
  // The search state lives HERE (in the parent, not the canvas) for the same
  // reason the expand state does: it is shared component state the renderer
  // reads from. `searchQuery` is the raw input; the derived match set + ordered
  // match list + current-match id are computed below (after the visible-set
  // memo, since ordering follows the layout outline order).
  const [searchQuery, setSearchQuery] = useState("");
  // Index into the OUTLINE-ORDERED match list (normalized with wrap-around on
  // read, so prev/next can freely increment/decrement past the ends).
  const [currentMatchIndex, setCurrentMatchIndex] = useState(0);
  // Debounced "center the camera on this node" signal handed to the canvas.
  // Set on query-settle (first match) and on each prev/next step; the canvas
  // reacts to a change by centering. (The canvas centering itself is wired in a
  // sibling task; here we only own + pass the signal.)
  const [centerNodeId, setCenterNodeId] = useState<string | null>(null);
  const searchCenterTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSearchFit = useRef(fitRequest);

  // Control-panel collapse (D5, q6=a). On a narrow viewport the top-right card
  // (search + type filter + expand-all) would overlay the canvas — which now
  // renders on mobile too — so it collapses to a single icon button and expands
  // on tap. Desktop always shows the full panel. Local UI state only: toggling
  // never touches searchQuery / visible / the expand sets.
  const [panelOpen, setPanelOpen] = useState(false);

  // Tracks the previous "is searching" state so the sticky-clear effect fires
  // its cursor/camera reset only on the trailing edge (search just ended), not
  // on every keystroke.
  const wasSearchingRef = useRef(false);
  const lastSearchReveal = useRef<{ query: string; visible: VisibleTypes } | null>(null);

  // Track the most recent in-flight fetch so a slower stale response can't
  // overwrite a fresher one. Each call bumps the token; only the call that
  // still owns the latest token applies its result.
  const fetchTokenRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  // Reload the aggregation payload. Reused by:
  //   - the initial / project-change fetch (full reset path)
  //   - SSE entity-change events (live reconcile path — preserves expand
  //     state + prevPositions so the layout settles incrementally)
  //
  // We do NOT clear `graph` between reloads on the reconcile path — the
  // canvas stays mounted and just swaps to the new aggregation, which the
  // layout memo then folds into the existing positions. On error we keep
  // showing the last good graph and surface the message via setError.
  const reloadGraph = useCallback(async () => {
    // Cancel the previous in-flight request before issuing a new one — the
    // server holds an open response per fetch, and a rapid burst of SSE
    // events would otherwise pile them up.
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const token = ++fetchTokenRef.current;

    try {
      const res = await fetch(`/api/projects/${projectUuid}/resource-graph`, {
        signal: ac.signal,
      });
      const json: {
        success: boolean;
        data?: ResourceGraphResult;
        error?: string;
      } = await res.json();
      if (ac.signal.aborted || token !== fetchTokenRef.current) return;
      if (!res.ok || !json.success || !json.data) {
        setError(json.error ?? t("graph.loadFailed"));
        return;
      }
      const next = json.data;
      const alive = new Set(next.nodes.map(({ uuid }) => uuid));
      setClosed((previous) => {
        const ideas = new Set([...previous.ideas].filter((id) => alive.has(id)));
        const proposals = new Set([...previous.proposals].filter((id) => alive.has(id)));
        return ideas.size === previous.ideas.size && proposals.size === previous.proposals.size
          ? previous
          : { ideas, proposals };
      });
      setError(null);
      setGraph(next);
    } catch (err) {
      if (ac.signal.aborted || token !== fetchTokenRef.current) return;
      // Surface the failure rather than silently swallowing it
      // (see feedback_no_silent_errors). On a reconcile path we keep the
      // previously-rendered graph so the user doesn't lose context — they
      // see a stale view plus the error banner.
      // eslint-disable-next-line no-console
      console.error("[resource-graph] fetch failed", err);
      setError(t("graph.loadFailed"));
    }
  }, [projectUuid, t]);

  // Initial / project-change fetch. Full reset path: clears the current
  // graph + expand state because the entire graph is foreign on a project
  // switch. The reconcile path (SSE handlers below) does NOT come through
  // here — it calls reloadGraph() directly so the closed sets survive across
  // the refetch.
  useEffect(() => {
    setError(null);
    setGraph(null);
    setClosed({ ideas: new Set(), proposals: new Set() });
    setClickedNode(null);
    setChainRootId(null);
    setActionSource("selection");
    setTaskSelection(null);
    setSelectedDoc(null);
    setSelectedDocUuid(null);
    // Reset the search session too — the whole graph is foreign on a project
    // switch, so any active query is meaningless.
    setSearchQuery("");
    setCurrentMatchIndex(0);
    setCenterNodeId(null);
    wasSearchingRef.current = false;
    lastSearchReveal.current = null;
    void reloadGraph();
    return () => {
      abortRef.current?.abort();
    };
  }, [projectUuid, reloadGraph]);

  // Live structural updates. Subscribe to the existing project SSE stream
  // for each of the four entity types the graph renders (and reuses on the
  // depends/lineage edges). On any change we re-fetch the aggregation and
  // reconcile into the current node/edge sets via the layout's
  // prevPositions seeding — surviving nodes keep their positions, new
  // nodes settle around them, removed nodes drop out, and expand state is
  // preserved (AC #1, #2, #3).
  //
  // Hook contract (verified against src/contexts/realtime-context.tsx):
  // useRealtimeEntityTypeEvent does NOT fire on mount — only on matching
  // SSE events — and is already debounced 300ms per entity type by the
  // provider itself, so a burst of e.g. task creates collapses to one
  // refetch per type. No-ops gracefully outside RealtimeProvider, which
  // matches the test-mock idiom used by IdeaTracker + ProposalKanban etc.
  //
  // We subscribe to all four types separately (rather than one omnibus
  // hook) to match the existing app idiom (see idea-tracker-list.tsx,
  // dashboard/panels/idea-detail-panel.tsx). Each fires reloadGraph;
  // because reloadGraph cancels any in-flight previous request, an idea
  // event chased by a proposal event 50ms later turns into one final
  // request.
  useRealtimeEntityTypeEvent("idea", reloadGraph);
  useRealtimeEntityTypeEvent("proposal", reloadGraph);
  // The open task panel gets its task from this host, so a change to a task reloads that one too.
  // Without it, the panel's edit form would start from the task as it was before the last save.
  const reloadTasks = useCallback(() => {
    void reloadGraph();
    setTaskReloadKey((key) => key + 1);
  }, [reloadGraph]);
  useRealtimeEntityTypeEvent("task", reloadTasks);
  useRealtimeEntityTypeEvent("document", reloadGraph);

  const toggleType = useCallback((type: NodeType) => {
    setVisible((prev) => ({ ...prev, [type]: !prev[type] }));
  }, []);

  const toggleHubExpand = useCallback((id: string, type: NodeType) => {
    const key = type === "idea" ? "ideas" : "proposals";
    setClosed((previous) => {
      const ids = new Set(previous[key]);
      if (!ids.delete(id)) ids.add(id);
      return { ...previous, [key]: ids };
    });
  }, []);

  const requestFit = useCallback(() => {
    if (searchCenterTimer.current !== null) clearTimeout(searchCenterTimer.current);
    setCenterNodeId(null);
    setFitRequest((request) => request + 1);
  }, []);

  const fullChains = useMemo(() => graph ? buildResourceGraphChains(graph) : null, [graph]);
  const chainRoot = chainRootId ? fullChains?.byId.get(chainRootId) : undefined;
  const activeChainId = chainRoot?.uuid;
  const chains = useMemo(() => {
    if (!graph || !fullChains || !activeChainId) return fullChains;
    return buildResourceGraphChains(graph, fullChains.chainOf(activeChainId), activeChainId);
  }, [activeChainId, fullChains, graph]);

  const leaveChain = useCallback(() => {
    // Reveal matches outside the old scope before fitting the full layout.
    if (fullChains && searchQuery.trim()) {
      const matches = computeSearchMatches(
        fullChains.nodes.filter(({ uuid, type }) =>
          visible[type] && (!activeChainId || !chains?.byId.has(uuid))),
        searchQuery,
      );
      if (matches?.size) setClosed((previous) => revealMatches(fullChains, matches, previous));
    }
    setChainRootId(null);
    requestFit();
  }, [activeChainId, chains, fullChains, requestFit, searchQuery, visible]);

  useEffect(() => {
    if (graph && chainRootId && !chainRoot) leaveChain();
  }, [chainRoot, chainRootId, graph, leaveChain]);

  const anyClosed = useMemo(() => {
    if (!activeChainId) return closed.ideas.size > 0 || closed.proposals.size > 0;
    return !!chains?.nodes.some(({ uuid }) => closed.ideas.has(uuid) || closed.proposals.has(uuid));
  }, [activeChainId, chains, closed]);

  const toggleAll = useCallback(() => {
    if (!chains) return;
    setClosed((previous) => {
      const ideas = new Set(previous.ideas);
      const proposals = new Set(previous.proposals);
      for (const { uuid, type } of chains.nodes) {
        const ids = type === "idea" ? ideas : type === "proposal" ? proposals : null;
        if (anyClosed) ids?.delete(uuid);
        else ids?.add(uuid);
      }
      return { ideas, proposals };
    });
    requestFit();
  }, [anyClosed, chains, requestFit]);

  const { forceNodes, forceLinks, isEmpty } = useMemo(() => {
    if (!chains) return { forceNodes: [], forceLinks: [], isEmpty: true };

    const { visibleNodeUuids, edges, childCountByHub, parentById } =
      computeVisibleSet(chains, closed.ideas, closed.proposals, visible);

    const forceNodes: ForceNode[] = chains.nodes.filter(({ uuid }) => visibleNodeUuids.has(uuid)).map((node) => {
      const { uuid, type, title, status, draftCounts } = node;
      const childCount = childCountByHub.get(uuid);
      return {
        id: uuid, type, title, status, draftCounts, childCount,
        expanded: type === "idea" ? !closed.ideas.has(uuid) : !closed.proposals.has(uuid),
        hasAffordance: shouldShowExpandAffordance(type, childCount),
        parentId: parentById.get(uuid),
      };
    });
    const forceLinks: ForceLink[] = edges.map(({ from, to, kind }) =>
      ({ source: from, target: to, kind }),
    );
    return { forceNodes, forceLinks, isEmpty: forceNodes.length === 0 };
  }, [chains, closed, visible]);
  const layout = useMemo(() => computeTreeLayout(forceNodes), [forceNodes]);

  // --- Search: match set, ordering, current-match cursor (D1/D2/D5) ---------
  //
  // Include cards inside closed hubs so a search can reveal them. Apply the
  // type filter and the current chain scope before matching on titles.
  const matchIds = useMemo<Set<string> | null>(() => {
    if (!chains) return null;
    const typeFiltered = chains.nodes.filter((n) => visible[n.type]);
    return computeSearchMatches(typeFiltered, searchQuery);
  }, [chains, searchQuery, visible]);

  // `null` = not searching (no dim, no count); a non-null Set (even empty) means
  // a search is active. Drives the sticky-clear cursor reset + the count UI.
  const isSearching = matchIds !== null;

  // Ordered match list for prev/next: pre-order DFS outline order over the
  // CURRENTLY laid-out (post-auto-expand) nodes. Once auto-expand settles every
  // match is laid out, so this equals the full match set in spatial order.
  const orderedMatchIds = useMemo<string[]>(() => {
    if (matchIds === null || matchIds.size === 0) return [];
    return orderMatchIdsByOutline(matchIds, layout.outline);
  }, [matchIds, layout]);

  const totalMatches = orderedMatchIds.length;
  // Normalize the index with wrap-around on read so prev/next can freely
  // over/under-shoot and a shrinking match set can't point out of range.
  const normalizedMatchIndex =
    totalMatches > 0
      ? ((currentMatchIndex % totalMatches) + totalMatches) % totalMatches
      : 0;
  const currentMatchId =
    totalMatches > 0 ? orderedMatchIds[normalizedMatchIndex] : null;

  // Refs so the debounced camera effect + prev/next handlers read the LATEST
  // ordered list / index without re-subscribing.
  const orderedMatchIdsRef = useRef(orderedMatchIds);
  orderedMatchIdsRef.current = orderedMatchIds;
  const currentMatchIndexRef = useRef(currentMatchIndex);
  currentMatchIndexRef.current = currentMatchIndex;

  useEffect(() => {
    if (!chains) return;
    // Only a new search or type filter can reveal closed hubs. Incoming data
    // can change the matches without cancelling a manual closure.
    const query = searchQuery.trim().toLowerCase();
    if (lastSearchReveal.current?.query === query && lastSearchReveal.current.visible === visible) return;
    lastSearchReveal.current = { query, visible };
    if (!matchIds?.size) return;
    setClosed((previous) => revealMatches(chains, matchIds, previous));
  }, [chains, matchIds, searchQuery, visible]);

  // Sticky expand on search-clear (Q3=a, D6). Search auto-expansion is add-only
  // (the effect above never removes a hub), and clearing a search now KEEPS
  // every expanded hub expanded — including ones the search opened to reveal a
  // match — so the located branch stays put instead of snapping shut. There is
  // no pre-search snapshot and no restore. On the trailing edge (search just
  // ended) we reset ONLY the pure-search cursor/camera state; the expand sets
  // are left entirely untouched, so highlight/dim/count/cursor clear while the
  // tree's expansion is preserved. (Manual collapse afterwards works normally —
  // expansion is now ordinary user-controlled state with nothing overriding it.)
  useEffect(() => {
    const was = wasSearchingRef.current;
    if (!isSearching && was) {
      setCurrentMatchIndex(0);
      setCenterNodeId(null);
    }
    wasSearchingRef.current = isSearching;
  }, [isSearching]);

  // On every query change, reset the match cursor to the first match
  // immediately (the "current" indicator should never show a stale match # for
  // a brand-new query). The CAMERA recenter is separately debounced below.
  useEffect(() => {
    setCurrentMatchIndex(0);
  }, [searchQuery]);

  // Keep the full graph's automatic centering when a result becomes current.
  // In chain view, a changing result list leaves the camera where it is.
  const searchCameraMatchId = chainRoot ? null : currentMatchId;
  useEffect(() => {
    if (activeChainId) setCenterNodeId((id) => id === currentMatchId ? id : null);
  }, [activeChainId, currentMatchId]);

  // Debounce query edits and type-filter changes so auto-expansion can settle.
  // Explicit fits cancel pending moves.
  useEffect(() => {
    const explicitFit = lastSearchFit.current !== fitRequest;
    lastSearchFit.current = fitRequest;
    if (!isSearching || explicitFit) return;
    setCenterNodeId((id) => id === searchCameraMatchId ? id : null);
    const handle = setTimeout(() => {
      searchCenterTimer.current = null;
      const list = orderedMatchIdsRef.current;
      if (list.length === 0) {
        setCenterNodeId(null);
        return;
      }
      const idx =
        ((currentMatchIndexRef.current % list.length) + list.length) %
        list.length;
      setCenterNodeId(list[idx]);
    }, 200);
    searchCenterTimer.current = handle;
    return () => {
      clearTimeout(handle);
      searchCenterTimer.current = null;
    };
  }, [searchQuery, isSearching, visible, searchCameraMatchId, fitRequest]);

  // Step the current-match cursor by ±1 with wrap-around, and signal the
  // renderers to bring the new current match into view. Reads latest via refs.
  const stepMatch = useCallback((delta: number) => {
    const list = orderedMatchIdsRef.current;
    const n = list.length;
    if (n === 0) return;
    const next = (((currentMatchIndexRef.current + delta) % n) + n) % n;
    setCurrentMatchIndex(next);
    setActionSource("search");
    setCenterNodeId(list[next]);
  }, []);

  // Clear the search (clear button / Esc / empty query all funnel here): just
  // blank the query. Expansion is STICKY (Q3=a) — the sticky-clear effect resets
  // only the match cursor/camera and leaves every expanded hub open, so the
  // located branch stays visible after clearing.
  const clearSearch = useCallback(() => {
    setSearchQuery("");
  }, []);

  // Search-box key handling, IME-guarded (project rule: route any submit/
  // clear/advance-on-key handler through isImeComposing and early-return while
  // composing, so a CJK candidate-confirming Enter/Esc doesn't hijack it):
  //   - Enter  → jump to the next match (wrap-around), like a find-in-editor
  //     box. A no-op when there are no matches (stepMatch guards on an empty
  //     list). Shift+Enter steps to the previous match for symmetry.
  //   - Escape → clear the query (ends the search session).
  const handleSearchKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (isImeComposing(e)) return;
      if (e.key === "Tab" && !e.shiftKey && currentMatchId && chainActionRef.current) {
        e.preventDefault();
        chainShortcutTarget.current = chainActionRef.current;
        chainActionRef.current.focus();
      } else if (e.key === "Enter") {
        e.preventDefault();
        stepMatch(e.shiftKey ? -1 : 1);
      } else if (e.key === "Escape") {
        e.preventDefault();
        clearSearch();
      }
    },
    [clearSearch, currentMatchId, stepMatch],
  );

  // Open the Task panel by fetching the full task by UUID. Mirrors the
  // openTask flow in dashboard/panels/idea-detail-panel.tsx: clear any
  // sibling panel first so two non-URL panels are never live at once.
  const openTask = useCallback((taskUuid: string) => {
    setSelectedDoc(null);
    setSelectedDocUuid(null);
    setTaskSelection((previous) => previous?.uuid === taskUuid
      ? previous
      : { uuid: taskUuid, data: null });
  }, []);

  // Open the Document panel directly with the props the panel expects.
  // Like task above, clear the sibling state-driven panel first.
  const openDoc = useCallback((doc: DocumentForPanel) => {
    setTaskSelection(null);
    setSelectedDoc(doc);
  }, []);

  // Whenever selectedTaskUuid is set, fetch the task once (or refetch on
  // UUID change or a status refusal). Same pattern as the host's useEffect chain — keeps
  // TaskDetailPanel's `task` prop fresh without making it the fetcher.
  useEffect(() => {
    if (!selectedTaskUuid) return;
    let cancelled = false;
    getTaskAction(selectedTaskUuid)
      .then((result) => {
        if (cancelled) return;
        if (!result.success) throw new Error(result.error);
        setTaskSelection((previous) => previous?.uuid === selectedTaskUuid
          ? { uuid: selectedTaskUuid, data: result.data }
          : previous);
      })
      .catch((error) => {
        if (cancelled) return;
        // A failed refresh can keep showing the last loaded task.
        setTaskSelection((previous) => previous?.uuid === selectedTaskUuid && !previous.data
          ? null
          : previous);
        clientLogger.error("Failed to load task for graph panel:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTaskUuid, taskReloadKey]);

  // Whenever a Document node is clicked, the panel needs full content but
  // the graph aggregation only carries { uuid, type, title }. Fetch the
  // document detail (REST /api/documents/[uuid]) when selectedDocUuid is
  // set. We store the "open" trigger as a UUID separately so the panel
  // mounts as soon as we have content.
  useEffect(() => {
    if (!selectedDocUuid) return;
    const ac = new AbortController();
    (async () => {
      try {
        const res = await fetch(`/api/documents/${selectedDocUuid}`, {
          signal: ac.signal,
        });
        const json: {
          success: boolean;
          data?: { title: string; type: string; content: string | null };
          error?: string;
        } = await res.json();
        if (ac.signal.aborted) return;
        if (!res.ok || !json.success || !json.data) {
          throw new Error(json.error ?? `Document request failed (${res.status})`);
        }
        openDoc({
          title: json.data.title,
          type: json.data.type,
          content: json.data.content ?? "",
        });
      } catch (error) {
        if (ac.signal.aborted) return;
        setSelectedDocUuid(null);
        clientLogger.error("Failed to load document for graph panel:", error);
      }
    })();
    return () => ac.abort();
  }, [selectedDocUuid, openDoc]);

  const handleNodeClick = useCallback(
    (id: string, type: NodeType, onAffordance: boolean) => {
      if (onAffordance && (type === "idea" || type === "proposal")) {
        // Click landed on the +/- button of an expandable hub — toggle its
        // children (Idea→Proposals, Proposal→Tasks+Docs) instead of opening
        // a panel. The button only renders when the hub has children.
        toggleHubExpand(id, type);
        return;
      }

      setActionSource("selection");
      switch (type) {
        case "idea": {
          // Open the IdeaDetailPanel via ?panel=<uuid>, focused on the
          // Elaboration tab — that's the AI-DLC stage an Idea node represents
          // (clarifying requirements), so it's the most useful landing tab from
          // the graph. The panel reads ?tab from the URL (idea-detail-panel
          // urlTab), and "elaboration" is always a visible tab. The
          // hasRenderedRef gate inside usePanelUrl keeps the seed from leaking.
          setClickedNode({ id, panelUuid: id });
          openPanel(id, "elaboration");
          return;
        }
        case "proposal": {
          // A Proposal has no standalone panel — its content lives on the
          // idea-tracker's Proposal tab keyed by its source Idea. The
          // aggregation already filters sourceIdeaUuids to project-local
          // ideas, so the first entry is the right project-local source.
          const ideaUuid = fullChains?.originsById.get(id)?.[0];
          if (!ideaUuid) {
            router.push(`/projects/${projectUuid}/proposals/${id}`);
            return;
          }
          setClickedNode({ id, panelUuid: ideaUuid });
          openPanel(ideaUuid, "proposal");
          return;
        }
        case "task": {
          setClickedNode({ id });
          openTask(id);
          return;
        }
        case "document": {
          setClickedNode({ id });
          // Trigger the document fetch; once content arrives the effect
          // above calls openDoc and the panel mounts.
          setTaskSelection(null);
          setSelectedDoc(null);
          setSelectedDocUuid(id);
          return;
        }
      }
    },
    [fullChains, openPanel, openTask, projectUuid, router, toggleHubExpand],
  );

  // A proposal's panel is addressed by its source idea. Keep the actual
  // clicked card when it matches the panel, or retain the idea from a new address.
  useEffect(() => {
    if (!urlPanelUuid) return;
    setClickedNode((previous) => previous?.panelUuid === urlPanelUuid
      ? previous
      : { id: urlPanelUuid, panelUuid: urlPanelUuid });
    setActionSource("selection");
  }, [projectUuid, urlPanelUuid]);

  const clickedId = clickedNode?.id;
  const selectedNodeId = clickedId && fullChains?.byId.has(clickedId) ? clickedId : urlPanelUuid;
  const actionTargetId = actionSource === "search" && currentMatchId ? currentMatchId : selectedNodeId;
  const actionTarget = chainRoot ?? (actionTargetId ? fullChains?.byId.get(actionTargetId) : undefined);

  const clearSelection = useCallback(() => {
    setClickedNode(null);
    setActionSource("search");
  }, []);

  const enterChain = useCallback((id: string) => {
    if (!fullChains) return;
    const members = fullChains.chainOf(id);
    setClosed((previous) => ({
      ideas: new Set([...previous.ideas].filter((uuid) => !members.has(uuid))),
      proposals: new Set([...previous.proposals].filter((uuid) => !members.has(uuid))),
    }));
    setChainRootId(id);
    requestFit();
  }, [fullChains, requestFit]);

  // Reset doc-trigger when the selected doc is closed (keeps re-clicking
  // the same document from being a no-op because setSelectedDocUuid === id).
  const handleCloseDocPanel = useCallback(() => {
    setSelectedDoc(null);
    setSelectedDocUuid(null);
  }, []);

  // --- Render ---

  // Side panels are rendered as fixed-position overlays at the end of the
  // component tree, so the graph canvas itself stays mounted while any panel
  // is open. The clicked node's selection ring is drawn by the canvas from
  // the `selectedId` prop (computed above as selectedNodeId).
  const panels = (
    <>
      {urlPanelUuid && (
        <IdeaDetailPanel
          key={urlPanelUuid}
          ideaUuid={urlPanelUuid}
          urlTab={urlPanelTab}
          projectUuid={projectUuid}
          currentUserUuid={currentUserUuid}
          onClose={closePanel}
          onNavigate={openPanel}
        />
      )}
      {selectedTaskUuid && selectedTask && (
        // Always "overlay" (flush-right + backdrop). The graph view has no
        // primary right-edge panel to dock beside, so "sidebyside" — which
        // offsets the panel LEFT by one panel-width to sit beside an anchoring
        // IdeaDetailPanel (the dashboard host's two-panel stack) — would leave
        // it floating mid-screen with a gap on the right. Standalone = overlay.
        <TaskDetailPanel
          task={selectedTask}
          projectUuid={projectUuid}
          currentUserUuid={currentUserUuid}
          mode="overlay"
          onStatusRefused={() => setTaskReloadKey((key) => key + 1)}
          onClose={() => setTaskSelection(null)}
        />
      )}
      {selectedDoc && (
        <DocumentPanel
          title={selectedDoc.title}
          type={selectedDoc.type}
          content={selectedDoc.content}
          mode="overlay"
          onClose={handleCloseDocPanel}
        />
      )}
    </>
  );

  if (error) {
    return (
      <div className="p-4 md:p-8">
        <Header t={t} />
        <Card className="border-border p-6 text-sm text-[#B71C1C] dark:text-[#F08078]">{error}</Card>
        {panels}
      </div>
    );
  }

  if (!graph) {
    return (
      <div className="p-4 md:p-8">
        <Header t={t} />
        <Card className="flex items-center justify-center border-border p-12 text-sm text-muted-foreground">
          {t("graph.loading")}
        </Card>
        {panels}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col p-4 md:p-8">
      <Header t={t} />

      <div className="relative flex-1 min-h-[600px] overflow-hidden rounded-[10px] border border-border bg-background">
        {isEmpty && (
          // Either the project has no entities at all, OR all four type-toggles
          // are off. Either way, the user sees the same explanation; the
          // canvas mind-map renderer + filter panel remain mounted below so
          // toggling a type back on immediately restores the view.
          <AnimatedEmptyState>
            <Card className="m-12 flex flex-col items-center justify-center border-border p-8 text-center">
              <h3 className="mb-2 text-base font-medium text-foreground">
                {t("graph.emptyTitle")}
              </h3>
              <p className="max-w-sm text-sm text-muted-foreground">{t("graph.emptyDesc")}</p>
            </Card>
          </AnimatedEmptyState>
        )}

        {/* Renderer. Hidden (but the container stays) when empty so the filter
            overlay still toggles types back on. The Canvas-2D mind-map renders
            on EVERY viewport now — the mobile vertical outline was abandoned, so
            phones use the same touch-zoomable canvas (with the one-time
            fit-to-view framing the whole tree on first load). */}
        {!isEmpty && (
          <ForceGraphCanvas
            nodes={forceNodes}
            links={forceLinks}
            layout={layout}
            fitRequest={fitRequest}
            fitBarRef={chainRoot ? chainBarRef : undefined}
            chainOf={chains?.chainOf}
            selectedId={selectedNodeId}
            dimSelection={Boolean(urlPanelUuid || selectedTaskUuid || selectedDocUuid)}
            onBackgroundClick={clearSelection}
            onNodeClick={handleNodeClick}
            matchIds={matchIds}
            currentMatchId={currentMatchId}
            centerNodeId={centerNodeId}
          />
        )}

        {/* Control panel — single top-right overlay combining node search, the
            type filter, and the expand-all/collapse-all action. Now that the
            canvas renders on mobile too, this fixed card would overlay the graph
            on a narrow viewport, so there it collapses to a single icon button
            (D5, q6=a) and expands on tap. Desktop always shows the full card. */}
        <div className="absolute right-3 top-3 z-10">
          {isMobile && !panelOpen ? (
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => setPanelOpen(true)}
              aria-label={t("graph.controls.open")}
              data-testid="graph-controls-toggle"
              className="bg-card/95 shadow-sm backdrop-blur"
            >
              <SlidersHorizontal className="h-4 w-4" />
            </Button>
          ) : (
          <Card className="w-[208px] border-border bg-card/95 p-2.5 shadow-sm backdrop-blur">
            {/* Collapse control — mobile only; desktop keeps the panel pinned. */}
            {isMobile && (
              <div className="mb-1.5 flex justify-end">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => setPanelOpen(false)}
                  aria-label={t("graph.controls.close")}
                  data-testid="graph-controls-collapse"
                  className="text-muted-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            )}
            {/* Node search (Tech Design D8). Hidden when empty — nothing to
                search. Sits above the type filter on the same control card. */}
            {!!graph.nodes.length && (
              <div className="mb-2" data-testid="graph-search">
                {/* Search input + expand-all share one row: the input takes the
                    remaining width and the expand-all / collapse-all toggle sits
                    at its right. The action carries only an icon (no inline
                    label) — a hover tooltip explains it, so the row stays short
                    and we drop the separate "Show" heading entirely. */}
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <Search
                      className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        setActionSource("search");
                      }}
                      onKeyDown={handleSearchKeyDown}
                      placeholder={t("graph.search.placeholder")}
                      aria-label={t("graph.search.placeholder")}
                      data-testid="graph-search-input"
                      className="h-8 pl-8 pr-8 text-xs"
                    />
                    {searchQuery !== "" && (
                      <Button
                        ref={searchClearRef}
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onClick={clearSearch}
                        aria-label={t("graph.search.clear")}
                        data-testid="graph-search-clear"
                        className="absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground"
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                  <TooltipProvider delayDuration={300}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={toggleAll}
                          aria-label={
                            !anyClosed
                              ? t("graph.collapseAll")
                              : t("graph.expandAll")
                          }
                          data-testid="graph-expand-toggle"
                          className="shrink-0 text-muted-foreground"
                        >
                          {!anyClosed ? (
                            <Minimize2 className="h-3.5 w-3.5" />
                          ) : (
                            <Maximize2 className="h-3.5 w-3.5" />
                          )}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="bottom">
                        {!anyClosed
                          ? t("graph.collapseAll")
                          : t("graph.expandAll")}
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                </div>

                {/* Count + prev/next + no-matches hint — only while searching. */}
                {isSearching && (
                  <div
                    className="mt-1.5 flex items-center justify-between gap-2"
                    data-testid="graph-search-nav"
                  >
                    {totalMatches > 0 ? (
                      <span
                        className="text-[11px] tabular-nums text-muted-foreground"
                        data-testid="graph-search-count"
                      >
                        {t("graph.search.count", {
                          current: normalizedMatchIndex + 1,
                          total: totalMatches,
                        })}
                      </span>
                    ) : (
                      <span
                        className="text-[11px] text-[#B07B00] dark:text-[#E0A050]"
                        data-testid="graph-search-no-matches"
                      >
                        {t("graph.search.noMatches")}
                      </span>
                    )}
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => stepMatch(-1)}
                        disabled={totalMatches === 0}
                        aria-label={t("graph.search.prev")}
                        data-testid="graph-search-prev"
                      >
                        <ChevronUp className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => stepMatch(1)}
                        disabled={totalMatches === 0}
                        aria-label={t("graph.search.next")}
                        data-testid="graph-search-next"
                      >
                        <ChevronDown className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Type filter — a 2×2 grid (was a 4-row vertical stack) so the four
                toggles read as a compact legend and halve the card's height. The
                explanatory "Show" heading row was dropped: the color swatches +
                labels are self-evident, and the expand-all action moved up onto
                the search row, so no heading is needed here. */}
            <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
              {(["idea", "proposal", "task", "document"] as NodeType[]).map((type) => {
                const id = `graph-filter-${type}`;
                return (
                  <div key={type} className="flex items-center gap-1.5">
                    <Checkbox
                      id={id}
                      checked={visible[type]}
                      onCheckedChange={() => toggleType(type)}
                    />
                    <span
                      className="graph-swatch h-2 w-2 shrink-0 rounded-full"
                      style={nodeTypeStyle(type)}
                    />
                    <Label htmlFor={id} className="cursor-pointer text-xs text-foreground">
                      {t(`graph.filters.${type}` as const)}
                    </Label>
                  </div>
                );
              })}
            </div>
          </Card>
          )}
        </div>
        {actionTarget && (
          <Card
            ref={chainBarRef}
            className="absolute right-3 bottom-3 left-15 z-10 flex flex-col gap-2 rounded-xl p-2 shadow-lg md:right-auto md:left-1/2 md:w-max md:max-w-[calc(100%-8rem)] md:-translate-x-1/2 md:flex-row md:items-center md:gap-4"
            data-testid="graph-chain-bar"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <ChainTypeIcon type={actionTarget.type} />
              <div className="min-w-0">
                <div className="text-xs text-muted-foreground">
                  {chainRoot
                    ? t("graph.chain.showingOnly")
                    : <span className="font-semibold uppercase text-[var(--swatch-text)] dark:text-[var(--swatch-dark)]" style={nodeTypeStyle(actionTarget.type)}>
                        {t(`graph.nodeType.${actionTarget.type}`)}
                      </span>}
                </div>
                <div className="line-clamp-2 break-words text-sm font-medium leading-tight text-foreground" title={actionTarget.title}>
                  {actionTarget.title}
                </div>
                {actionTarget.draftCounts && (actionTarget.draftCounts.tasks > 0 || actionTarget.draftCounts.documents > 0) && (
                  <div className="text-xs text-muted-foreground">
                    {t("graph.draftCounts", actionTarget.draftCounts)}
                  </div>
                )}
              </div>
            </div>
            <Button
              ref={chainActionRef}
              type="button"
              variant="outline"
              size="sm"
              className="min-h-9 w-full md:min-h-8 md:w-auto"
              onClick={chainRoot ? leaveChain : () => enterChain(actionTarget.uuid)}
              onBlur={() => { chainShortcutTarget.current = null; }}
              onKeyDown={(event) => {
                // Resume the normal forward order after jumping from search.
                if (event.key !== "Tab" || event.shiftKey ||
                    chainShortcutTarget.current !== event.currentTarget || !searchClearRef.current) return;
                event.preventDefault();
                searchClearRef.current.focus();
              }}
              data-testid="graph-chain-action"
            >
              {chainRoot ? <Network aria-hidden="true" /> : <Waypoints aria-hidden="true" />}
              {t(chainRoot ? "graph.chain.showAll" : "graph.chain.showOnly")}
            </Button>
          </Card>
        )}
      </div>
      {panels}
    </div>
  );
}

// --- Helpers ---------------------------------------------------------------

function revealMatches(
  chains: ResourceGraphChains,
  matches: ReadonlySet<string>,
  closed: ClosedHubs,
): ClosedHubs {
  const { ideaUuids, proposalUuids } = expandAncestorsForMatches(
    chains, matches, closed.ideas, closed.proposals,
  );
  if (!ideaUuids.size && !proposalUuids.size) return closed;
  return {
    ideas: new Set([...closed.ideas].filter((id) => !ideaUuids.has(id))),
    proposals: new Set([...closed.proposals].filter((id) => !proposalUuids.has(id))),
  };
}

function nodeTypeStyle(type: NodeType): CSSProperties {
  const { color, darkColor, textColor = color } = FILTER_SWATCH[type];
  return {
    "--swatch": color,
    "--swatch-dark": darkColor,
    "--swatch-text": textColor,
  } as CSSProperties;
}

function ChainTypeIcon({ type }: { type: NodeType }) {
  const { Icon } = FILTER_SWATCH[type];
  return (
    <span
      className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-[var(--swatch)] text-white dark:bg-[color-mix(in_srgb,var(--swatch-dark)_22%,transparent)] dark:text-[var(--swatch-dark)]"
      style={nodeTypeStyle(type)}
      aria-hidden="true"
    >
      <Icon className="size-4" />
    </span>
  );
}

function Header({ t }: { t: ReturnType<typeof useTranslations> }) {
  return (
    <div className="mb-6 flex items-center justify-between">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">{t("graph.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("graph.subtitle")}</p>
      </div>
    </div>
  );
}
