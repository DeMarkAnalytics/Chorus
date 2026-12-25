"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { CharacterProvider, DEFAULT_MANIFEST_URL, PlaceholderProvider, createAssetProvider } from "@/lib/iso/assets";
import { hitTest } from "@/lib/iso/hit";
import { PX_PER_M } from "@/lib/iso/projection";
import { buildLayout, navGridFromLayout, roomCapacity } from "@/lib/iso/layout";
import { IsoMotion, type AgentPose } from "@/lib/iso/motion";
import { drawFloor, drawItems, sceneSpriteDpr, type Assets, type PlacedTag, type ZoneLabels } from "@/lib/iso/render";
import { mergeDrawables } from "@/lib/iso/depth";
import { agentItem, buildStatics, characterHeightPx, fitScene, type AgentItem, type StaticItem } from "@/lib/iso/scene";
import { sceneTargets, type BoardCrew } from "@/lib/iso/targets";
import { Waiting } from "@/lib/iso/waiting";
import type { PlacedAgent } from "@/lib/pixel-scene-layout";
import type { PixelFallbackReason } from "@/lib/pixel-view-mode";
import { cn } from "@/lib/utils";

export interface SceneCanvasProps {
  agents: PlacedAgent[];
  // Top-left caption, already translated.
  countText: string;
  labels: ZoneLabels;
  collapsed?: boolean;
  // Take all the height the parent gives (a flex column), with the scene centred in it. Otherwise the box is as tall
  // as the scene wants at its width, and gives height back when the parent has less.
  fill?: boolean;
  // Called with every agent under the click, topmost first; never empty.
  onAgentsSelect?: (keys: string[]) => void;
  selectedKeys?: readonly string[];
  // The scene cannot be drawn here: no 2D context, a baked sprite failed to load, or the draw loop threw.
  // The loop stops on "canvas" and "render"; the parent is expected to swap in the flat view.
  onFallback?: (reason: PixelFallbackReason, error?: unknown) => void;
}

/** One past the highest home index in use: the layout must have at least this many slots. */
export function slotsInUse(agents: readonly PlacedAgent[]): number {
  return agents.reduce((n, a) => Math.max(n, a.home + 1), 0);
}

// Character clips redraw at this rate when nothing walks; the fastest clip runs under 7 fps.
const CLIP_REDRAW_MS = 1000 / 12;
// Below this drawn height (CSS px) a clip's motion cannot be seen, so a still scene stops redrawing for it, and
// waiting agents stay where they are.
const CLIP_MIN_HEIGHT_PX = 20;

// What a frame drew that only changes when an agent moves or the scene changes: reused by clip-only redraws.
interface FrameCache {
  poses: string;
  statics: unknown;
  roster: unknown;
  labels: unknown;
  width: number;
  pxPerM: number;
  dpr: number;
  atlas: boolean;
  order: (StaticItem | AgentItem)[];
  tags: Map<string, PlacedTag>;
}

// Everything of a pose that moves the agent, its tag or its place in the draw order.
const poseKey = (poses: readonly AgentPose[]) =>
  poses.map((p) => `${p.key}:${p.gx}:${p.gy}:${p.gz}:${p.facing}:${p.walking}:${p.clip ?? ""}:${p.under ?? ""}:${p.sit ?? 0}`).join("|");

const deviceDpr = () => window.devicePixelRatio || 1;

// One provider pair for the page: furniture and characters fall back to placeholder art until (and unless) the
// baked sprites and character atlases load. A character atlas failure keeps the iso view (agents draw as 2D sprites);
// only prop frames count toward the flat-view fallback. Prop frames load one scale at a time: the one the scene draws at.
let sharedAssets:
  | {
      assets: Assets;
      characters: CharacterProvider;
      loadProps: (dpr: number) => Promise<number | undefined>;
      charactersReady: Promise<void>;
      failedFrames: () => readonly string[];
    }
  | undefined;
