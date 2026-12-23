"use client";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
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
import { PIXEL_VIEW_PHONE_QUERY, PIXEL_VIEW_SIZE_KEY, PIXEL_VIEW_SIZES } from "@/lib/pixel-view-size";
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
import type { WorkspaceAgent } from "@/services/agent-activity.service";
import type { WorkspaceScope, WorkspaceScopeOptions } from "@/services/workspace-scope.service";
import { allProjects, scopeFromKey, scopeKey, scopeName, scopeProjects } from "@/lib/workspace-scope";
import {
  getWorkspaceAgentsAction,
  getWorkspaceScopeOptionsAction,
} from "@/app/(dashboard)/workspace-actions";
import { isEntityChangeEvent, useDashboardEventsOptional } from "@/contexts/dashboard-event-context";
import { usePixelActivity } from "@/contexts/pixel-activity-context";

const PIXEL_RECHECK_MS = 30_000;
const EVENT_REFRESH_MS = 1_000;

// True while the browser is phone-size: the view then always fills it, whatever size is remembered.
function usePhoneWindow(): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const query = window.matchMedia?.(PIXEL_VIEW_PHONE_QUERY);
    if (!query) return undefined;
    const onChange = () => setPhone(query.matches);
    onChange();
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, []);
  return phone;
}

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

