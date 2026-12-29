"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type Ref } from "react";
import { SceneZoomButtons, zoomButtonsRect, type SceneZoomLabels } from "@/components/iso/scene-zoom-buttons";
import { CharacterProvider, DEFAULT_MANIFEST_URL, PlaceholderProvider, createAssetProvider } from "@/lib/iso/assets";
import { Gesture } from "@/lib/iso/gesture";
import { hitTest, spriteRect, type ScreenRect } from "@/lib/iso/hit";
import { PX_PER_M, gridToScreen } from "@/lib/iso/projection";
import { buildLayout, navGridFromLayout, roomCapacity, slotsInUse } from "@/lib/iso/layout";
import { IsoMotion, type AgentPose } from "@/lib/iso/motion";
import { agentAreas, agentLook, drawFloor, drawItems, drawPicture, rectsTouch, sceneSpriteDpr, type Assets, type PlacedTag, type ZoneLabels } from "@/lib/iso/render";
import { onDevicePixels, pieceAt, pieceCount, pieceKey, pieceNear, pieceRect, pieceView, piecesInView, piecesKept, piecesPerFrame, wholeRect } from "@/lib/iso/room-picture";
import { mergeDrawables } from "@/lib/iso/depth";
import { agentItem, buildStatics, characterHeightPx, fitScene, type AgentItem, type SceneView, type StaticItem } from "@/lib/iso/scene";
import { between, limits, openMiddle, panBy, resized, reveal, sameView, settled, viewFor, viewTop, zoomAt, type ViewBox, type ViewLimits, type Viewport } from "@/lib/iso/viewport";
import type { BoardCrew } from "@/lib/iso/targets";
import { Waiting, settleScene, waitersAndReaders } from "@/lib/iso/waiting";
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
  // The whole scene shows again when this changes: the scope the parent shows.
  viewKey?: string | null;
  // CSS px of the scene box under an open panel, from the right and the bottom edge. The scene may move out from
  // under it, and the zoom buttons zoom at the middle of what is left.
  covered?: { right: number; bottom: number };
  // An agent to bring into view. A new object asks again, also for the same agent.
  reveal?: { key: string } | null;
  // The scene's name for screen readers, already translated.
  sceneLabel?: string;
  // The zoom buttons' names, already translated. Without them the buttons are hidden.
  zoomLabels?: SceneZoomLabels | null;
  // Zoom buttons a finger can hit: 44 px instead of 32.
  largeButtons?: boolean;
  // Receives the scene box, which takes the keys: for the parent to focus.
  boxRef?: Ref<HTMLDivElement>;
}

// Character clips redraw at this rate when nothing walks; the fastest clip runs under 7 fps.
const CLIP_REDRAW_MS = 1000 / 12;
// Below this drawn height (CSS px) a clip's motion cannot be seen, so a still scene stops redrawing for it, and
// waiting agents stay where they are.
const CLIP_MIN_HEIGHT_PX = 20;

// A slide to a new zoom or position takes this long at most, and none at all with reduced motion.
const SLIDE_MS = 200;
// The sprite scale follows a zoom only once the zoom has been still this long: every quarter step on the way would
// otherwise build a new set of tinted characters, and a zoom that only passes through would fetch the sharper props.
const ZOOM_REST_MS = 150;
// A press that moves less than this is a click.
const DRAG_START_PX = 4;
// One press of a zoom button or key, and one of an arrow key.
const ZOOM_STEP = 1.5;
const ARROW_STEP_PX = 80;
// Room kept around an agent that is brought into view.
const REVEAL_PAD_PX = 16;
// One notch of a mouse wheel zooms by about this, and no single wheel event by more. A notch arrives as 50 px or more
// (Chrome: 53 px on Linux, 100 px on Windows) or as three lines (Firefox).
const WHEEL_NOTCH = 1.2;
const WHEEL_RATE = Math.log(WHEEL_NOTCH) / 50;
const WHEEL_LINE_PX = 100 / 3;
// A trackpad pinch arrives as wheel events with `ctrlKey` and much smaller steps.
const PINCH_RATE = 0.01;
// How long after a right-drag ends the browser's menu is still held back, on systems that open it on release.
const MENU_GUARD_MS = 500;
// Pieces of the room picture drawn at another scale are still used, stretched, while the zoom moves, down to this
// stretch. Below it they are smaller on screen than the picture of the whole scene is sharp.
const MIN_PIECE_STRETCH = 0.5;
// How long a frame goes on making new pieces of the room picture, after its first: a renderer that is slow to draw
// them makes fewer per frame, so the frames stay short while the picture gets sharp.
const PIECE_BUILD_MS = 4;

const NO_COVER = { right: 0, bottom: 0 };
const WHOLE_LIMITS: ViewLimits = { canZoomIn: false, canZoomOut: false, canPanX: false, canPanY: false, whole: true };

/**
 * The room without its agents, kept as pictures while the scene is zoomed or moved (see `room-picture.ts`).
 * - `whole`: the whole scene at its fitted scale. It lies under everything while the zoom moves, so no part of the
 *   view is ever empty, however fast the scene is zoomed out. Kept when the whole scene shows again: a zoom that
 *   starts from there needs it at once.
 * - `pieces`: the room as it is shown sharp, drawn where it came into view. `key` names what they were drawn from
 *   (room, DPR, sprites, scale) and `pxPerM` is their scale; the most recently used pieces are last.
 * - `next`: the pieces for what the zoom has come to rest at, while they are still being drawn, a few per frame.
 *   Until they cover the view, `pieces` stays up, stretched.
 * - `areas`: around each agent in view, the scene with the agents in it, at the scale of the pieces. An agent's clip
 *   advances a few times a second and the scene is drawn sixty times, so an area is drawn again only when the `look`
 *   of its own agent changes, or when an agent moves in it, comes into it or leaves it, and copied in between: an
 *   agent that has walked out would otherwise stay in the picture where it last was. `behind` is the area up to its
 *   first agent, which is most of the drawing and does not change with a look: drawing an area again starts from it.
 *   `drawn` counts the drawings: where areas overlap, the one drawn last shows every agent there as it looks now,
 *   because each agent's own area is drawn again with its look, so the areas are copied oldest first.
 */
interface RoomPicture {
  whole: { key: string; bitmap: HTMLCanvasElement } | null;
  key: string;
  pxPerM: number;
  pieces: Map<string, HTMLCanvasElement>;
  next: { key: string; pieces: Map<string, HTMLCanvasElement> } | null;
  areas: Map<string, RoomArea>;
  drawn: number;
}

