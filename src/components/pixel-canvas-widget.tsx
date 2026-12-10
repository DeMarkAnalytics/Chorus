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
import { PixelCanvas, type PixelCanvasEffect } from "@/components/pixel-canvas";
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
import {
  getWorkspaceAgentsAction,
  getWorkspaceScopeOptionsAction,
} from "@/app/(dashboard)/workspace-actions";
import { useDashboardEventsOptional } from "@/contexts/dashboard-event-context";
import { usePixelActivity } from "@/contexts/pixel-activity-context";

const PIXEL_RECHECK_MS = 30_000;
const EVENT_REFRESH_MS = 1_000;

interface PixelCanvasWidgetProps {
  // Scope the view opens on; re-applied every time it opens.
  defaultScope: WorkspaceScope;
}

const ALL_SCOPE: WorkspaceScope = { kind: "all" };

/** The scope the view opens on: the current project when there is one, otherwise all projects. */
export function defaultWorkspaceScope(currentProjectUuid: string | null): WorkspaceScope {
  return currentProjectUuid ? { kind: "project", projectUuid: currentProjectUuid } : ALL_SCOPE;
}

const scopeKey = (scope: WorkspaceScope) =>
  scope.kind === "all" ? "all" : `${scope.kind}:${scope.kind === "group" ? scope.groupUuid : scope.projectUuid}`;

function scopeFromKey(key: string): WorkspaceScope {
  const [kind, uuid] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
  if (kind === "group") return { kind, groupUuid: uuid };
  if (kind === "project") return { kind, projectUuid: uuid };
  return ALL_SCOPE;
}

function scopeName(scope: WorkspaceScope, options: WorkspaceScopeOptions | null): string | undefined {
  if (!options || scope.kind === "all") return undefined;
  if (scope.kind === "group") return options.groups.find((g) => g.uuid === scope.groupUuid)?.name;
  return [...options.ungrouped, ...options.groups.flatMap((g) => g.projects)]
    .find((p) => p.uuid === scope.projectUuid)?.name;
}

