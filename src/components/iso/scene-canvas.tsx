"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { CharacterProvider, DEFAULT_MANIFEST_URL, PlaceholderProvider, createAssetProvider } from "@/lib/iso/assets";
import { hitTest } from "@/lib/iso/hit";
import { PX_PER_M } from "@/lib/iso/projection";
import { buildLayout, navGridFromLayout } from "@/lib/iso/layout";
import { IsoMotion, type MotionTarget } from "@/lib/iso/motion";
import { drawFloor, drawItems, type Assets, type ZoneLabels } from "@/lib/iso/render";
import { mergeDrawables } from "@/lib/iso/depth";
import { agentItem, buildStatics, fitScene } from "@/lib/iso/scene";
import type { PlacedAgent } from "@/lib/pixel-scene-layout";

export interface SceneCanvasProps {
  agents: PlacedAgent[];
  // Top-left caption, already translated.
  countText: string;
  labels: ZoneLabels;
  collapsed?: boolean;
  // Called with every agent under the click, topmost first; never empty.
  onAgentsSelect?: (keys: string[]) => void;
  selectedKeys?: readonly string[];
}

/** One past the highest home index in use: the layout must have at least this many slots. */
export function slotsInUse(agents: readonly PlacedAgent[]): number {
  return agents.reduce((n, a) => Math.max(n, a.home + 1), 0);
}

// Character clips redraw at this rate when nothing walks; the fastest clip runs under 7 fps.
const CLIP_REDRAW_MS = 1000 / 12;

// One provider pair for the page: furniture and characters fall back to placeholder art until (and unless) the
// baked sprites and character atlases load.
let sharedAssets: { assets: Assets; characters: CharacterProvider; ready: Promise<void>; charactersReady: Promise<void> } | undefined;
function getAssets() {
  sharedAssets ??= (() => {
    // eslint-disable-next-line no-console
    const props = createAssetProvider({ manifest: { manifestUrl: DEFAULT_MANIFEST_URL, onWarn: (m) => console.debug(m) } });
    // eslint-disable-next-line no-console
    const characters = new CharacterProvider({ fallback: new PlaceholderProvider(), onWarn: (m, e) => console.warn(m, e) });
    return {
      assets: { props: props.provider, actors: characters },
      characters,
      ready: props.ready,
      charactersReady: characters.load(),
    };
  })();
  return sharedAssets;
}

const reducedMotionQuery = () => window.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => reducedMotionQuery()?.matches ?? false);
  useEffect(() => {
    const query = reducedMotionQuery();
    if (!query) return undefined;
    const onChange = () => setReduced(query.matches);
    onChange();
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, []);
  return reduced;
}