interface RoomArea {
  look: string;
  bitmap: HTMLCanvasElement;
  behind: { key: string; bitmap: HTMLCanvasElement };
  // When it was drawn, as a count of all drawings, and where it goes on the canvas (device px).
  drawn: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What `paintRoom` leaves for the frame to draw: the agents over a stretched picture, or only the name tags. */
type RoomPainted = { over: ScreenRect[] } | { drawn: true };

// A canvas that is let go gives its pixels back at once, without waiting to be collected.
const release = (bitmap: HTMLCanvasElement | undefined): void => {
  if (bitmap) bitmap.width = bitmap.height = 0;
};

const releaseArea = (area: RoomArea): void => {
  release(area.bitmap);
  release(area.behind.bitmap);
};

/** Lets go of the pictures of a zoomed room, and with `whole` of the picture of the whole scene too. */
function letGoOfRoom(room: RoomPicture, whole: boolean): void {
  room.pieces.forEach(release);
  room.next?.pieces.forEach(release);
  room.areas.forEach(releaseArea);
  room.key = "";
  room.pieces.clear();
  room.next = null;
  room.areas.clear();
  if (!whole) return;
  release(room.whole?.bitmap);
  room.whole = null;
}

// What a frame drew that only changes when an agent moves or the scene changes: reused by clip-only redraws.
// The draw order does not depend on the camera, so it is also reused while the scene is zoomed or moved; the name
// tags are screen positions, and are placed again for a new camera.
interface FrameCache {
  poses: string;
  statics: unknown;
  roster: unknown;
  order: (StaticItem | AgentItem)[];
  labels: unknown;
  width: number;
  pxPerM: number;
  originX: number;
  originY: number;
  dpr: number;
  atlas: boolean;
  tags: Map<string, PlacedTag>;
}

/**
 * Holds back the browser's menu for one press of the right button, wherever the pointer is when the menu would open.
 * Some systems open it on the press and some on the release, which for a drag can be outside the scene.
 * Call `release` when the button comes up, and `off` to stop at once.
 */
function guardContextMenu(): { release: () => void; off: () => void } {
  let seen = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const off = () => {
    clearTimeout(timer);
    document.removeEventListener("contextmenu", onMenu, true);
    document.removeEventListener("pointerdown", off, true);
  };
  const onMenu = (event: Event) => {
    event.preventDefault();
    seen = true;
    // The menu that came with the release: nothing more to hold back.
    if (timer !== undefined) off();
  };
  document.addEventListener("contextmenu", onMenu, true);
  return {
    release: () => {
      // The menu came with the press, so none follows the release.
      if (seen) return off();
      // Otherwise it follows at once, if at all: a later press of any button, or a moment's wait, ends the guard so it
      // cannot take a menu the person asks for elsewhere.
      document.addEventListener("pointerdown", off, true);
      timer = setTimeout(off, MENU_GUARD_MS);
    },
    off,
  };
}

// Everything of a pose that moves the agent, its tag or its place in the draw order.
const poseKey = (poses: readonly AgentPose[]) =>
  poses.map((p) => `${p.key}:${p.gx}:${p.gy}:${p.gz}:${p.facing}:${p.walking}:${p.clip ?? ""}:${p.under ?? ""}:${p.over?.join(",") ?? ""}:${p.sit ?? 0}`).join("|");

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

export function SceneCanvas({
  agents,
  countText,
  labels,
  collapsed = false,
  fill = false,
  onAgentsSelect,
  selectedKeys,
  onFallback,
  viewKey = null,
  covered = NO_COVER,
  reveal: revealRequest = null,
  sceneLabel,
  zoomLabels = null,
  largeButtons = false,
  boxRef,
}: SceneCanvasProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [motion] = useState(() => new IsoMotion());
  // Where the waiting agents sit and wander. Each viewer's browser decides for itself.
  const [waiting] = useState(() => new Waiting(Math.random));
  const reducedMotion = useReducedMotion();
  const widthRef = useRef(0);
  // Height of the box the scene may use, or 0 before it is known (then the width alone sizes the scene).
  const heightRef = useRef(0);
  // The same height for React: the zoom buttons are hidden where they do not fit above a panel along the bottom.
  const [boxHeight, setBoxHeight] = useState(0);
  const dirtyRef = useRef(true);
  // The floor, drawn once per layout, size, DPR and set of loaded sprites.
  const floorRef = useRef<{ key: string; bitmap: HTMLCanvasElement } | null>(null);
  const roomRef = useRef<RoomPicture>({ whole: null, key: "", pxPerM: 0, pieces: new Map(), next: null, areas: new Map(), drawn: 0 });
  // When a zoom that is moving will have rested, and the room is drawn sharp at the new scale.
  const roomDueRef = useRef<number | null>(null);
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
  const { waiters, readers } = useMemo(() => waitersAndReaders(agents), [agents]);

  // Whether the zoom buttons are there at all, and how large: where they are is worked out when it is needed.
  const buttons = zoomLabels ? { large: largeButtons } : null;
  const live = useRef({ agents, waiters, readers, layout, keep, nav, statics, roster, labels, collapsed, fill, reducedMotion, covered, buttons, selected: new Set(selectedKeys ?? []) });
  live.current = { agents, waiters, readers, layout, keep, nav, statics, roster, labels, collapsed, fill, reducedMotion, covered, buttons, selected: new Set(selectedKeys ?? []) };
  const lastDrawRef = useRef(-Infinity);
  const frameRef = useRef<FrameCache | null>(null);
  // Who holds which spot at each whiteboard, so a roster refresh moves nobody without need.
  const crewRef = useRef<BoardCrew>(new Map());

  useEffect(() => {
    dirtyRef.current = true;
  }, [selectedKeys, labels]);

  // Zoom and position: where the scene is going (null is the whole scene), and the slide that takes it there.
  const viewportRef = useRef<Viewport>(null);
  const slideRef = useRef<{ from: Viewport; start: number } | null>(null);
  // What the buttons, the keys and the cursor may still do. React state only for the buttons, and only when it changes.
  const limitsRef = useRef(WHOLE_LIMITS);
  const [zoomLimits, setZoomLimits] = useState(WHOLE_LIMITS);
  // A slide is on its way: the scene is not yet drawn as `zoomLimits` says. React state for `touch-action` only.
  const slidingRef = useRef(false);
  const [sliding, setSliding] = useState(false);
  // The view last drawn: the name tags in `tagsRef` are positions in it.
  const drawnRef = useRef<SceneView | null>(null);
  // The sprite scale in use, and when the zoom last moved: see ZOOM_REST_MS. `due` is when a held-back scale is taken.
  const holdRef = useRef({ spriteDpr: 0, deviceDpr: 0, box: "", pxPerM: 0, movedAt: -Infinity, due: null as number | null });
  const pendingRevealRef = useRef<string | null>(null);
  // An agent that was brought into view with name tags laid out at another scale: looked at once more after a draw.
  const revealAgainRef = useRef<string | null>(null);

  const viewBox = useCallback((): ViewBox => {
    const { layout, covered } = live.current;
    return { bounds: layout.bounds, floors: layout.floors, width: widthRef.current, height: heightRef.current, covered };
  }, []);

  // The state at `now`: on its way while a slide runs, which ends here.
  const viewportAt = useCallback(
    (now: number): Viewport => {
      const slide = slideRef.current;
      if (!slide) return viewportRef.current;
      const t = (now - slide.start) / SLIDE_MS;
      if (t >= 1) {
        slideRef.current = null;
        // Whoever asks first ends the slide; the loop still has to draw where it ended.
        dirtyRef.current = true;
        return viewportRef.current;
      }
      // Fast at first, then slowing into place.
      return between(slide.from, viewportRef.current, viewBox(), 1 - (1 - Math.max(0, t)) ** 3);
    },
    [viewBox],
  );

  // The one camera for drawing, clicking and choosing sprites. Zoomed or moved, it lies on a whole device pixel: the
  // pieces of the room picture are then copied to the canvas as they are, and the scene moves in whole pixels.
  const sceneView = useCallback(
    (now: number = performance.now()) => {
      const viewport = viewportAt(now);
      const view = viewFor(viewport, viewBox());
      return viewport === null ? view : onDevicePixels(view, deviceDpr());
    },
    [viewBox, viewportAt],
  );

  const syncLimits = useCallback(() => {
    const next = limits(viewportRef.current, viewBox());
    const was = limitsRef.current;
    if (next.canZoomIn === was.canZoomIn && next.canZoomOut === was.canZoomOut && next.canPanX === was.canPanX && next.canPanY === was.canPanY && next.whole === was.whole) return;
    limitsRef.current = next;
    setZoomLimits(next);
  }, [viewBox]);

  const syncSliding = useCallback(() => {
    const now = slideRef.current !== null;
    if (now === slidingRef.current) return;
    slidingRef.current = now;
    setSliding(now);
  }, []);

  // A press of the left or right button that moves DRAG_START_PX or more drags the scene. The drag counts from the
  // pointer at (x, y) with the scene at `from`; (lastX, lastY) is where the pointer was last seen. `held` is the
  // press as `buttons` reports it, which says on every later move whether that button is still down.
  const dragRef = useRef<{ id: number; button: number; held: number; x: number; y: number; lastX: number; lastY: number; from: Viewport; moved: boolean } | null>(null);
  // The fingers on the scene (see `gesture.ts`), and the state that a one-finger drag counts from.
  const [gesture] = useState(() => new Gesture());
  const touchFromRef = useRef<Viewport>(null);

  // Goes to a new state: in a slide from where the scene is drawn now, or at once. `byDrag` is the drag's own move.
  const moveTo = useCallback(
    (next: Viewport, slide: boolean, byDrag = false) => {
      const now = performance.now();
      const from = viewportAt(now);
      slideRef.current = slide && !live.current.reducedMotion && !sameView(from, next, viewBox()) ? { from, start: now } : null;
      viewportRef.current = next;
      // Another input during a drag (the wheel, a key, a picked agent): the drag goes on from there, and does not
      // take it back with the pointer's next move.
      const drag = dragRef.current;
      if (drag?.moved && !byDrag) {
        drag.from = next;
        drag.x = drag.lastX;
        drag.y = drag.lastY;
      }
      // The same for fingers on the scene: what they did since the last frame is dropped with it.
      if (!byDrag && gesture.fingers > 0) {
        touchFromRef.current = next;
        gesture.rebase();
      }
      dirtyRef.current = true;
      syncLimits();
      syncSliding();
    },
    [gesture, syncLimits, syncSliding, viewBox, viewportAt],
  );

  // What the fingers did since the last frame, as one change of the scene: a browser sends several moves per frame,
  // and one for each finger.
  const stepTouch = useCallback(() => {
    const step = gesture.step();
    if (!step || widthRef.current <= 0) return;
    const box = viewBox();
    const now = performance.now();
    const was = viewportRef.current;
    let next: Viewport;
    if (step.kind === "pan") {
      // From where the drag began, like the mouse: the scene stays under the finger, and waits at an edge until the
      // finger is back.
      if (step.start) touchFromRef.current = viewportAt(now);
      next = panBy(touchFromRef.current, box, step.dx, step.dy);
    } else {
      // From the frame before: the point between the fingers stays between them, as far as the limits allow. That is
      // the state the scene is going to: a key or a button during a pinch starts a slide, and the pinch goes on from
      // where the slide ends, as a drag does.
      next = panBy(zoomAt(was, box, step.factor, step.x, step.y), box, step.dx, step.dy);
    }
    // Fingers that move where the scene cannot follow (the whole scene, an edge) change nothing: there is nothing to
    // draw for them, and a slide that a key started goes on.
    const same = next === was || (next !== null && was !== null && next.scale === was.scale && next.gx === was.gx && next.gy === was.gy);
    if (same) return;
    moveTo(next, false, true);
  }, [gesture, moveTo, viewBox, viewportAt]);

  // A new box (size, room, or panel) keeps the scale and the middle point as far as the scene's edges allow. `was`
  // is the box before a change of its size.
  const rebox = useCallback(
    (was?: ViewBox) => {
      viewportRef.current = was ? resized(viewportRef.current, was, viewBox()) : settled(viewportRef.current, viewBox());
      dirtyRef.current = true;
      syncLimits();
    },
    [syncLimits, viewBox],
  );

  // Each step counts from where the scene is going, not from where a running slide has got to: two fast presses zoom
  // as far as two slow ones.
  const zoomStep = useCallback(
    (factor: number) => {
      const box = viewBox();
      const { sx, sy } = openMiddle(box);
      moveTo(zoomAt(viewportRef.current, box, factor, sx, sy), true);
    },
    [moveTo, viewBox],
  );
  const showWholeScene = useCallback(() => moveTo(null, true), [moveTo]);

  // Whether the characters are drawn large enough for a clip's motion to be seen.
  const clipsShow = useCallback(() => characterHeightPx(sceneView().camera.pxPerM / PX_PER_M) >= CLIP_MIN_HEIGHT_PX, [sceneView]);

  // Lets the waiting agents arrive, get up and move on, and gives every agent its place. `always` sets the places
  // whether or not a waiting agent moved: after a new roster or layout. Then lets the room shrink once it can.
  const settle = useCallback(
    (now: number, always: boolean) => {
      const { agents, waiters, readers, layout, keep, nav, collapsed, reducedMotion } = live.current;
      // Nobody sees the agents move while the scene is collapsed, the tab hidden or the characters too small.
      const running = !collapsed && document.visibilityState !== "hidden" && widthRef.current > 0 && clipsShow();
      const step = settleScene(waiting, motion, { now, running, reducedMotion, always, agents, waiters, readers, layout, keep, nav, crew: crewRef.current });
      crewRef.current = step.crew;
      if (step.targets) dirtyRef.current = true;
      if (step.shrink) setHeld(keep.capacity);
    },
    [motion, waiting, clipsShow],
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
      const was = viewBox();
      widthRef.current = width;
      heightRef.current = height;
      setBoxHeight(height);
      rebox(was);
    }
  }, [rebox, viewBox]);

  // A new layout wants a new height, and a switch between filling and not changes the box, both without a resize.
  useEffect(measure, [measure, layout, fill]);

  // A new room or panel is a new box as well, without a new size.
  useEffect(rebox, [rebox, layout, covered.right, covered.bottom]);

  // A new scope starts with the whole scene. Opening the view mounts the scene, which does the same.
  const viewKeyRef = useRef(viewKey);
  useEffect(() => {
    if (viewKeyRef.current === viewKey) return;
    viewKeyRef.current = viewKey;
    moveTo(null, false);
  }, [viewKey, moveTo]);

  // Carried out by the next frame: by then the parent has measured the panel that the selection opened.
  useEffect(() => {
    if (revealRequest) pendingRevealRef.current = revealRequest.key;
  }, [revealRequest]);

  // Moves the scene just enough to show an agent and its name tag. The scene does not follow the agent afterwards.
  // True when the tag's place was taken from a draw at another scale (a device that was turned, a window that was
  // resized): tags make room for each other, so at this scale it may sit elsewhere.
  const revealAgent = useCallback(
    (key: string, now: number): boolean => {
      const pose = motion.poses(now).find((p) => p.key === key);
      if (!pose || widthRef.current <= 0) return false;
      const box = viewBox();
      // Where the scene is going, so a selection during a slide is shown where the slide ends.
      const view = viewFor(viewportRef.current, box);
      const top = viewTop(view, box);
      const body = spriteRect(agentItem(pose, "", view.camera.pxPerM / PX_PER_M, undefined, getAssets().characters.status === "ready"), view.camera);
      if (!body) return false;
      let { x, y } = body;
      let right = body.x + body.w;
      let bottom = body.y + body.h;
      const tag = tagsRef.current.get(key)?.rect;
      const drawn = drawnRef.current;
      if (tag && drawn) {
        // The tag as last drawn, carried over to this camera by the agent's feet: its height above them grows with the scale.
        const was = gridToScreen(pose.gx, pose.gy, 0, drawn.camera);
        const is = gridToScreen(pose.gx, pose.gy, 0, view.camera);
        const tx = is.sx + (tag.x - was.sx);
        const ty = is.sy + ((tag.y - was.sy) * view.camera.pxPerM) / drawn.camera.pxPerM;
        x = Math.min(x, tx);
        y = Math.min(y, ty);
        right = Math.max(right, tx + tag.w);
        bottom = Math.max(bottom, ty + tag.h);
      }
      const rect = { x: x - REVEAL_PAD_PX, y: y + top - REVEAL_PAD_PX, w: right - x + 2 * REVEAL_PAD_PX, h: bottom - y + 2 * REVEAL_PAD_PX };
      let next = reveal(viewportRef.current, box, rect);
      // The zoom buttons lie over the scene as well. An agent that would end up behind them is moved out to their
      // right, as far as the scene's edges allow.
      const { buttons } = live.current;
      const column = buttons && zoomButtonsRect(heightRef.current, box.covered.bottom, buttons.large);
      if (column) {
        const to = viewFor(next, box);
        const landed = { ...rect, x: rect.x + to.camera.originX - view.camera.originX, y: rect.y + to.camera.originY + viewTop(to, box) - view.camera.originY - top };
        const reach = column.x + column.w;
        if (rectsTouch(landed, column)) next = reveal(next, box, { ...landed, x: landed.x - reach, w: landed.w + reach });
      }
      moveTo(next, true);
      return Boolean(tag && drawn && drawn.camera.pxPerM !== view.camera.pxPerM);
    },
    [motion, moveTo, viewBox],
  );

  // The sprite scale to draw from at `now`. It follows the view at once for a new size, room or screen, but waits
  // for a zoom to rest. The whole scene (`whole`) takes its own scale at once as well: it is the picture from
  // before the zoom, and its floor bitmap is still there.
  const holdSprites = useCallback((now: number, view: SceneView, whole: boolean): number => {
    const hold = holdRef.current;
    const dpr = deviceDpr();
    const box = `${widthRef.current}|${heightRef.current}|${live.current.layout.capacity}`;
    if (hold.box === box && hold.pxPerM !== view.camera.pxPerM) hold.movedAt = now;
    hold.box = box;
    hold.pxPerM = view.camera.pxPerM;
    const wanted = sceneSpriteDpr(view, dpr);
    if (wanted === hold.spriteDpr) hold.due = null;
    else if (whole || hold.spriteDpr === 0 || hold.deviceDpr !== dpr || now - hold.movedAt >= ZOOM_REST_MS) {
      hold.spriteDpr = wanted;
      hold.due = null;
    } else hold.due = hold.movedAt + ZOOM_REST_MS;
    hold.deviceDpr = dpr;
    return hold.spriteDpr;
  }, []);

  // The room without its agents on a canvas of its own, for the camera of `view`.
  const roomBitmap = useCallback((view: SceneView, dpr: number, spriteDpr: number, cull: boolean): HTMLCanvasElement | null => {
    const { layout, statics } = live.current;
    const bitmap = document.createElement("canvas");
    bitmap.width = Math.max(1, Math.round(view.width * dpr));
    bitmap.height = Math.max(1, Math.round(view.height * dpr));
    const ctx = bitmap.getContext("2d");
    if (!ctx) return null;
    ctx.scale(dpr, dpr);
    drawPicture({ ctx, layout, view, dpr, assets: getAssets().assets, order: statics, spriteDpr, cull });
    return bitmap;
  }, []);

  /**
   * Puts the room on the canvas of a zoomed or moved view from the pictures kept of it, and returns what is left for
   * the frame to draw. Null when a picture cannot be made: the caller draws directly.
   */
  const paintRoom = useCallback(
    (ctx: CanvasRenderingContext2D, view: SceneView, box: ViewBox, dpr: number, spriteDpr: number, now: number, order: readonly (StaticItem | AgentItem)[], atlas: boolean): RoomPainted | null => {
      const { layout, selected, reducedMotion } = live.current;
      const { assets } = getAssets();
      const room = roomRef.current;
      const { camera } = view;
      const fit = viewFor(null, box);
      const areas = agentAreas(view, order, dpr);
      // The pictures as they are, stretched to this view, with the agents still to be drawn over them.
      const stretched = (): RoomPainted | null => {
        const stretch = room.pieces.size > 0 ? camera.pxPerM / room.pxPerM : 0;
        const range = stretch >= MIN_PIECE_STRETCH ? piecesInView(view, fit, dpr, stretch) : null;
        const shown: [HTMLCanvasElement, number, number][] = [];
        if (range) {
          for (let iy = range.y0; iy <= range.y1; iy++) {
            for (let ix = range.x0; ix <= range.x1; ix++) {
              const piece = room.pieces.get(pieceKey(ix, iy));
              if (piece) shown.push([piece, ix, iy]);
            }
          }
        }
        // The whole scene underneath, unless the pieces cover all of the view that the scene takes.
        if (!range || shown.length < pieceCount(range)) {
          const wholeDpr = sceneSpriteDpr(fit, dpr);
          const wholeKey = [layout.capacity, fit.width, fit.height, dpr, wholeDpr, spritesVersionRef.current].join("|");
          if (room.whole?.key !== wholeKey) {
            const bitmap = roomBitmap(fit, dpr, wholeDpr, false);
            if (!bitmap) return null;
            release(room.whole?.bitmap);
            room.whole = { key: wholeKey, bitmap };
          }
          const at = wholeRect(view, fit);
          ctx.drawImage(room.whole.bitmap, at.x * dpr, at.y * dpr, at.w * dpr, at.h * dpr);
        }
        for (const [piece, ix, iy] of shown) {
          const at = pieceRect(view, ix, iy, dpr, stretch);
          ctx.drawImage(piece, at.x, at.y, at.w, at.h);
        }
        return { over: areas.filter((area) => area.inView).map((area) => area.rect) };
      };
      // While the zoom moves, every frame has its own scale: the pictures are stretched, and drawn sharp at the new
      // scale once the zoom has rested as long as the sprite scale waits (see ZOOM_REST_MS).
      const restAt = holdRef.current.movedAt + ZOOM_REST_MS;
      if (now < restAt) {
        roomDueRef.current = restAt;
        return stretched();
      }
      roomDueRef.current = null;
      const range = piecesInView(view, fit, dpr);
      const key = [layout.capacity, dpr, spritesVersionRef.current, spriteDpr, camera.pxPerM].join("|");
      if (room.key !== key) {
        // Pieces for a new scale, or from new sprites: a few per frame, for a few milliseconds, with the old ones on
        // the canvas until then.
        if (room.next?.key !== key) {
          room.next?.pieces.forEach(release);
          room.next = { key, pieces: new Map() };
        }
        const { pieces } = room.next;
        let left = piecesPerFrame(dpr);
        const until = performance.now() + PIECE_BUILD_MS;
        for (let iy = range.y0; iy <= range.y1 && left >= 0; iy++) {
          for (let ix = range.x0; ix <= range.x1 && left >= 0; ix++) {
            if (pieces.has(pieceKey(ix, iy))) continue;
            if (left-- === 0) break;
            const piece = roomBitmap(pieceView(view, ix, iy, dpr), dpr, spriteDpr, true);
            if (!piece) return null;
            pieces.set(pieceKey(ix, iy), piece);
            // Out of time: the next piece that is missing ends this frame's share.
            if (performance.now() >= until) left = 0;
          }
        }
        if (left < 0) {
          // Not all of the view yet: the next frame goes on. A scene that is moved meanwhile leaves pieces behind
          // that were drawn for where the view was: those are let go, so the pieces in the making keep to the limit
          // of the kept ones.
          if (pieces.size > piecesKept(range)) {
            for (const [at, piece] of pieces) {
              const { ix, iy } = pieceAt(at);
              if (pieceNear(range, ix, iy)) continue;
              release(piece);
              pieces.delete(at);
            }
          }
          roomDueRef.current = now;
          return stretched();
        }
        room.pieces.forEach(release);
        room.areas.forEach(releaseArea);
        room.key = key;
        room.pxPerM = camera.pxPerM;
        room.pieces = pieces;
        room.next = null;
        room.areas.clear();
      } else if (room.next) {
        // Back at the scale of the kept pieces before the new ones were all there: those are not needed any more.
        room.next.pieces.forEach(release);
        room.next = null;
      }
      for (let iy = range.y0; iy <= range.y1; iy++) {
        for (let ix = range.x0; ix <= range.x1; ix++) {
          const at = pieceKey(ix, iy);
          let piece = room.pieces.get(at) ?? null;
          if (piece) room.pieces.delete(at);
          else piece = roomBitmap(pieceView(view, ix, iy, dpr), dpr, spriteDpr, true);
          if (!piece) return null;
          // Used last, kept longest.
          room.pieces.set(at, piece);
          const to = pieceRect(view, ix, iy, dpr);
          ctx.drawImage(piece, to.x, to.y);
        }
      }
      // The oldest go first.
      const keep = piecesKept(range);
      for (const [at, piece] of room.pieces) {
        if (room.pieces.size <= keep) break;
        release(piece);
        room.pieces.delete(at);
      }
      // Around each agent the scene is drawn as it is without a picture, agents and all, and put in place of the room.
      // Areas that overlap hold the same pixels where they do, so each is drawn and kept on its own.
      // Where a rectangle lies in the scene, in device px: the same while the scene is only moved.
      const placeOf = (rect: ScreenRect): string =>
        [Math.round((rect.x - camera.originX) * dpr), Math.round((rect.y - camera.originY) * dpr), Math.round(rect.w * dpr), Math.round(rect.h * dpr)].join(",");
      const shown: RoomArea[] = [];
      for (const area of areas) {
        if (!area.inView) continue;
        const { rect } = area;
        const x = Math.round(rect.x * dpr);
        const y = Math.round(rect.y * dpr);
        const w = Math.max(1, Math.round(rect.w * dpr));
        const h = Math.max(1, Math.round(rect.h * dpr));
        // Every agent that reaches into the area, in draw order as the areas are. One outside the view too: it is
        // drawn into this area, and gets an area of its own, drawn later than this one, when it comes into view.
        const members = areas.filter((other) => rectsTouch(other.rect, rect));
        const first = members[0].index;
        const place = placeOf(rect);
        // The area's own agent as it looks now, and where the others are: an agent that only changes its look has
        // its own area drawn again, and that one is copied over this one where they overlap.
        const own = order[area.index];
        const ownLook = own.kind === "agent" ? agentLook(own, selected.has(area.id), assets.actors, spriteDpr, reducedMotion ? undefined : now) : "";
        const look = [atlas ? "atlas" : "flat", ownLook, ...members.map((other) => `${other.id}@${placeOf(other.rect)}`)].join(";");
        let kept = room.areas.get(area.id);
        if (kept?.look !== look) {
          const partView: SceneView = { camera: { ...camera, originX: camera.originX - rect.x, originY: camera.originY - rect.y }, width: rect.w, height: rect.h };
          const canvasFor = (old: HTMLCanvasElement | undefined): { bitmap: HTMLCanvasElement; part: CanvasRenderingContext2D } | null => {
            const bitmap = old ?? document.createElement("canvas");
            if (bitmap.width !== w) bitmap.width = w;
            if (bitmap.height !== h) bitmap.height = h;
            const part = bitmap.getContext("2d");
            if (!part) return null;
            part.setTransform(1, 0, 0, 1, 0, 0);
            part.clearRect(0, 0, w, h);
            return { bitmap, part };
          };
          // What lies behind the first agent of the area is the furniture before it in the order: as many items as
          // its index says, less the agents among them, none of which reaches into the area.
          const behindKey = [place, first - areas.indexOf(members[0])].join("|");
          let behind = kept?.behind;
          if (behind?.key !== behindKey) {
            const made = canvasFor(behind?.bitmap);
            if (!made) return null;
            made.part.setTransform(dpr, 0, 0, dpr, 0, 0);
            drawPicture({ ctx: made.part, layout, view: partView, dpr, assets, order, spriteDpr, cull: true, to: first });
            behind = { key: behindKey, bitmap: made.bitmap };
          }
          const made = canvasFor(kept?.bitmap);
          if (!made) return null;
          made.part.drawImage(behind.bitmap, 0, 0);
          made.part.setTransform(dpr, 0, 0, dpr, 0, 0);
          drawPicture({ ctx: made.part, layout, view: partView, dpr, assets, order, selected, now: reducedMotion ? undefined : now, spriteDpr, cull: true, atlas, from: first });
          kept = { look, bitmap: made.bitmap, behind, drawn: ++room.drawn, x, y, w, h };
          room.areas.set(area.id, kept);
        } else {
          kept.x = x;
          kept.y = y;
        }
        shown.push(kept);
      }
      for (const [id, kept] of room.areas) {
        if (shown.includes(kept)) continue;
        releaseArea(kept);
        room.areas.delete(id);
      }
      shown.sort((a, b) => a.drawn - b.drawn);
      for (const { bitmap, x, y, w, h } of shown) {
        ctx.clearRect(x, y, w, h);
        ctx.drawImage(bitmap, x, y);
      }
      return { drawn: true };
    },
    [roomBitmap],
  );

  const draw = useCallback(
    (now: number) => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx || widthRef.current <= 0) return;
      const { assets } = getAssets();
      const { layout, statics, roster, labels, selected, reducedMotion } = live.current;
      const box = viewBox();
      // Zoomed or moved, the canvas covers the box and much of the scene can lie outside it.
      const cull = viewportAt(now) !== null;
      const view = sceneView(now);
      const dpr = deviceDpr();
      dprRef.current = dpr;
      const spriteDpr = holdSprites(now, view, !cull);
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
      const top = `${viewTop(view, box)}px`;
      if (canvas.style.top !== top) canvas.style.top = top;
      const { camera } = view;
      const poses = motion.poses(now);
      const atlas = getAssets().characters.status === "ready";
      // Depth order and tag placement cost O(agents x statics); a frame that only advances clips reuses the last ones.
      const key = poseKey(poses);
      let cache = frameRef.current;
      const sameOrder = cache !== null && cache.poses === key && cache.statics === statics && cache.roster === roster;
      const reuse =
        sameOrder &&
        cache !== null &&
        cache.labels === labels &&
        cache.width === view.width &&
        cache.pxPerM === camera.pxPerM &&
        cache.originX === camera.originX &&
        cache.originY === camera.originY &&
        cache.dpr === dpr &&
        cache.atlas === atlas;
      const order =
        sameOrder && cache
          ? cache.order
          : mergeDrawables(
              statics,
              poses.map((pose) => {
                const agent = roster.get(pose.key);
                return agentItem(pose, agent?.name, 1, agent?.activity);
              }),
            );
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      let painted: RoomPainted | null = null;
      if (cull) {
        // The room comes from its kept pictures, and at most the agents are drawn into it.
        painted = paintRoom(ctx, view, box, dpr, spriteDpr, now, order, atlas);
      } else {
        // The whole scene: the floor as one bitmap per layout, size, DPR and set of sprites, and everything else
        // drawn onto it. The pictures of a zoomed room are let go, all but the one of the whole scene.
        letGoOfRoom(roomRef.current, false);
        roomDueRef.current = null;
        const floorKey = [layout.capacity, view.width, view.height, camera.pxPerM, camera.originX, camera.originY, dpr, spriteDpr, spritesVersionRef.current].join("|");
        if (floorRef.current?.key !== floorKey) {
          const bitmap = document.createElement("canvas");
          bitmap.width = w;
          bitmap.height = h;
          const floorCtx = bitmap.getContext("2d");
          if (!floorCtx) return;
          floorCtx.scale(dpr, dpr);
          drawFloor(floorCtx, layout, view, dpr, assets, { spriteDpr });
          release(floorRef.current?.bitmap);
          floorRef.current = { key: floorKey, bitmap };
        }
        ctx.drawImage(floorRef.current.bitmap, 0, 0);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // No picture could be made (no 2D context for it): everything in view is drawn onto the scene.
      if (cull && !painted) drawFloor(ctx, layout, view, dpr, assets, { spriteDpr, cull });
      const tags = drawItems({ ctx, layout, labels, view, dpr, assets, order, selected, now: reducedMotion ? undefined : now, tags: reuse ? cache?.tags : undefined, spriteDpr, cull, atlas, ...painted });
      if (!reuse) cache = { poses: key, statics, roster, order, labels, width: view.width, pxPerM: camera.pxPerM, originX: camera.originX, originY: camera.originY, dpr, atlas, tags };
      frameRef.current = cache;
      tagsRef.current = tags;
      drawnRef.current = view;
      // Tinting can fail partway through a frame: agents drawn before it are atlas characters, the rest 2D sprites.
      // Redraw at once so the whole scene (and its tags and click bounds) shows the fallback consistently.
      dirtyRef.current = atlas && getAssets().characters.status !== "ready";
      lastDrawRef.current = now;
    },
    [holdSprites, motion, paintRoom, sceneView, viewBox, viewportAt],
  );

  // A scene that is taken down lets go of every picture it kept.
  useEffect(() => {
    const room = roomRef.current;
    return () => {
      letGoOfRoom(room, true);
      release(floorRef.current?.bitmap);
      floorRef.current = null;
    };
  }, []);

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
    // All or flat for the first scale the page asks for: one prop frame of it that fails hands the view to the parent.
    // A sharper scale asked for later (a zoom, a larger window) that loses a frame is dropped by the provider instead,
    // and the scene keeps the furniture it has. The failures are the shared provider's, read when a scale settles for
    // this scene.
    // The baked scales this scene has seen settle. One that settles again brings no new sprite, so it redraws
    // nothing: neither a request that a held scale already covers, nor a zoom that goes back to a scale it had.
    const propsScales = new Set<number | undefined>();
    const propsSettled = (scale: number | undefined) => {
      if (stopped || propsScales.has(scale)) return;
      propsScales.add(scale);
      if (shared.failedFrames().length > 0) onFallbackRef.current?.("sprites");
      spritesVersionRef.current++;
      dirtyRef.current = true;
    };
    // Only the prop frames of the scale the scene draws at are loaded (scene scale x DPR, as the renderer asks for
    // them). A resize, a roster change, a new DPR or a zoom that has come to rest can raise that; the frames held draw
    // until the larger ones settle.
    let propsDpr = 0;
    const loadProps = (now: number) => {
      // Without a width there is no scene scale yet, and guessing one could fetch a scale that is never drawn.
      if (widthRef.current <= 0) return;
      const wanted = holdSprites(now, sceneView(now), viewportAt(now) === null);
      if (wanted === propsDpr) return;
      propsDpr = wanted;
      void shared.loadProps(wanted).then(propsSettled);
    };
    loadProps(performance.now());
    let frame = 0;
    const loop = (now: number) => {
      if (resized) {
        resized = false;
        measure();
      }
      // A window dragged to another monitor changes the DPR without a resize.
      if (deviceDpr() !== dprRef.current) dirtyRef.current = true;
      try {
        stepTouch();
        settle(now, false);
        const asked = pendingRevealRef.current;
        const again = revealAgainRef.current;
        revealAgainRef.current = null;
        if (asked !== null) {
          pendingRevealRef.current = null;
          // The last frame drew the tags at another scale: once more after this frame has drawn them at this one.
          if (revealAgent(asked, now)) revealAgainRef.current = asked;
        } else if (again !== null) revealAgent(again, now);
        // The zoom has rested long enough for the sprite scale it was held back from.
        const { due } = holdRef.current;
        if (due !== null && now >= due) dirtyRef.current = true;
        // And for the room to be drawn sharp at the scale the zoom stopped at.
        if (roomDueRef.current !== null && now >= roomDueRef.current) dirtyRef.current = true;
        // A new size, roster, DPR or zoom marks the scene dirty, so an idle frame has nothing new to ask for.
        if (dirtyRef.current) loadProps(now);
        const { collapsed, reducedMotion, roster } = live.current;
        // Loaded characters play their clips, so the scene keeps redrawing at the clip rate while any agent shows.
        const clipsDue =
          !reducedMotion &&
          roster.size > 0 &&
          getAssets().characters.status === "ready" &&
          now - lastDrawRef.current >= CLIP_REDRAW_MS &&
          clipsShow();
        if (!collapsed && (dirtyRef.current || motion.walking || clipsDue || slideRef.current !== null)) draw(now);
        // A slide that has ended gives the touch back to the browser where the table says so.
        syncSliding();
      } catch (error) {
        // A bug in the agents' step or the renderer would otherwise throw every frame, or stop the loop with a
        // frozen picture; stop and let the parent show the flat view.
        stopped = true;
        onFallbackRef.current?.("render", error);
        return;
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
  }, [clipsShow, draw, holdSprites, measure, motion, revealAgent, sceneView, settle, stepTouch, syncSliding, viewportAt]);

  // The agents under a point of the window, topmost first. Measured from the canvas, which the camera draws on: a
  // point of the box above or below the canvas hits nobody.
  const hits = useCallback(
    (clientX: number, clientY: number) => {
      const bounds = canvasRef.current?.getBoundingClientRect();
      if (!bounds) return [];
      const view = sceneView();
      const sx = ((clientX - bounds.left) * view.width) / (bounds.width || view.width);
      const sy = ((clientY - bounds.top) * view.height) / (bounds.height || view.height);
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

  // A position in the scene box, in the box's own CSS px: wheel and keys are measured from the box, not from the
  // canvas, which is shorter than the box while the whole scene shows.
  const boxPoint = useCallback((clientX: number, clientY: number) => {
    const wrap = wrapRef.current;
    const rect = wrap?.getBoundingClientRect();
    if (!wrap || !rect) return { sx: 0, sy: 0 };
    // The window opens in a scale animation: the box is then drawn smaller than it is laid out.
    const width = wrap.clientWidth || rect.width;
    const height = wrap.clientHeight || rect.height;
    return { sx: ((clientX - rect.left) * width) / (rect.width || width || 1), sy: ((clientY - rect.top) * height) / (rect.height || height || 1) };
  }, []);

  // The wheel zooms at the pointer. React's own wheel listener is passive and cannot stop the window from scrolling,
  // which it would do at normal size with the details open.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return undefined;
    const onWheel = (event: WheelEvent) => {
      // Always: the page must not scroll or zoom from the scene, also at a zoom limit and for a sideways movement.
      event.preventDefault();
      if (event.deltaY === 0 || widthRef.current <= 0) return;
      const box = viewBox();
      const px = event.deltaMode === 1 ? event.deltaY * WHEEL_LINE_PX : event.deltaMode === 2 ? event.deltaY * Math.max(1, wrap.clientHeight) : event.deltaY;
      const factor = Math.min(WHEEL_NOTCH, Math.max(1 / WHEEL_NOTCH, Math.exp(-px * (event.ctrlKey ? PINCH_RATE : WHEEL_RATE))));
      const { sx, sy } = boxPoint(event.clientX, event.clientY);
      // From where the scene is drawn, so the point under the pointer stays also when the wheel interrupts a slide.
      moveTo(zoomAt(viewportAt(performance.now()), box, factor, sx, sy), false);
    };
    wrap.addEventListener("wheel", onWheel, { passive: false });
    return () => wrap.removeEventListener("wheel", onWheel);
  }, [boxPoint, moveTo, viewBox, viewportAt]);

  // A drag can end in a click on the scene, which must not select what the pointer was released on: a left drag, a
  // right drag that ends while the left button is down, and a touch that was more than a tap. The same for a mouse
  // press on a zoom button that is released over the scene.
  const skipClickRef = useRef(false);
  const menuGuardRef = useRef<ReturnType<typeof guardContextMenu> | null>(null);
  useEffect(() => () => menuGuardRef.current?.off(), []);

  // The pointer handlers are on the scene box, and the zoom buttons are inside it. Only the box itself and its
  // canvas are the scene: a press that starts on a button moves nothing and selects nobody (see `onPointerDown`).
  const onScene = (target: EventTarget): boolean => target === wrapRef.current || target === canvasRef.current;

  // The cursor is the box's, which holds the pointer during a drag; the canvas takes it over from the box.
  const cursorAt = (event: MouseEvent<HTMLDivElement>): string => {
    if (dragRef.current?.moved) return "grabbing";
    if (onAgentsSelect && hits(event.clientX, event.clientY).length > 0) return "pointer";
    return limitsRef.current.canPanX || limitsRef.current.canPanY ? "grab" : "";
  };

  // Takes the pointer for the box, so that a drag goes on when the pointer leaves the scene, and its click comes back
  // to the box. False when the pointer is already gone: the drag then ends with the events that follow.
  const capture = (event: PointerEvent<HTMLDivElement>): boolean => {
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return true;
    } catch {
      return false;
    }
  };

  const letGo = (event: PointerEvent<HTMLDivElement>) => {
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Already released.
    }
  };

  // A finger went down on the scene. One finger drags, two pinch, and further ones take no part.
  const touchDown = (event: PointerEvent<HTMLDivElement>) => {
    // What the fingers on the scene did until now is theirs, whatever this one starts.
    stepTouch();
    // A first finger while others still count: the browser took those away without saying so.
    if (event.isPrimary && gesture.fingers > 0) gesture.reset();
    const { sx, sy } = boxPoint(event.clientX, event.clientY);
    if (!gesture.down(event.pointerId, sx, sy)) return;
    // A slide on its way (after a button or a selection) stops where it is.
    if (slideRef.current) moveTo(settled(viewportAt(performance.now()), viewBox()), false);
    capture(event);
  };

  // The scene follows at its next frame, once for all the moves that arrive before it.
  const touchMove = (event: PointerEvent<HTMLDivElement>) => {
    const { sx, sy } = boxPoint(event.clientX, event.clientY);
    gesture.move(event.pointerId, sx, sy);
  };

  // A finger came up, or was taken away by the browser (`gone`): the scene stays where it is.
  const touchEnd = (event: PointerEvent<HTMLDivElement>, gone: boolean) => {
    const counted = gesture.fingers;
    // As far as the fingers got: the last moves before this are not lost.
    stepTouch();
    if (gone) gesture.cancel(event.pointerId);
    else gesture.up(event.pointerId);
    letGo(event);
    // The click that a browser may send after the last finger selects only after a tap.
    if (counted > 0 && gesture.fingers === 0 && !gesture.tap) skipClickRef.current = true;
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!onScene(event.target)) {
      // A mouse press on a zoom button. Released over the scene, it ends in a click on the box, the nearest element
      // that holds both places: that click is not the scene's. A finger's click stays on the button it tapped.
      if (event.pointerType !== "touch") skipClickRef.current = true;
      return;
    }
    if (dragRef.current) return;
    // A drag that ended outside the scene may have had no click to skip: no later press inherits it.
    skipClickRef.current = false;
    if (event.pointerType === "touch") {
      touchDown(event);
      return;
    }
    // A finger on the scene keeps it: a mouse button pressed meanwhile drags nothing.
    if (gesture.fingers > 0 || (event.button !== 0 && event.button !== 2)) return;
    dragRef.current = { id: event.pointerId, button: event.button, held: event.buttons || (event.button === 2 ? 2 : 1), x: event.clientX, y: event.clientY, lastX: event.clientX, lastY: event.clientY, from: viewportAt(performance.now()), moved: false };
    capture(event);
    if (event.button === 2) {
      menuGuardRef.current?.off();
      menuGuardRef.current = guardContextMenu();
    }
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") {
      touchMove(event);
      return;
    }
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    // The drag's button came up and no pointerup said so. With another button still down the release arrives as a
    // move, and the click of that release comes after it. With no button left, the release went to a menu of the
    // browser or to another window. Either way the drag is over: the scene follows no pointer whose button is up.
    if ((event.buttons & drag.held) === 0) {
      endDrag(event, event.buttons !== 0);
      return;
    }
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_START_PX) return;
      // Where the scene has no room to move on either axis there is nothing to drag: the press stays a click, and
      // selects on its release as it did before the scene could be moved. With room on one axis it is a drag, also
      // at an edge and across the other axis. Should the scene get room while the button is still down (a wheel
      // turn, a panel that opens), the drag counts from where the pointer is then, not from where it was pressed.
      if (!limitsRef.current.canPanX && !limitsRef.current.canPanY) {
        drag.x = event.clientX;
        drag.y = event.clientY;
        return;
      }
      drag.moved = true;
      // Where the scene is now, should a slide have gone on under the press.
      drag.from = viewportAt(performance.now());
      event.currentTarget.style.cursor = "grabbing";
    }
    // From where the drag began: the scene stays under the pointer, and waits at an edge until the pointer is back.
    moveTo(panBy(drag.from, viewBox(), dx, dy), false, true);
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>, released: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    dragRef.current = null;
    // The click that follows a drag selects nobody. That is the click of the drag's own left button, and the click of
    // a left button that went down during a right drag and is still down when that drag ends.
    if (drag.moved && (drag.button === 0 || (event.buttons & 1) !== 0)) skipClickRef.current = true;
    if (drag.button === 2) {
      if (released) menuGuardRef.current?.release();
      else menuGuardRef.current?.off();
      menuGuardRef.current = null;
    }
    letGo(event);
    event.currentTarget.style.cursor = cursorAt(event);
  };

  // What a touch may do that the browser would otherwise do itself, decided by the browser when a finger goes down.
  // At normal size with the whole scene showing, one finger still scrolls the window; a pinch never zooms the page.
  // Not yet during the slide back to the whole scene: a finger stops that slide, and the scene is then still zoomed.
  const touchAction = !fill && !sliding && zoomLimits.whole && !zoomLimits.canPanX && !zoomLimits.canPanY ? "pan-y" : "none";
  // Hidden where they do not fit above a panel along the bottom, until it closes.
  const buttonsShow = zoomLabels !== null && zoomButtonsRect(boxHeight, covered.bottom, largeButtons) !== null;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Ctrl and Cmd combinations (the browser's own zoom) and Alt stay with the browser.
    if (event.ctrlKey || event.metaKey || event.altKey || widthRef.current <= 0) return;
    // An arrow shows what lies in its direction, as scrolling does. Where the scene cannot move on that axis the key
    // is left to the browser, so the window can still scroll.
    const arrows: Record<string, [number, number, "canPanX" | "canPanY"]> = {
      ArrowLeft: [ARROW_STEP_PX, 0, "canPanX"],
      ArrowRight: [-ARROW_STEP_PX, 0, "canPanX"],
      ArrowUp: [0, ARROW_STEP_PX, "canPanY"],
      ArrowDown: [0, -ARROW_STEP_PX, "canPanY"],
    };
    const arrow = Object.hasOwn(arrows, event.key) ? arrows[event.key] : undefined;
    if (arrow) {
      if (!limitsRef.current[arrow[2]]) return;
      moveTo(panBy(viewportAt(performance.now()), viewBox(), arrow[0], arrow[1]), false);
    } else if (event.key === "+" || event.key === "=") zoomStep(ZOOM_STEP);
    else if (event.key === "-" || event.key === "_") zoomStep(1 / ZOOM_STEP);
    else if (event.key === "0") showWholeScene();
    else return;
    event.preventDefault();
  };

  const setBox = useCallback(
    (node: HTMLDivElement | null) => {
      wrapRef.current = node;
      if (typeof boxRef === "function") boxRef(node);
      else if (boxRef) boxRef.current = node;
    },
    [boxRef],
  );

  return (
    // The box takes the keys, the wheel, the pointers and the fingers: with the whole scene showing, the canvas is only
    // as tall as the room, and a touch above or below it belongs to the scene as well. It draws no focus ring of its
    // own: the parent cuts off what lies outside the box, and draws the ring around it while the box has `:focus-visible`.
    <div
      ref={setBox}
      role="group"
      aria-label={sceneLabel}
      tabIndex={0}
      data-slot="pixel-scene"
      className={cn("relative min-h-0 w-full outline-none", fill ? "flex-1" : "shrink")}
      style={{ touchAction }}
      onKeyDown={onKeyDown}
      // The browser's menu does not open over the scene: the right button drags it.
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => {
        if (event.pointerType === "touch") touchEnd(event, false);
        else endDrag(event, true);
      }}
      onPointerCancel={(event) => {
        if (event.pointerType === "touch") touchEnd(event, true);
        else endDrag(event, false);
      }}
      onLostPointerCapture={(event) => {
        // After a finger has come up this is its last word, and changes nothing. Before that the finger is gone.
        if (event.pointerType === "touch") {
          touchEnd(event, true);
          return;
        }
        // Chromium lets go of the pointer when another button is clicked in the middle of a drag. The drag's own
        // button is still down then, so the drag takes the pointer again and goes on, as it does in Firefox.
        const drag = dragRef.current;
        if (drag && drag.id === event.pointerId && (event.buttons & drag.held) !== 0 && capture(event)) return;
        endDrag(event, false);
      }}
      onClick={(event) => {
        if (!onScene(event.target)) return;
        if (skipClickRef.current) {
          skipClickRef.current = false;
          return;
        }
        // Another button clicked in the middle of a drag, or a finger still on the scene: that goes on, and selects nobody.
        if (dragRef.current?.moved || gesture.fingers > 0) return;
        // A mouse press on the scene that is released over a zoom button ends in a click on the box as well, the
        // nearest element that holds both places: nobody behind a button is selected.
        const column = buttonsShow ? zoomButtonsRect(boxHeight, covered.bottom, largeButtons) : null;
        const at = boxPoint(event.clientX, event.clientY);
        if (column && at.sx >= column.x && at.sx <= column.x + column.w && at.sy >= column.y && at.sy <= column.y + column.h) return;
        const keys = hits(event.clientX, event.clientY);
        if (keys.length > 0) onAgentsSelect?.(keys);
      }}
      onMouseMove={(event) => {
        if (onScene(event.target)) event.currentTarget.style.cursor = cursorAt(event);
      }}
    >
      <canvas ref={canvasRef} className="absolute left-0 top-0 block w-full" style={{ touchAction }} aria-hidden="true" data-testid="pixel-canvas" />
      <span className="pointer-events-none absolute left-2 top-2 rounded bg-background/80 px-2 py-0.5 text-xs text-muted-foreground">
        {countText}
      </span>
      {zoomLabels && buttonsShow && (
        <SceneZoomButtons
          labels={zoomLabels}
          limits={zoomLimits}
          large={largeButtons}
          coveredBottom={covered.bottom}
          onZoomIn={() => zoomStep(ZOOM_STEP)}
          onZoomOut={() => zoomStep(1 / ZOOM_STEP)}
          onWholeScene={showWholeScene}
        />
      )}
    </div>
  );
}
