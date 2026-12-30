"use client";

import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type PointerEvent as ReactPointerEvent } from "react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { SceneCanvas } from "@/components/iso/scene-canvas";
import { SceneErrorBoundary } from "@/components/iso/scene-error-boundary";
import { PixelFlatScene, type FlatZoneLabels } from "@/components/pixel-flat-scene";
import { usePixelViewPreference } from "@/contexts/pixel-view-preference-context";
import { selectPixelViewMode, type PixelFallbackReason } from "@/lib/pixel-view-mode";
import { useStoredChoice } from "@/hooks/use-stored-choice";
import { PIXEL_VIEW_COARSE_POINTER_QUERY, PIXEL_VIEW_PHONE_QUERY, PIXEL_VIEW_SIZE_KEY, PIXEL_VIEW_SIZES } from "@/lib/pixel-view-size";
import { isImeComposing } from "@/lib/ime";
import { cn } from "@/lib/utils";
import { Maximize2, Minimize2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { layoutCapacity } from "@/lib/iso/layout";
import {
  assignHomeSlots,
  placeAgents,
  type PlacedAgent,
} from "@/lib/pixel-scene-layout";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ActivityLimit } from "@/lib/agent-activity";
import type { WorkspaceAgent } from "@/services/agent-activity.service";
import type { WorkspaceScope, WorkspaceScopeOptions } from "@/services/workspace-scope.service";
import { openingScope, pickerEntries, scopeFromKey, scopeKey, scopeName, scopeProjects } from "@/lib/workspace-scope";
import {
  getWorkspaceAgentsAction,
  getWorkspaceScopeOptionsAction,
} from "@/app/(dashboard)/workspace-actions";
import { isEntityChangeEvent, useDashboardEventsOptional } from "@/contexts/dashboard-event-context";
import { usePixelActivity } from "@/contexts/pixel-activity-context";

const PIXEL_RECHECK_MS = 30_000;
const EVENT_REFRESH_MS = 1_000;
// The longest wait a browser timer takes. A later time is left to the periodic recheck.
const MAX_TIMER_MS = 2 ** 31 - 1;
// How long the list of agents keeps a typed name before it starts a new search (the list library's own second).
const LIST_SEARCH_MS = 1_000;
// What the view shows: a scope, or the project that an opening still has to decide on.
type Viewing = { scope: WorkspaceScope } | { deciding: string };

// One kind of request (the roster, the list). Only its newest response counts, and `inFlight` lets a burst of events
// wait for a running request instead of discarding its response.
type Requests = { seq: number; inFlight: number };
const STALE = Symbol("stale");

/** The call's result, null when it failed, or STALE when a newer request of the same kind has started since. */
async function newest<T>(requests: Requests, call: () => Promise<T>): Promise<T | null | typeof STALE> {
  const seq = ++requests.seq;
  requests.inFlight++;
  const result = await call().catch(() => null).finally(() => {
    requests.inFlight--;
  });
  return seq === requests.seq ? result : STALE;
}

// Whether a media query matches, kept up to date. False until it is read after mount, and without `matchMedia`.
function useMediaQuery(media: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const query = window.matchMedia?.(media);
    if (!query) return undefined;
    const onChange = () => setMatches(query.matches);
    onChange();
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, [media]);
  return matches;
}

// True while the browser is phone-size: the view then always fills it, whatever size is remembered.
const usePhoneWindow = (): boolean => useMediaQuery(PIXEL_VIEW_PHONE_QUERY);

// Where the open details panel lies over the scene: beside it, or along its bottom edge in a narrow window.
type PanelSide = "right" | "bottom" | null;

// Where focus should go when the view closes: the element that had it on open, then the control that opened the
// popover or menu that element sat in. The view is opened from inside a popover that closes as the view takes focus,
// so the opener itself is usually gone by then.
function focusReturnTargets(active: Element | null): HTMLElement[] {
  if (!(active instanceof HTMLElement) || active === document.body) return [];
  const targets = [active];
  const popup = active.closest("[id][role='dialog'], [id][role='menu']");
  const owner = popup && [...document.querySelectorAll<HTMLElement>("[aria-controls]")].find((el) => el.getAttribute("aria-controls") === popup.id);
  if (owner) targets.push(owner);
  return targets;
}