function getAssets() {
  sharedAssets ??= (() => {
    // eslint-disable-next-line no-console
    const props = createAssetProvider({ manifest: { manifestUrl: DEFAULT_MANIFEST_URL, onWarn: (m) => console.debug(m) } });
    // eslint-disable-next-line no-console
    const characters = new CharacterProvider({ fallback: new PlaceholderProvider(), onWarn: (m, e) => console.warn(m, e) });
    return {
      assets: { props: props.provider, actors: characters },
      characters,
      loadProps: props.load,
      charactersReady: characters.load(),
      failedFrames: props.failedFrames,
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

/** Test hook: forget the page's shared asset providers so the next scene loads them again. */
export function resetSceneAssetsForTests() {
  sharedAssets = undefined;
}

export function SceneCanvas({ agents, countText, labels, collapsed = false, fill = false, onAgentsSelect, selectedKeys, onFallback }: SceneCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [motion] = useState(() => new IsoMotion());
  // Where the waiting agents sit and wander. Each viewer's browser decides for itself.
  const [waiting] = useState(() => new Waiting(Math.random));
  const reducedMotion = useReducedMotion();
  const widthRef = useRef(0);
  // Height of the box the scene may use, or 0 before it is known (then the width alone sizes the scene).
  const heightRef = useRef(0);
  const dirtyRef = useRef(true);
  // The floor, drawn once per layout, size, DPR and set of loaded sprites.
  const floorRef = useRef<{ key: string; bitmap: HTMLCanvasElement } | null>(null);
  const spritesVersionRef = useRef(0);
  const dprRef = useRef(1);
  const onFallbackRef = useRef(onFallback);
  onFallbackRef.current = onFallback;
  // Name tag rectangles from the last frame drawn: clicks and hovers reuse them instead of re-placing every tag.
  const tagsRef = useRef<ReadonlyMap<string, PlacedTag>>(new Map());

  // The room the roster needs depends only on these two numbers, so a refresh that changes neither keeps it (and any
  // walks). The room drawn grows to that at once, but a smaller roster only shrinks it once nobody is left in the part
  // that goes away (see `settle`): a waiting agent can sit or stand anywhere, and a tile that stops being floor under
  // an agent would make it jump. `held` is the size the room was last drawn at.
  const count = agents.length;
  const keepCapacity = roomCapacity(count, slotsInUse(agents));
  const [held, setHeld] = useState(keepCapacity);
  const capacity = Math.max(keepCapacity, held);
  useEffect(() => {
    setHeld((was) => Math.max(was, keepCapacity));
  }, [keepCapacity]);
  const layout = useMemo(() => buildLayout(0, capacity), [capacity]);
  const keep = useMemo(() => (keepCapacity === capacity ? layout : buildLayout(0, keepCapacity)), [keepCapacity, capacity, layout]);
  const nav = useMemo(() => navGridFromLayout(layout), [layout]);
  const statics = useMemo(() => buildStatics(layout), [layout]);
  const roster = useMemo(() => new Map(agents.map((a) => [a.key, a])), [agents]);
  const waiters = useMemo(() => agents.filter((a) => a.zone === "waiting"), [agents]);
  // The library seats researchers have: a waiting agent never keeps one of those.
  const readers = useMemo(() => new Set(agents.filter((a) => a.zone === "library").map((a) => a.home)), [agents]);

  const live = useRef({ agents, waiters, readers, layout, keep, nav, statics, roster, labels, collapsed, fill, reducedMotion, selected: new Set(selectedKeys ?? []) });
  live.current = { agents, waiters, readers, layout, keep, nav, statics, roster, labels, collapsed, fill, reducedMotion, selected: new Set(selectedKeys ?? []) };
  const lastDrawRef = useRef(-Infinity);
  const frameRef = useRef<FrameCache | null>(null);
  // Who holds which spot at each whiteboard, so a roster refresh moves nobody without need.
  const crewRef = useRef<BoardCrew>(new Map());

  useEffect(() => {
    dirtyRef.current = true;
  }, [selectedKeys, labels]);

  const sceneView = useCallback(
    () => fitScene(live.current.layout.bounds, widthRef.current, live.current.layout.floors, heightRef.current > 0 ? heightRef.current : undefined),
    [],
  );

  // Lets the waiting agents arrive, get up and move on, and gives every agent its place. `always` sets the places
  // whether or not a waiting agent moved: after a new roster or layout. Then lets the room shrink once it can.
  const settle = useCallback(
    (now: number, always: boolean) => {
      const { agents, waiters, readers, layout, keep, nav, collapsed, reducedMotion } = live.current;
      // Nobody sees the agents move while the scene is collapsed, the tab hidden or the characters too small.
      const running =
        !collapsed &&
        document.visibilityState !== "hidden" &&
        widthRef.current > 0 &&
        characterHeightPx(sceneView().camera.pxPerM / PX_PER_M) >= CLIP_MIN_HEIGHT_PX;
      const moved = waiting.update({ now, running, reducedMotion, layout, keep, nav, waiting: waiters, readers, route: (key) => motion.route(key) });
      if (always || moved.changed) {
        const { targets, crew } = sceneTargets(agents, layout, crewRef.current, moved.targets);
        crewRef.current = crew;
        motion.update(targets, nav, now, reducedMotion);
        dirtyRef.current = true;
      }
      // Every seat and spot in use, the tile each agent is on and the rest of its walk are in the smaller room.
      if (layout !== keep && waiting.within(keep) && motion.within(keep.walkable)) setHeld(keep.capacity);
    },
    [motion, waiting, sceneView],
  );

  useEffect(() => {
    settle(performance.now(), true);
  }, [agents, layout, keep, nav, reducedMotion, settle]);

  // Sizes and reads the box the scene may draw in. The box's height never comes from the canvas (which is positioned
  // over it): it is the height the scene wants at this width, less whatever the parent cannot give, or all the parent
  // has when filling. So a redraw cannot change what is measured here.
  const measure = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const width = Math.floor(wrap.clientWidth);
    const { layout, fill } = live.current;
    wrap.style.height = fill ? "" : `${fitScene(layout.bounds, width, layout.floors).height}px`;
    const height = Math.floor(wrap.clientHeight);
    if (width !== widthRef.current || height !== heightRef.current) {
      widthRef.current = width;
      heightRef.current = height;
      dirtyRef.current = true;
    }
  }, []);

  // A new layout wants a new height, and a switch between filling and not changes the box, both without a resize.
  useEffect(measure, [measure, layout, fill]);

  const draw = useCallback(
    (now: number) => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx || widthRef.current <= 0) return;
      const { assets } = getAssets();
      const { layout, statics, roster, labels, selected, reducedMotion } = live.current;
      const view = sceneView();
      const dpr = deviceDpr();
      dprRef.current = dpr;
      // At least one device pixel each way: a canvas with none cannot be drawn from.
      const w = Math.max(1, Math.round(view.width * dpr));
      const h = Math.max(1, Math.round(view.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      // Set apart from the backing size: below DPR 1 a new height can round to the same number of device pixels.
      const cssHeight = `${view.height}px`;
      if (canvas.style.height !== cssHeight) canvas.style.height = cssHeight;
      // Centred in a taller box, on a whole pixel so the scene stays sharp.
      const top = `${Math.max(0, Math.floor((heightRef.current - view.height) / 2))}px`;
      if (canvas.style.top !== top) canvas.style.top = top;
      const floorKey = [layout.capacity, view.width, view.height, view.camera.pxPerM, dpr, spritesVersionRef.current].join("|");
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
      const atlas = getAssets().characters.status === "ready";
      // Depth order and tag placement cost O(agents x statics); a frame that only advances clips reuses the last ones.
      const key = poseKey(poses);
      let cache = frameRef.current;
      const reuse =
        cache !== null &&
        cache.poses === key &&
        cache.statics === statics &&
        cache.roster === roster &&
        cache.labels === labels &&
        cache.width === view.width &&
        cache.pxPerM === view.camera.pxPerM &&
        cache.dpr === dpr &&
        cache.atlas === atlas;
      const order =
        reuse && cache
          ? cache.order
          : mergeDrawables(
              statics,
              poses.map((pose) => {
                const agent = roster.get(pose.key);
                return agentItem(pose, agent?.name, 1, agent?.activity);
              }),
            );
      const tags = drawItems({ ctx, layout, labels, view, dpr, assets, order, selected, now: reducedMotion ? undefined : now, tags: reuse ? cache?.tags : undefined });
      if (!reuse) cache = { poses: key, statics, roster, labels, width: view.width, pxPerM: view.camera.pxPerM, dpr, atlas, order, tags };
      frameRef.current = cache;
      tagsRef.current = tags;
      // Tinting can fail partway through a frame: agents drawn before it are atlas characters, the rest 2D sprites.
      // Redraw at once so the whole scene (and its tags and click bounds) shows the fallback consistently.
      dirtyRef.current = atlas && getAssets().characters.status !== "ready";
      lastDrawRef.current = now;
    },
    [sceneView, motion],
  );

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    if (!canvasRef.current?.getContext("2d")) {
      onFallbackRef.current?.("canvas");
      return;
    }
    let stopped = false;
    // The observer only asks for a measure, which the next frame makes. Measuring sets the box's height, and an
    // observer that resizes the box it watches makes the browser report a "ResizeObserver loop" error.
    let resized = false;
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
      resized = true;
    });
    observer?.observe(wrap);
    const shared = getAssets();
    // All or flat: one prop frame that fails, at the first scale or a later one, hands the view to the parent.
    // The failures are the shared provider's, read when a new scale settles for this scene: a frame lost from a
    // higher scale that only another scene draws at is not reported here until this scene changes scale too.
    // The baked scale this scene last saw settle (null before the first): a request the held scale already covers
    // changes no sprite, so it redraws nothing.
    let propsScale: number | null | undefined = null;
    const propsSettled = (scale: number | undefined) => {
      if (stopped || scale === propsScale) return;
      propsScale = scale;
      if (shared.failedFrames().length > 0) onFallbackRef.current?.("sprites");
      spritesVersionRef.current++;
      dirtyRef.current = true;
    };
    // Only the prop frames of the scale the scene draws at are loaded (scene scale x DPR, as the renderer asks for
    // them). A resize, a roster change or a new DPR can raise that; the frames held draw until the larger ones settle.
    let propsDpr = 0;
    const loadProps = () => {
      // Without a width there is no scene scale yet, and guessing one could fetch a scale that is never drawn.
      if (widthRef.current <= 0) return;
      const wanted = sceneSpriteDpr(sceneView(), deviceDpr());
      if (wanted === propsDpr) return;
      propsDpr = wanted;
      void shared.loadProps(wanted).then(propsSettled);
    };
    loadProps();
    let frame = 0;
    const loop = (now: number) => {
      if (resized) {
        resized = false;
        measure();
      }
      // A window dragged to another monitor changes the DPR without a resize.
      if (deviceDpr() !== dprRef.current) dirtyRef.current = true;
      settle(now, false);
      // A new size, roster or DPR marks the scene dirty, so an idle frame has nothing new to ask for.
      if (dirtyRef.current) loadProps();
      const { collapsed, reducedMotion, roster } = live.current;
      // Loaded characters play their clips, so the scene keeps redrawing at the clip rate while any agent shows.
      const clipsDue =
        !reducedMotion &&
        roster.size > 0 &&
        getAssets().characters.status === "ready" &&
        now - lastDrawRef.current >= CLIP_REDRAW_MS &&
        characterHeightPx(sceneView().camera.pxPerM / PX_PER_M) >= CLIP_MIN_HEIGHT_PX;
      if (!collapsed && (dirtyRef.current || motion.walking || clipsDue)) {
        try {
          draw(now);
        } catch (error) {
          // A renderer bug would otherwise throw every frame; stop and let the parent show the flat view.
          stopped = true;
          onFallbackRef.current?.("render", error);
          return;
        }
      }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    void shared.charactersReady.then(() => {
      dirtyRef.current = true;
    });
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [draw, measure, motion, sceneView, settle]);

  const hits = useCallback(
    (event: MouseEvent<HTMLCanvasElement>) => {
      const bounds = event.currentTarget.getBoundingClientRect();
      const view = sceneView();
      const sx = ((event.clientX - bounds.left) * view.width) / (bounds.width || view.width);
      const sy = ((event.clientY - bounds.top) * view.height) / (bounds.height || view.height);
      const wasWalking = motion.walking;
      const scale = view.camera.pxPerM / PX_PER_M;
      const atlas = getAssets().characters.status === "ready";
      const items = motion.poses(performance.now()).map((pose) => {
        // Bounds of the character as drawn: the atlas one once loaded, the 2D sprite before or without it.
        const item = agentItem(pose, "", scale, undefined, atlas);
        // The name tag as last drawn, so a click on a name selects its agent, as in the flat scene.
        item.tag = tagsRef.current.get(pose.key)?.rect;
        return item;
      });
      // Reading poses can finish a walk the loop has not drawn yet; repaint so the arrival pose shows.
      if (wasWalking && !motion.walking) dirtyRef.current = true;
      return hitTest(sx, sy, items, view.camera).map((item) => item.id);
    },
    [sceneView, motion],
  );

  return (
    <div ref={wrapRef} className={cn("relative min-h-0 w-full", fill ? "flex-1" : "shrink")}>
      <canvas
        ref={canvasRef}
        className="absolute left-0 top-0 block w-full"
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