// Project UUIDs whose events can change `scope`'s roster; null means every project.
function scopeProjects(scope: WorkspaceScope, options: WorkspaceScopeOptions | null): Set<string> | null {
  if (scope.kind === "all") return null;
  if (scope.kind === "project") return new Set([scope.projectUuid]);
  const group = options?.groups.find((g) => g.uuid === scope.groupUuid);
  return group ? new Set(group.projects.map((p) => p.uuid)) : null;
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
  const [placed, setPlaced] = useState<Array<PlacedAgent & WorkspaceAgent>>([]);
  const [selectedKey, setSelectedKey] = useState("");
  const selected = placed.find((agent) => agent.key === selectedKey);
  const activityEntity = selected?.entity ?? selected?.wait?.entity;
  const entity = activityEntity ?? selected?.relatedEntity;
  const base = entity?.projectUuid && `/projects/${entity.projectUuid}`;
  const entityHref = entity && base && (entity.type === "idea"
    ? `${base}/dashboard?panel=${entity.uuid}`
    : `${base}/${entity.type}s/${entity.uuid}`);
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
  const labels = useMemo(
    () => ({
      desks: t("zoneDesks"),
      library: t("zoneLibrary"),
      whiteboards: t("zoneWhiteboards"),
      arcade: t("zoneArcade"),
    }),
    [t],
  );
  const total = placed.length + overflowCount;
  const countText =
    overflowCount > 0
      ? t("agentCountHidden", { count: total, hidden: overflowCount })
      : t("agentCount", { count: total });
  const [effects, setEffects] = useState<PixelCanvasEffect[]>([]);

  const fetchAgents = useCallback(async () => {
    if (!openRef.current) return;
    const seq = fetchSeqRef.current + 1;
    fetchSeqRef.current = seq;
    const result = await getWorkspaceAgentsAction(scopeRef.current).catch(() => null);
    if (seq !== fetchSeqRef.current) return;
    if (!result?.success || !result.data) {
      if (result?.accessDenied) {
        setPlaced([]);
        setSelectedKey("");
        setOverflowCount(0);
      }
      setRefreshFailed(true);
      return;
    }
    setRefreshFailed(false);

    const agents = result.data;
    const homes = assignHomeSlots(agents.map((a) => a.key), homesRef.current);
    homesRef.current = homes;
    setPlaced(placeAgents(agents, homes));
    setSelectedKey((key) => homes.has(key) ? key : "");
    setOverflowCount(agents.length - homes.size);
  }, []);

  // A scope switch discards the previous scope's seats and details.
  useEffect(() => {
    if (shownScopeRef.current === key) return;
    shownScopeRef.current = key;
    homesRef.current = new Map();
    setRefreshFailed(false);
    setPlaced([]);
    setSelectedKey("");
    setOverflowCount(0);
  }, [key]);

  // Fetch immediately when opened. Heartbeat reports and expired sessions may
  // not emit project events, so keep a periodic refresh while visible.
  useEffect(() => {
    openRef.current = open;
    if (!open) {
      setPicked(null);
      setRefreshFailed(false);
      setPlaced([]);
      setSelectedKey("");
      setOverflowCount(0);
      return;
    }
    void fetchAgents();
    const id = setInterval(fetchAgents, PIXEL_RECHECK_MS);
    return () => {
      clearInterval(id);
      fetchSeqRef.current++;
    };
  }, [open, fetchAgents, key]);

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
  const projects = useMemo(() => scopeProjects(scope, options), [scope, options]);
  useEffect(() => {
    if (!open || !subscribeEvents) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeEvents((event) => {
      if (event.type === "presence" || event.type === "execution") return;
      if (
        typeof event.entityType !== "string"
        || typeof event.entityUuid !== "string"
        || typeof event.action !== "string"
      ) return;
      if (projects && !(typeof event.projectUuid === "string" && projects.has(event.projectUuid))) return;
      timer ??= setTimeout(() => {
        timer = undefined;
        void fetchAgents();
      }, EVENT_REFRESH_MS);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [open, subscribeEvents, projects, fetchAgents]);

  // A reconnect may have dropped events, so read the roster again.
  const seenGenerationRef = useRef(openGeneration);
  useEffect(() => {
    if (seenGenerationRef.current === openGeneration) return;
    seenGenerationRef.current = openGeneration;
    void fetchAgents();
  }, [openGeneration, fetchAgents]);

  const handleEffectsConsumed = useCallback(() => {
    setEffects([]);
  }, []);

  const title = scope.kind === "all"
    ? t("scopeAll")
    : scopeName(scope, options) ?? t(scope.kind === "group" ? "scopeGroupFallback" : "scopeProjectFallback");

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-4xl max-h-[90dvh] overflow-y-auto p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pe-8">
          <DialogTitle className="text-sm">
            {title} — {t("title")}
          </DialogTitle>
          <Select value={key} onValueChange={(next) => setPicked(scopeFromKey(next))}>
            <SelectTrigger aria-label={t("scope")} className="max-w-full" size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("scopeAll")}</SelectItem>
              {key !== "all" && !scopeName(scope, options) && (
                <SelectItem value={key}>{title}</SelectItem>
              )}
              {options && options.groups.length > 0 && (
                <SelectGroup>
                  <SelectLabel>{t("scopeGroups")}</SelectLabel>
                  {options.groups.map((g) => (
                    <SelectItem key={g.uuid} value={`group:${g.uuid}`}>{g.name}</SelectItem>
                  ))}
                </SelectGroup>
              )}
              {options && options.groups.length + options.ungrouped.length > 0 && (
                <SelectGroup>
                  <SelectLabel>{t("scopeProjects")}</SelectLabel>
                  {options.groups.flatMap((g) => g.projects)
                    .concat(options.ungrouped)
                    .sort((a, b) => a.name.localeCompare(b.name))
                    .map((p) => (
                      <SelectItem key={p.uuid} value={`project:${p.uuid}`}>{p.name}</SelectItem>
                    ))}
                </SelectGroup>
              )}
            </SelectContent>
          </Select>
        </div>
        <DialogDescription className="sr-only">
          {t("title")}
        </DialogDescription>
        <div className="overflow-hidden rounded-lg border border-border">
          <PixelCanvas
            agents={placed}
            projectName={title}
            countText={countText}
            labels={labels}
            collapsed={!open}
            effects={effects}
            onEffectsConsumed={handleEffectsConsumed}
            onAgentSelect={setSelectedKey}
            selectedKey={selectedKey}
          />
        </div>
        {refreshFailed && <p role="status" className="text-sm text-muted-foreground">{t("refreshFailed")}</p>}
        {placed.length > 0 && (
          <div className="flex flex-wrap items-start gap-3">
            <Select value={selectedKey} onValueChange={setSelectedKey}>
              <SelectTrigger aria-label={t("inspectAgent")} className="max-w-full" size="sm">
                <SelectValue placeholder={t("inspectAgent")} />
              </SelectTrigger>
              <SelectContent>
                {placed.map((agent) => <SelectItem key={agent.key} value={agent.key}>{agent.name}</SelectItem>)}
              </SelectContent>
            </Select>
            {selected && (
              <section aria-label={t("agentActivity")} className="min-w-52 flex-1 rounded-md border bg-card p-3 text-sm">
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
                      onClick={() => setOpen(false)}
                      className="font-medium text-foreground underline underline-offset-4"
                    >
                      {entity.title || t(`entity.${entity.type}`)}
                    </Link>
                  </p>
                )}
              </section>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