type Selected = PlacedAgent & WorkspaceAgent;

// When a token limit ends, as the Agents page writes it ("in 2 hours"). The list is a little older than the clock,
// so a time that has passed reads as now, never as a time in the past.
function LimitTime({ limit, now }: { limit: ActivityLimit; now: number }) {
  const t = useTranslations("pixelCanvas");
  const format = useFormatter();
  const resetsAt = Math.max(Date.parse(limit.resetsAt), now);
  return t(`limit.${limit.state}Until`, { time: format.relativeTime(new Date(resetsAt), new Date(now)) });
}

// One selected agent's summary. The same markup serves both placements: below the scene, and in the full size panel.
function AgentDetails({ selected, now, onNavigate, className }: { selected: Selected; now: number; onNavigate: () => void; className?: string }) {
  const t = useTranslations("pixelCanvas");
  const { limit } = selected;
  const activityEntity = selected.entity ?? selected.wait?.entity;
  const entity = activityEntity ?? selected.relatedEntity;
  const base = entity?.projectUuid && `/projects/${entity.projectUuid}`;
  const entityHref = entity && base && (entity.type === "idea"
    ? `${base}/dashboard?panel=${entity.uuid}`
    : `${base}/${entity.type}s/${entity.uuid}`);
  return (
    <section aria-label={t("agentActivity")} className={cn("rounded-md border bg-card p-3 text-sm", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="break-all font-medium">{selected.name}</h3>
        <Badge variant="secondary">{limit ? t(`limit.${limit.state}`) : t(`state.${selected.activity}`)}</Badge>
        <span className="text-xs text-muted-foreground">{t(`source.${selected.source}`)}</span>
      </div>
      <p className="mt-1 wrap-anywhere text-muted-foreground">
        {limit
          ? <LimitTime limit={limit} now={now} />
          : selected.wait
            ? t(selected.wait.kind === "review" ? "waitingForReview" : `waitingOn.${selected.wait.on}`)
            : selected.reason || t(`reason.${selected.source === "reported" ? "reported" : selected.activity}`)}
      </p>
      {selected.wait && selected.reason && (
        <p className="mt-1 wrap-anywhere text-muted-foreground">{selected.reason}</p>
      )}
      {entity && entityHref && (
        <p className="mt-1 wrap-anywhere">
          {!activityEntity && <span className="me-1 text-muted-foreground">{t("relatedWork")}</span>}
          <Link
            href={entityHref}
            onClick={onNavigate}
            className="font-medium text-foreground underline underline-offset-4"
          >
            {entity.title || t(`entity.${entity.type}`)}
          </Link>
        </p>
      )}
    </section>
  );
}

interface PixelCanvasWidgetProps {
  // The page the view is opened from, read once each time it opens. From a project's page it opens on that project
  // if agents are working in it or the list cannot be loaded, and on all projects otherwise. A change while the view
  // is open (the page behind it navigating) does not move the view.
  defaultScope: WorkspaceScope;
}

// Workspace "activity" view, mounted once at the shell. A controlled Dialog opened by the
// DaemonPresenceEntry's "View activity" action (via PixelActivityContext); the scope
// dropdown picks All projects, or a group or project where agents are working.
export function PixelCanvasWidget({ defaultScope }: PixelCanvasWidgetProps) {
  const t = useTranslations("pixelCanvas");
  const { open, setOpen } = usePixelActivity();
  // An opening from a project page waits for the list that decides its scope. Once a scope is set, only the person
  // changes it: never a list refresh, and never the page changing behind the view.
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const [options, setOptions] = useState<WorkspaceScopeOptions | null>(null);
  // Every opening starts over, in the render that opens it so no earlier scope or list is ever shown. Closing
  // changes neither, so the title and the dropdown keep their text while the window closes.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setViewing(defaultScope.kind === "project" ? { deciding: defaultScope.projectUuid } : { scope: defaultScope });
      setOptions(null);
    }
  }
  // The scope being viewed, or null before the first opening and while an opening is undecided.
  const viewed = viewing && "scope" in viewing ? viewing.scope : null;
  const key = viewed && scopeKey(viewed);
  const [placed, setPlaced] = useState<Selected[]>([]);
  // Every agent the last click landed on, or the one picked in the list.
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const selectedAgents = selectedKeys.flatMap((key) => placed.find((agent) => agent.key === key) ?? []);
  const [overflowCount, setOverflowCount] = useState(0);
  const [refreshFailed, setRefreshFailed] = useState(false);
  // The clock the details read limit times against: set with every answer to a refresh, and when a limit ends.
  const [now, setNow] = useState(() => Date.now());
  // The limit times the view has already refreshed for.
  const [refreshedFor, setRefreshedFor] = useState<ReadonlySet<number>>(() => new Set());
  // Home slots persist across fetches so agents do not hop between seats.
  const homesRef = useRef<Map<string, number>>(new Map());
  // Only the newest fetch may update homes, so a late response cannot reseat agents.
  const [rosterRequests] = useState<Requests>(() => ({ seq: 0, inFlight: 0 }));
  const shownScopeRef = useRef(key);
  // The scope the seats in homesRef belong to. It outlives a close, so the same scope reopened seats agents as before.
  const seatedScopeRef = useRef(key);
  const scopeRef = useRef(viewed);
  scopeRef.current = viewed;
  const openRef = useRef(open);
  const labels = useMemo(
    () => ({
      desks: t("zoneDesks"),
      waiting: t("zoneWaiting"),
      library: t("zoneLibrary"),
      whiteboards: t("zoneWhiteboards"),
      arcade: t("zoneArcade"),
    }),
    [t],
  );
  const flatLabels = useMemo<FlatZoneLabels>(
    () => ({
      workstation: labels.desks,
      waiting: labels.waiting,
      library: labels.library,
      whiteboard: labels.whiteboards,
      arcade: labels.arcade,
    }),
    [labels],
  );
  const { flat2d } = usePixelViewPreference();
  // The first reason the iso scene could not run here. Lasts for the page session and never touches the setting.
  const [fallbackReason, setFallbackReason] = useState<PixelFallbackReason | null>(null);
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const fallBack = useCallback((reason: PixelFallbackReason, error?: unknown) => {
    // eslint-disable-next-line no-console
    if (error !== undefined) console.warn("Pixel View: isometric scene failed; showing the flat view", error);
    setFallbackReason((current) => current ?? reason);
  }, []);
  const mode = selectPixelViewMode(flat2d, fallbackReason);
  // The size last picked in this browser. Normal until it is read after mount, and when storage is blocked.
  const [size, setSize] = useStoredChoice(PIXEL_VIEW_SIZE_KEY, PIXEL_VIEW_SIZES, "normal");
  const phone = usePhoneWindow();
  // Whether the window covers the page. A phone-size browser always does, and leaves the remembered size alone.
  const full = phone || size === "full";
  const toggleSize = () => setSize(size === "full" ? "normal" : "full");
  // A finger needs larger zoom buttons than a mouse: in a phone-size window, and where the main pointer is a finger.
  const coarsePointer = useMediaQuery(PIXEL_VIEW_COARSE_POINTER_QUERY);
  const zoomLabels = useMemo(() => ({ zoomIn: t("zoomIn"), zoomOut: t("zoomOut"), wholeScene: t("wholeScene") }), [t]);
  // The scene box, which takes the zoom keys, while the isometric scene is mounted.
  const sceneBoxRef = useRef<HTMLDivElement>(null);
  // The agent the scene is asked to bring into view. A new object asks again, also for the same agent.
  const [revealRequest, setRevealRequest] = useState<{ key: string } | null>(null);
  const revealAgent = useCallback((key: string) => setRevealRequest({ key }), []);
  const inspectRef = useRef<HTMLButtonElement>(null);
  // At normal size the details sit under a scene that can fill the window, so a selection would open them out of
  // sight. Scroll the window just far enough to show them; the scene keeps its size.
  const detailsRef = useRef<HTMLDivElement>(null);
  const revealDetailsRef = useRef<string[] | null>(null);
  const selectAgents = useCallback((keys: string[]) => {
    revealDetailsRef.current = keys.length > 0 ? keys : null;
    setSelectedKeys(keys);
    // The scene moves just enough to show the first one, should it be outside the view or under the details panel.
    if (keys.length > 0) revealAgent(keys[0]);
  }, [revealAgent]);
  // Only a selection the person makes scrolls: not a refresh that drops an agent, and not a switch of size.
  // It waits for the render that shows that selection, since an earlier render's effect can run first.
  useEffect(() => {
    if (revealDetailsRef.current !== selectedKeys) return;
    revealDetailsRef.current = null;
    if (!full) detailsRef.current?.scrollIntoView?.({ block: "nearest" });
  });
  const closeDetails = () => {
    setSelectedKeys([]);
    // The close button leaves with the panel; hand focus to the control that can open it again.
    inspectRef.current?.focus();
  };
  const total = placed.length + overflowCount;
  const countText =
    overflowCount > 0
      ? t("agentCountHidden", { count: total, hidden: overflowCount })
      : t("agentCount", { count: total });

  const fetchAgents = useCallback(async () => {
    const scope = scopeRef.current;
    if (!openRef.current || !scope) return;
    const result = await newest(rosterRequests, () => getWorkspaceAgentsAction(scope));
    if (result === STALE) return;
    // Also after a failed refresh: the list stays, and its limit times must not fall behind the clock.
    setNow(Date.now());
    if (!result?.success || !result.data) {
      if (result?.accessDenied) {
        setPlaced([]);
        setSelectedKeys([]);
        setOverflowCount(0);
      }
      setRefreshFailed(true);
      return;
    }
    setRefreshFailed(false);

    const agents = result.data;
    const keys = agents.map((a) => a.key);
    // A shrinking roster keeps every remaining agent's slot: capacity never drops below the highest one in use.
    const inUse = keys.reduce((n, key) => Math.max(n, (homesRef.current.get(key) ?? -1) + 1), 0);
    const homes = assignHomeSlots(keys, homesRef.current, Math.max(layoutCapacity(new Set(keys).size), inUse));
    homesRef.current = homes;
    setPlaced(placeAgents(agents, homes));
    setSelectedKeys((prev) => prev.filter((key) => homes.has(key)));
    setOverflowCount(agents.length - homes.size);
  }, [rosterRequests]);

  const resetView = useCallback(() => {
    setRefreshFailed(false);
    setPlaced([]);
    setSelectedKeys([]);
    setOverflowCount(0);
    setRevealRequest(null);
  }, []);

  // A scope switch discards the previous scope's details, and its seats once the view shows a different scope.
  useEffect(() => {
    if (shownScopeRef.current === key) return;
    shownScopeRef.current = key;
    if (key !== null && seatedScopeRef.current !== key) {
      seatedScopeRef.current = key;
      homesRef.current = new Map();
    }
    resetView();
  }, [key, resetView]);

  // Fetch as soon as the scope is known. Heartbeat reports and expired sessions may
  // not emit project events, so keep a periodic refresh while visible.
  useEffect(() => {
    openRef.current = open;
    if (!open) {
      resetView();
      return;
    }
    // Still deciding: nothing is fetched for the project unless the view opens on it.
    if (key === null) return;
    void fetchAgents();
    const id = setInterval(fetchAgents, PIXEL_RECHECK_MS);
    return () => {
      clearInterval(id);
      rosterRequests.seq++;
    };
  }, [open, fetchAgents, key, rosterRequests, resetView]);

  // When a limit ends, its agent goes back to work. The recheck can be half a minute away, so the view refreshes
  // once at the earliest limit time in the list. Once for each time, also after the view was closed and opened
  // again: a browser clock that runs ahead gets the same time back from the server, and must not ask again and again.
  // One request serves every time that has passed by then.
  const resets = placed
    .flatMap((agent) => (agent.limit ? [Date.parse(agent.limit.resetsAt)] : []))
    .filter((at) => !Number.isNaN(at) && !refreshedFor.has(at));
  const resetsRef = useRef(resets);
  resetsRef.current = resets;
  const nextReset = resets.length > 0 ? Math.min(...resets) : null;
  useEffect(() => {
    if (!open || nextReset === null) return undefined;
    const wait = nextReset - Date.now();
    if (wait > MAX_TIMER_MS) return undefined;
    const id = setTimeout(() => {
      const at = Date.now();
      const passed = resetsRef.current.filter((reset) => reset <= at);
      setRefreshedFor((times) => new Set([...times, nextReset, ...passed]));
      setNow(at);
      void fetchAgents();
    }, Math.max(0, wait));
    return () => clearTimeout(id);
  }, [open, nextReset, fetchAgents]);

  // A list, or null for a failed load. The first one of an opening from a project page also decides its scope, once:
  // the project if it is active or the list could not be loaded, otherwise all projects. A scope already picked wins.
  const applyList = useCallback((data: WorkspaceScopeOptions | null) => {
    // A failed refresh keeps the last list.
    if (data) setOptions(data);
    setViewing((current) => (
      current && "deciding" in current ? { scope: openingScope(current.deciding, data) } : current
    ));
  }, []);

  // Only the newest list request counts, like the roster's.
  const [listRequests] = useState<Requests>(() => ({ seq: 0, inFlight: 0 }));
  // Entries must not move under the pointer: a list that arrives while the dropdown is open waits for it to close.
  const pickerOpenRef = useRef(false);
  const heldListRef = useRef<{ data: WorkspaceScopeOptions | null } | null>(null);
  const fetchList = useCallback(async () => {
    if (!openRef.current) return;
    const result = await newest(listRequests, getWorkspaceScopeOptionsAction);
    if (result === STALE) return;
    const data = result?.success && result.data ? result.data : null;
    if (pickerOpenRef.current) heldListRef.current = { data: data ?? heldListRef.current?.data ?? null };
    else applyList(data);
  }, [applyList, listRequests]);
  const onPickerOpenChange = useCallback((pickerOpen: boolean) => {
    pickerOpenRef.current = pickerOpen;
    const held = heldListRef.current;
    if (pickerOpen || !held) return;
    heldListRef.current = null;
    applyList(held.data);
  }, [applyList]);

  // Each opening loads its own list and never uses an earlier opening's. It is rechecked like the roster: agents going
  // online or offline change which projects are active without a project event.
  useEffect(() => {
    if (!open) return;
    void fetchList();
    const id = setInterval(fetchList, PIXEL_RECHECK_MS);
    return () => {
      clearInterval(id);
      listRequests.seq++;
      pickerOpenRef.current = false;
      heldListRef.current = null;
    };
  }, [open, fetchList, listRequests]);

  // Live refresh rides the shell's company-wide stream (no EventSource of its own). The roster keeps only change
  // events from the scope's projects; the list follows every project, since work starting or stopping anywhere
  // changes which ones it shows. Bursts coalesce into one fetch each.
  const dashboardEvents = useDashboardEventsOptional();
  const subscribeEvents = dashboardEvents?.subscribe;
  const openGeneration = dashboardEvents?.openGeneration;
  // Read through a ref so an options reload does not resubscribe and drop a pending refresh. The full list is
  // used, not only the active projects: the first task started in a quiet project of a group must refresh the group.
  const projectsRef = useRef<ReadonlySet<string> | null>(null);
  projectsRef.current = scopeProjects(viewed, options);
  useEffect(() => {
    if (!open || !subscribeEvents) return;
    // A fetch started while another is in flight would discard that one's response, so
    // under steady traffic wait for the running fetch instead of starving the view.
    const coalesced = (fetch: () => unknown, requests: Requests) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const schedule = () => {
        timer = setTimeout(() => {
          if (requests.inFlight > 0) return schedule();
          timer = undefined;
          void fetch();
        }, EVENT_REFRESH_MS);
      };
      return { request: () => { if (!timer) schedule(); }, cancel: () => clearTimeout(timer) };
    };
    const roster = coalesced(fetchAgents, rosterRequests);
    const list = coalesced(fetchList, listRequests);
    const unsubscribe = subscribeEvents((event) => {
      if (!isEntityChangeEvent(event)) return;
      const projects = projectsRef.current;
      // The roster first: server actions run one after another, and the scene should not wait for the list.
      if (!projects || (typeof event.projectUuid === "string" && projects.has(event.projectUuid))) roster.request();
      list.request();
    });
    return () => {
      unsubscribe();
      roster.cancel();
      list.cancel();
    };
  }, [open, subscribeEvents, fetchAgents, fetchList, rosterRequests, listRequests]);

  // A reconnect may have dropped events, so read the roster and the list again.
  const seenGenerationRef = useRef(openGeneration);
  useEffect(() => {
    if (seenGenerationRef.current === openGeneration) return;
    seenGenerationRef.current = openGeneration;
    void fetchAgents();
    void fetchList();
  }, [openGeneration, fetchAgents, fetchList]);

  // Missing while the list is loading, and when a reloaded list no longer holds the viewed scope (deleted, or access
  // lost): the dropdown then shows a plain entry for it instead of going blank.
  const name = scopeName(viewed, options);
  // Null while the opening is undecided: the window then shows no scope's name, rather than one it may not open on.
  const title = !viewed
    ? null
    : viewed.kind === "all"
      ? t("scopeAll")
      : name ?? t(viewed.kind === "group" ? "scopeGroupFallback" : "scopeProjectFallback");
  const entries = useMemo(() => pickerEntries(options, viewed), [options, viewed]);

  // The shared dialog has no trigger of its own here, so on close it would leave focus on the page body.
  const returnFocusRef = useRef<HTMLElement[]>([]);
  // A link in the details closes the view and navigates; focus then belongs to the new page.
  const closeView = () => {
    returnFocusRef.current = [];
    setOpen(false);
  };
  // The list reports only a changed value, and picking the selected agent again must bring it into view as well. So
  // the items watch for their own choice, by the same events the list selects on: the release of a mouse button, a
  // click of any other pointer, and Enter or Space. Esc closes the list and reaches none of them.
  //
  // One Space is not a choice: the list searches for a name as it is typed, and for a second after a typed character
  // a Space belongs to that name. `typedAtRef` is when the last such character came.
  const typedAtRef = useRef(-Infinity);
  const listPointerRef = useRef("touch");
  const notePointer = (event: ReactPointerEvent) => {
    listPointerRef.current = event.pointerType;
  };
  const pickAgain = (key: string) => {
    if (key === selectedKeys[0]) revealAgent(key);
  };
  const inspect = placed.length > 0 && (
    <Select value={selectedKeys[0] ?? ""} onValueChange={(next) => selectAgents([next])}>
      <SelectTrigger ref={inspectRef} aria-label={t("inspectAgent")} className="max-w-full" size="sm">
        <SelectValue placeholder={t("inspectAgent")} />
      </SelectTrigger>
      <SelectContent>
        {placed.map((agent) => (
          <SelectItem
            key={agent.key}
            value={agent.key}
            onPointerDown={notePointer}
            onPointerMove={notePointer}
            onPointerUp={(event) => {
              // The list opens with the selected item under the pointer, so the click that opens it can end on that
              // item. The list marks that release as handled and selects nothing; neither does this.
              if (!event.defaultPrevented && listPointerRef.current === "mouse") pickAgain(agent.key);
            }}
            onClick={() => {
              if (listPointerRef.current !== "mouse") pickAgain(agent.key);
            }}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              const now = performance.now();
              const typing = now - typedAtRef.current < LIST_SEARCH_MS;
              if (event.key === "Enter" || (event.key === " " && !typing)) {
                typedAtRef.current = -Infinity;
                pickAgain(agent.key);
              } else if (event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) typedAtRef.current = now;
            }}
          >
            {agent.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  const panelOpen = full && selectedAgents.length > 0;
  // How much of the scene the details panel covers, measured: on the right, or along the bottom of a narrow window,
  // where its height follows what it shows. The scene may then move until its own edge meets the panel.
  const sceneAreaRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [covered, setCovered] = useState({ right: 0, bottom: 0 });
  const coversScene = panelOpen && mode !== "flat";
  // How the panel lay when it was last measured, and whether the window was wider than tall: a device that is turned
  // changes one of the two, and the selected agent is then brought into view once more. So does a desktop window
  // that is dragged from wider to taller, or across the width at which the panel changes sides. A resize that keeps
  // both does not.
  const turnedRef = useRef<{ side: PanelSide; wide: boolean } | null>(null);
  const shownKey = selectedKeys[0];
  // The selection as one value: a refresh of the agents makes a new list of the same keys, which is no new selection.
  const selection = selectedKeys.join("\n");
  // Before the browser paints, and before the scene's next frame brings the selected agent into view. Again for each
  // selection: the panel along the bottom is as tall as what it shows.
  useLayoutEffect(() => {
    const cover = (right: number, bottom: number) => setCovered((was) => (was.right === right && was.bottom === bottom ? was : { right, bottom }));
    if (!coversScene) {
      turnedRef.current = null;
      cover(0, 0);
      return undefined;
    }
    const measure = () => {
      const panel = panelRef.current;
      const area = sceneAreaRef.current;
      if (!panel || !area) return;
      const side: PanelSide = panel.offsetWidth < area.clientWidth ? "right" : "bottom";
      cover(side === "right" ? panel.offsetWidth : 0, side === "bottom" ? panel.offsetHeight : 0);
      const wide = window.innerWidth > window.innerHeight;
      const was = turnedRef.current;
      turnedRef.current = { side, wide };
      if (was && (was.side !== side || was.wide !== wide) && shownKey !== undefined) setRevealRequest({ key: shownKey });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    if (panelRef.current) observer.observe(panelRef.current);
    if (sceneAreaRef.current) observer.observe(sceneAreaRef.current);
    return () => observer.disconnect();
  }, [coversScene, selection, shownKey]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        data-size={full ? "full" : "normal"}
        onOpenAutoFocus={(event) => {
          returnFocusRef.current = focusReturnTargets(document.activeElement);
          // The isometric scene takes the first focus instead of the scope list, so its keys work at once. The flat
          // view has no such keys, and keeps the first focus where it was.
          const box = sceneBoxRef.current;
          if (!box) return;
          event.preventDefault();
          box.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          const target = returnFocusRef.current.find((el) => el.isConnected);
          returnFocusRef.current = [];
          if (!target) return;
          event.preventDefault();
          target.focus();
        }}
        className={cn(
          // The shared close button sits a little high beside this header's controls; centre it on their row.
          "flex flex-col gap-3 p-4 [&>[data-slot=dialog-close]]:top-6",
          full
            // Every size, position and edge style of the shared dialog is overridden, so the window meets the page's edges.
            ? "inset-0 max-w-none translate-x-0 translate-y-0 overflow-hidden rounded-none border-0 sm:max-w-none"
            // The gutter is kept on both sides so the scrollbar that comes with tall details does not narrow the scene.
            : "max-h-[90dvh] w-[90vw] max-w-[1400px] overflow-y-auto [scrollbar-gutter:stable_both-edges] sm:max-w-[1400px]",
        )}
      >
        {/* Header, scene and controls. At normal size this block is never taller than the window, and only the scene
            gives up height; the details come after it, so opening them scrolls the window instead of resizing the scene. */}
        <div className={cn("flex min-h-0 flex-col gap-3", full ? "flex-1" : "max-h-[calc(90dvh-2rem-2px)] shrink-0")}>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 pe-8">
            <DialogTitle className="text-sm">
              {title && <>{title} — </>}{t("title")}
            </DialogTitle>
            <div className="flex max-w-full flex-wrap items-center gap-2">
              <Select
                value={key ?? ""}
                onValueChange={(next) => setViewing({ scope: scopeFromKey(next) })}
                onOpenChange={onPickerOpenChange}
              >
                <SelectTrigger aria-label={t("scope")} className="max-w-full" size="sm">
                  <SelectValue placeholder={t("scope")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("scopeAll")}</SelectItem>
                  {key && key !== "all" && !name && (
                    <SelectItem value={key}>{title}</SelectItem>
                  )}
                  {entries.groups.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>{t("scopeGroups")}</SelectLabel>
                      {entries.groups.map((g) => (
                        <SelectItem key={g.uuid} value={scopeKey({ kind: "group", groupUuid: g.uuid })}>{g.name}</SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                  {entries.projects.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>{t("scopeProjects")}</SelectLabel>
                      {entries.projects.map((p) => (
                        <SelectItem key={p.uuid} value={scopeKey({ kind: "project", projectUuid: p.uuid })}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                </SelectContent>
              </Select>
              {/* Full size has no row under the scene, so the agent list moves up here. */}
              {full && inspect}
              {!phone && (
                <Button type="button" variant="outline" size="sm" onClick={toggleSize}>
                  {full ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
                  {t(full ? "normalSize" : "fullSize")}
                </Button>
              )}
            </div>
          </div>
          <DialogDescription className="sr-only">
            {t("title")}
          </DialogDescription>
          {fallbackReason && !noticeDismissed && (
            <div role="status" className="flex shrink-0 items-start gap-2 rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground">
              <p className="flex-1">
                {t(`fallback.${fallbackReason}`)} <span className="text-muted-foreground">{t("fallback.settingKept")}</span>
              </p>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-6 shrink-0"
                aria-label={t("fallback.dismiss")}
                onClick={() => setNoticeDismissed(true)}
              >
                <X className="size-4" />
              </Button>
            </div>
          )}
          <div
            ref={sceneAreaRef}
            data-testid="pixel-scene-area"
            className={cn(
              "relative flex min-h-0 flex-col overflow-hidden rounded-lg border border-border",
              // The scene box inside takes the keyboard focus, but a ring on it would be cut off here: the app's usual
              // ring goes around this border instead, while the box (and not one of its buttons) has the focus.
              "has-[[data-slot=pixel-scene]:focus-visible]:border-ring has-[[data-slot=pixel-scene]:focus-visible]:ring-[3px] has-[[data-slot=pixel-scene]:focus-visible]:ring-ring/50",
              full && "flex-1",
            )}
          >
            {mode === "flat" ? (
              // Cards taller than the space scroll here. Beside an open panel they reflow, so none sits under it.
              <div className={cn("min-h-0 overflow-y-auto", full && "flex-1", panelOpen && "max-sm:pb-[45dvh] sm:pe-80")}>
                <PixelFlatScene
                  agents={placed}
                  countText={countText}
                  labels={flatLabels}
                  emptyText={t("zoneEmpty")}
                  onAgentsSelect={selectAgents}
                  selectedKeys={selectedKeys}
                />
              </div>
            ) : (
              <SceneErrorBoundary onError={(error) => fallBack("render", error)}>
                <SceneCanvas
                  agents={placed}
                  countText={countText}
                  labels={labels}
                  collapsed={!open}
                  fill={full}
                  onAgentsSelect={selectAgents}
                  selectedKeys={selectedKeys}
                  onFallback={fallBack}
                  viewKey={key}
                  covered={covered}
                  reveal={revealRequest}
                  sceneLabel={t("scene")}
                  zoomLabels={zoomLabels}
                  largeButtons={phone || coarsePointer}
                  boxRef={sceneBoxRef}
                />
              </SceneErrorBoundary>
            )}
            {panelOpen && (
              // Over the scene, not beside it: the scene keeps its size. On the right, or along the bottom of a narrow window.
              <aside
                ref={panelRef}
                aria-label={t("details")}
                className="absolute inset-x-0 bottom-0 z-10 flex max-h-[45dvh] flex-col border-t border-border bg-background shadow-lg sm:inset-y-0 sm:start-auto sm:end-0 sm:max-h-none sm:w-80 sm:border-s sm:border-t-0"
              >
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
                  <h2 className="text-sm font-medium">{t("details")}</h2>
                  <Button type="button" variant="ghost" size="icon" className="size-7" aria-label={t("closeDetails")} onClick={closeDetails}>
                    <X className="size-4" />
                  </Button>
                </div>
                <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
                  {selectedAgents.map((selected) => (
                    <AgentDetails key={selected.key} selected={selected} now={now} onNavigate={closeView} className="shrink-0" />
                  ))}
                </div>
              </aside>
            )}
          </div>
          {refreshFailed && <p role="status" className="shrink-0 text-sm text-muted-foreground">{t("refreshFailed")}</p>}
          {!full && inspect && <div className="flex shrink-0">{inspect}</div>}
        </div>
        {!full && selectedAgents.length > 0 && (
          <div ref={detailsRef} className="flex shrink-0 scroll-mb-4 flex-wrap items-start gap-3">
            {selectedAgents.map((selected) => (
              <AgentDetails key={selected.key} selected={selected} now={now} onNavigate={closeView} className="min-w-52 flex-1" />
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