// One selected agent's summary. The same markup serves both placements: below the scene, and in the full size panel.
function AgentDetails({ selected, onNavigate, className }: { selected: Selected; onNavigate: () => void; className?: string }) {
  const t = useTranslations("pixelCanvas");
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
        <Badge variant="secondary">{t(`state.${selected.activity}`)}</Badge>
        <span className="text-xs text-muted-foreground">{t(`source.${selected.source}`)}</span>
      </div>
      <p className="mt-1 wrap-anywhere text-muted-foreground">
        {selected.wait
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
  // Scope the view opens on; re-applied every time it opens.
  defaultScope: WorkspaceScope;
}

// Workspace "activity" view, mounted once at the shell. A controlled Dialog opened by the
// DaemonPresenceEntry's "View activity" action (via PixelActivityContext); the scope
// dropdown picks All projects, a group or a project.
export function PixelCanvasWidget({ defaultScope }: PixelCanvasWidgetProps) {
  const t = useTranslations("pixelCanvas");
  const { open, setOpen } = usePixelActivity();
  // A picked scope lasts until the view closes; then the default applies again.
  const [picked, setPicked] = useState<WorkspaceScope | null>(null);
  const current = picked ?? defaultScope;
  const key = scopeKey(current);
  // Stable per key, so a caller passing a fresh object each render does not resubscribe.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const scope = useMemo(() => current, [key]);
  const [options, setOptions] = useState<WorkspaceScopeOptions | null>(null);
  const [placed, setPlaced] = useState<Selected[]>([]);
  // Every agent the last click landed on, or the one picked in the list.
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const selectedAgents = selectedKeys.flatMap((key) => placed.find((agent) => agent.key === key) ?? []);
  const [overflowCount, setOverflowCount] = useState(0);
  const [refreshFailed, setRefreshFailed] = useState(false);
  // Home slots persist across fetches so agents do not hop between seats.
  const homesRef = useRef<Map<string, number>>(new Map());
  // Only the newest fetch may update homes, so a late response cannot reseat agents.
  const fetchSeqRef = useRef(0);
  const shownScopeRef = useRef(key);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const openRef = useRef(open);
  const inFlightRef = useRef(0);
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
  const inspectRef = useRef<HTMLButtonElement>(null);
  // At normal size the details sit under a scene that can fill the window, so a selection would open them out of
  // sight. Scroll the window just far enough to show them; the scene keeps its size.
  const detailsRef = useRef<HTMLDivElement>(null);
  const revealDetailsRef = useRef<string[] | null>(null);
  const selectAgents = useCallback((keys: string[]) => {
    revealDetailsRef.current = keys.length > 0 ? keys : null;
    setSelectedKeys(keys);
  }, []);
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
    if (!openRef.current) return;
    const seq = fetchSeqRef.current + 1;
    fetchSeqRef.current = seq;
    inFlightRef.current++;
    const result = await getWorkspaceAgentsAction(scopeRef.current).catch(() => null).finally(() => {
      inFlightRef.current--;
    });
    if (seq !== fetchSeqRef.current) return;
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
  }, []);

  const resetView = useCallback(() => {
    setRefreshFailed(false);
    setPlaced([]);
    setSelectedKeys([]);
    setOverflowCount(0);
  }, []);

  // A scope switch discards the previous scope's seats and details.
  useEffect(() => {
    if (shownScopeRef.current === key) return;
    shownScopeRef.current = key;
    homesRef.current = new Map();
    resetView();
  }, [key, resetView]);

  // Fetch immediately when opened. Heartbeat reports and expired sessions may
  // not emit project events, so keep a periodic refresh while visible.
  useEffect(() => {
    openRef.current = open;
    if (!open) {
      setPicked(null);
      resetView();
      return;
    }
    void fetchAgents();
    const id = setInterval(fetchAgents, PIXEL_RECHECK_MS);
    return () => {
      clearInterval(id);
      fetchSeqRef.current++;
    };
  }, [open, fetchAgents, key, resetView]);

  // The option list feeds the dropdown; reload it on each open so new projects appear.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void getWorkspaceScopeOptionsAction().then((result) => {
      if (!cancelled && result?.success && result.data) setOptions(result.data);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [open]);

  // Live refresh rides the shell's company-wide stream (no EventSource of its own) and
  // keeps only change events from the scope's projects. Bursts coalesce into one fetch.
  const dashboardEvents = useDashboardEventsOptional();
  const subscribeEvents = dashboardEvents?.subscribe;
  const openGeneration = dashboardEvents?.openGeneration;
  // Read through a ref so an options reload does not resubscribe and drop a pending refresh.
  const projectsRef = useRef<Set<string> | null>(null);
  projectsRef.current = scopeProjects(scope, options);
  useEffect(() => {
    if (!open || !subscribeEvents) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A fetch started while another is in flight would discard that one's response, so
    // under steady traffic wait for the running fetch instead of starving the view.
    const schedule = () => {
      timer = setTimeout(() => {
        if (inFlightRef.current > 0) return schedule();
        timer = undefined;
        void fetchAgents();
      }, EVENT_REFRESH_MS);
    };
    const unsubscribe = subscribeEvents((event) => {
      if (!isEntityChangeEvent(event)) return;
      const projects = projectsRef.current;
      if (projects && !(typeof event.projectUuid === "string" && projects.has(event.projectUuid))) return;
      if (!timer) schedule();
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [open, subscribeEvents, fetchAgents]);

  // A reconnect may have dropped events, so read the roster again.
  const seenGenerationRef = useRef(openGeneration);
  useEffect(() => {
    if (seenGenerationRef.current === openGeneration) return;
    seenGenerationRef.current = openGeneration;
    void fetchAgents();
  }, [openGeneration, fetchAgents]);

  const name = scopeName(scope, options);
  const title = scope.kind === "all"
    ? t("scopeAll")
    : name ?? t(scope.kind === "group" ? "scopeGroupFallback" : "scopeProjectFallback");
  const projectOptions = useMemo(() => (options ? allProjects(options) : []), [options]);

  // The shared dialog has no trigger of its own here, so on close it would leave focus on the page body.
  const returnFocusRef = useRef<HTMLElement[]>([]);
  // A link in the details closes the view and navigates; focus then belongs to the new page.
  const closeView = () => {
    returnFocusRef.current = [];
    setOpen(false);
  };
  const inspect = placed.length > 0 && (
    <Select value={selectedKeys[0] ?? ""} onValueChange={(next) => selectAgents([next])}>
      <SelectTrigger ref={inspectRef} aria-label={t("inspectAgent")} className="max-w-full" size="sm">
        <SelectValue placeholder={t("inspectAgent")} />
      </SelectTrigger>
      <SelectContent>
        {placed.map((agent) => <SelectItem key={agent.key} value={agent.key}>{agent.name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
  const panelOpen = full && selectedAgents.length > 0;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        data-size={full ? "full" : "normal"}
        onOpenAutoFocus={() => {
          returnFocusRef.current = focusReturnTargets(document.activeElement);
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
              {title} — {t("title")}
            </DialogTitle>
            <div className="flex max-w-full flex-wrap items-center gap-2">
              <Select value={key} onValueChange={(next) => setPicked(scopeFromKey(next))}>
                <SelectTrigger aria-label={t("scope")} className="max-w-full" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("scopeAll")}</SelectItem>
                  {key !== "all" && !name && (
                    <SelectItem value={key}>{title}</SelectItem>
                  )}
                  {options && options.groups.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>{t("scopeGroups")}</SelectLabel>
                      {options.groups.map((g) => (
                        <SelectItem key={g.uuid} value={scopeKey({ kind: "group", groupUuid: g.uuid })}>{g.name}</SelectItem>
                      ))}
                    </SelectGroup>
                  )}
                  {projectOptions.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>{t("scopeProjects")}</SelectLabel>
                      {projectOptions.map((p) => (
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
            data-testid="pixel-scene-area"
            className={cn("relative flex min-h-0 flex-col overflow-hidden rounded-lg border border-border", full && "flex-1")}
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
                />
              </SceneErrorBoundary>
            )}
            {panelOpen && (
              // Over the scene, not beside it: the scene keeps its size. On the right, or along the bottom of a narrow window.
              <aside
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
                    <AgentDetails key={selected.key} selected={selected} onNavigate={closeView} className="shrink-0" />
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
              <AgentDetails key={selected.key} selected={selected} onNavigate={closeView} className="min-w-52 flex-1" />
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