export function SceneCanvas({ agents, countText, labels, collapsed = false, onAgentsSelect, selectedKeys }: SceneCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [motion] = useState(() => new IsoMotion());
  const reducedMotion = useReducedMotion();
  const widthRef = useRef(0);
  const dirtyRef = useRef(true);
  // The floor, drawn once per layout, size, DPR and set of loaded sprites.
  const floorRef = useRef<{ key: string; bitmap: HTMLCanvasElement } | null>(null);
  const spritesVersionRef = useRef(0);
  const dprRef = useRef(1);

  // The layout depends only on these two numbers, so a roster refresh that changes neither keeps it (and any walks).
  const count = agents.length;
  const inUse = slotsInUse(agents);
  const layout = useMemo(() => buildLayout(count, inUse), [count, inUse]);
  const nav = useMemo(() => navGridFromLayout(layout), [layout]);
  const statics = useMemo(() => buildStatics(layout), [layout]);
  const roster = useMemo(() => new Map(agents.map((a) => [a.key, a])), [agents]);

  const live = useRef({ layout, statics, roster, labels, collapsed, reducedMotion, selected: new Set(selectedKeys ?? []) });
  live.current = { layout, statics, roster, labels, collapsed, reducedMotion, selected: new Set(selectedKeys ?? []) };
  const lastDrawRef = useRef(-Infinity);

  useEffect(() => {
    const targets: MotionTarget[] = [];
    for (const agent of agents) {
      const slot = layout.zones[agent.zone].slots[agent.home];
      if (slot) targets.push({ key: agent.key, tx: slot.tx, ty: slot.ty, facing: slot.facing });
    }
    motion.update(targets, nav, performance.now(), reducedMotion);
    dirtyRef.current = true;
  }, [agents, layout, nav, motion, reducedMotion]);

  useEffect(() => {
    dirtyRef.current = true;
  }, [selectedKeys, labels]);

  const sceneView = useCallback(() => fitScene(live.current.layout.bounds, widthRef.current), []);

  const draw = useCallback(
    (now: number) => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx || widthRef.current <= 0) return;
      const { assets } = getAssets();
      const { layout, statics, roster, labels, selected, reducedMotion } = live.current;
      const view = sceneView();
      const dpr = window.devicePixelRatio || 1;
      dprRef.current = dpr;
      const w = Math.round(view.width * dpr);
      const h = Math.round(view.height * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        canvas.style.height = `${view.height}px`;
      }
      const floorKey = [layout.capacity, view.width, view.height, dpr, spritesVersionRef.current].join("|");
      if (floorRef.current?.key !== floorKey) {
        const bitmap = document.createElement("canvas");
        bitmap.width = w;
        bitmap.height = h;
        const floorCtx = bitmap.getContext("2d");
        if (!floorCtx) return;
        floorCtx.scale(dpr, dpr);
        drawFloor(floorCtx, layout, view, dpr, assets);
        floorRef.current = { key: floorKey, bitmap };
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(floorRef.current.bitmap, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const poses = motion.poses(now);
      const agents = poses.map((pose) => {
        const agent = roster.get(pose.key);
        return agentItem(pose, agent?.name, 1, agent?.activity);
      });
      drawItems({ ctx, layout, labels, view, dpr, assets, order: mergeDrawables(statics, agents), selected, now: reducedMotion ? undefined : now });
      dirtyRef.current = false;
      lastDrawRef.current = now;
    },
    [sceneView, motion],
  );

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const measure = () => {
      const width = Math.floor(wrap.clientWidth);
      if (width !== widthRef.current) {
        widthRef.current = width;
        dirtyRef.current = true;
      }
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(wrap);
    let frame = 0;
    const loop = (now: number) => {
      // A window dragged to another monitor changes the DPR without a resize.
      if ((window.devicePixelRatio || 1) !== dprRef.current) dirtyRef.current = true;
      const { collapsed, reducedMotion, roster } = live.current;
      // Loaded characters play their clips, so the scene keeps redrawing at the clip rate while any agent shows.
      const clipsDue =
        !reducedMotion && roster.size > 0 && getAssets().characters.status === "ready" && now - lastDrawRef.current >= CLIP_REDRAW_MS;
      if (!collapsed && (dirtyRef.current || motion.walking || clipsDue)) draw(now);
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    void getAssets().ready.then(() => {
      spritesVersionRef.current++;
      dirtyRef.current = true;
    });
    void getAssets().charactersReady.then(() => {
      dirtyRef.current = true;
    });
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [draw, motion]);

  const hits = useCallback(
    (event: MouseEvent<HTMLCanvasElement>) => {
      const bounds = event.currentTarget.getBoundingClientRect();
      const view = sceneView();
      const sx = ((event.clientX - bounds.left) * view.width) / (bounds.width || view.width);
      const sy = ((event.clientY - bounds.top) * view.height) / (bounds.height || view.height);
      const wasWalking = motion.walking;
      const scale = view.camera.pxPerM / PX_PER_M;
      const items = motion.poses(performance.now()).map((pose) => agentItem(pose, "", scale));
      // Reading poses can finish a walk the loop has not drawn yet; repaint so the arrival pose shows.
      if (wasWalking && !motion.walking) dirtyRef.current = true;
      return hitTest(sx, sy, items, view.camera).map((item) => item.id);
    },
    [sceneView, motion],
  );

  return (
    <div ref={wrapRef} className="relative w-full">
      <canvas
        ref={canvasRef}
        className="block w-full"
        aria-hidden="true"
        data-testid="pixel-canvas"
        onClick={(event) => {
          const keys = hits(event);
          if (keys.length > 0) onAgentsSelect?.(keys);
        }}
        onMouseMove={(event) => {
          event.currentTarget.style.cursor = onAgentsSelect && hits(event).length > 0 ? "pointer" : "";
        }}
      />
      <span className="pointer-events-none absolute left-2 top-2 rounded bg-background/80 px-2 py-0.5 text-xs text-muted-foreground">
        {countText}
      </span>
    </div>
  );
}
