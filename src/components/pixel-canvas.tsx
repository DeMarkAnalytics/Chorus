"use client";

import { useRef, useEffect, useCallback, type MouseEvent } from "react";
import {
  SCENE_H,
  SCENE_W,
  TOP_BAR_H,
  slotRect,
  type PlacedAgent,
} from "@/lib/pixel-scene-layout";
import {
  drawAgent,
  drawAgentLabel,
  drawAgentSelection,
  drawSceneBackground,
  drawTopBar,
  type SceneLabels,
} from "@/lib/pixel-scene-art";

import { SceneMotion, type SceneSprite } from "@/lib/pixel-scene-motion";

// ────────────────────────── Types ──────────────────────────

export type EffectType = "bulb" | "document" | "stars" | "flash";

export interface PixelCanvasEffect {
  type: EffectType;
  agentKey?: string;
}

export interface PixelCanvasProps {
  agents: PlacedAgent[];
  projectName: string;
  // Top-bar agent count, already translated.
  countText: string;
  labels: SceneLabels;
  collapsed?: boolean;
  effects?: PixelCanvasEffect[];
  onEffectsConsumed?: () => void;
  onAgentSelect?: (key: string) => void;
  selectedKey?: string;
}

// ────────────────────────── Constants ──────────────────────────

const SCALE = 2;
const FRAME_MS = 300;

export interface ActiveEffect {
  type: EffectType;
  agentKey?: string;
  elapsed: number;
  duration: number;
}

const EFFECT_DURATIONS: Record<EffectType, number> = {
  bulb: 2000,
  document: 1500,
  stars: 2500,
  flash: 400,
};

function renderEffects(ctx: CanvasRenderingContext2D, effects: ActiveEffect[], agents: PlacedAgent[]) {
  for (const eff of effects) {
    const progress = eff.elapsed / eff.duration;
    // An effect for an agent no longer in the scene is skipped; one with no agent plays at the centre.
    const agent = eff.agentKey === undefined ? undefined : agents.find((a) => a.key === eff.agentKey);
    if (eff.agentKey !== undefined && !agent) continue;
    const cx = agent?.slot.x ?? SCENE_W / 2;
    const topY = (agent?.slot.y ?? SCENE_H / 2) - 18;

    switch (eff.type) {
      case "bulb": {
        const alpha = progress < 0.1 ? progress / 0.1 : progress > 0.8 ? (1 - progress) / 0.2 : 1;
        const by = topY - 14 - Math.sin(progress * Math.PI * 4) * 2;
        ctx.fillStyle = `rgba(255, 220, 50, ${alpha * 0.3})`;
        ctx.beginPath();
        ctx.arc(cx, by, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(255, 230, 80, ${alpha})`;
        ctx.beginPath();
        ctx.arc(cx, by, 4, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case "document": {
        const curX = SCENE_W + (cx - SCENE_W) * Math.min(progress * 2, 1);
        const curY = topY - 10 + Math.sin(progress * Math.PI) * -15;
        ctx.globalAlpha = progress > 0.8 ? (1 - progress) / 0.2 : 1;
        ctx.fillStyle = "#f8f8f0";
        ctx.fillRect(curX, curY, 8, 10);
        ctx.fillStyle = "#ccc";
        ctx.fillRect(curX + 1.5, curY + 2, 5, 1);
        ctx.fillRect(curX + 1.5, curY + 4, 4, 1);
        ctx.globalAlpha = 1;
        break;
      }
      case "stars": {
        const alpha = progress > 0.7 ? (1 - progress) / 0.3 : 1;
        const colors = ["#FFD700", "#FF6B6B", "#4ECDC4", "#A78BFA"];
        for (let i = 0; i < 8; i++) {
          const angle = (i / 8) * Math.PI * 2 + progress * Math.PI * 3;
          const radius = 10 + progress * 15;
          ctx.fillStyle = colors[i % colors.length];
          ctx.globalAlpha = alpha * (0.5 + Math.sin(progress * Math.PI * 6 + i) * 0.5);
          ctx.fillRect(cx + Math.cos(angle) * radius - 1, topY + 9 + Math.sin(angle) * radius - 1, 2, 2);
        }
        ctx.globalAlpha = 1;
        break;
      }
      case "flash": {
        const alpha = progress < 0.3 ? progress / 0.3 : (1 - progress) / 0.7;
        ctx.fillStyle = `rgba(255, 255, 255, ${alpha * 0.6})`;
        ctx.fillRect(0, TOP_BAR_H, SCENE_W, SCENE_H - TOP_BAR_H);
        break;
      }
    }
  }
}

/** Paint one frame. `agents` must be in draw order, as `placeAgents` returns them. */
export function paintScene(
  ctx: CanvasRenderingContext2D,
  background: CanvasImageSource | null,
  labels: SceneLabels,
  agents: SceneSprite[],
  projectName: string,
  countText: string,
  frame: number,
  effects: ActiveEffect[] = [],
  selectedKey?: string,
) {
  ctx.save();
  ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  if (background) ctx.drawImage(background, 0, 0, SCENE_W, SCENE_H);
  else drawSceneBackground(ctx, labels);
  for (const agent of agents) {
    if (agent.key === selectedKey) drawAgentSelection(ctx, agent);
    drawAgent(ctx, agent, frame);
  }
  const labelsByAgent = agents.map((agent) => drawAgentLabel(ctx, agent));
  drawTopBar(ctx, projectName, countText);
  renderEffects(ctx, effects, agents);
  ctx.restore();
  return labelsByAgent;
}

// ────────────────────────── Component ──────────────────────────

export function PixelCanvas({
  agents,
  projectName,
  countText,
  labels,
  collapsed = false,
  effects,
  onEffectsConsumed,
  onAgentSelect,
  selectedKey,
}: PixelCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  // Repaint only when something visible changed.
  const dirtyRef = useRef(true);
  const backgroundRef = useRef<HTMLCanvasElement | null>(null);
  const animFrameRef = useRef(0);
  const lastTimeRef = useRef(0);
  const frameTimerRef = useRef(0);
  const frameRef = useRef(0);

  const motionRef = useRef(new SceneMotion());
  const paintedRef = useRef<SceneSprite[]>([]);
  const labelsByAgentRef = useRef<ReturnType<typeof paintScene>>([]);
  const projectNameRef = useRef(projectName);
  const countTextRef = useRef(countText);
  const labelsRef = useRef(labels);
  const selectedKeyRef = useRef(selectedKey);
  const collapsedRef = useRef(collapsed);
  const activeEffectsRef = useRef<ActiveEffect[]>([]);

  useEffect(() => {
    const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    function syncMotion() {
      motionRef.current.update(agents, performance.now(), prefersReducedMotion?.matches ?? false);
      dirtyRef.current = true;
    }
    syncMotion();
    prefersReducedMotion?.addEventListener("change", syncMotion);
    projectNameRef.current = projectName;
    countTextRef.current = countText;
    labelsRef.current = labels;
    selectedKeyRef.current = selectedKey;
    collapsedRef.current = collapsed;
    return () => prefersReducedMotion?.removeEventListener("change", syncMotion);
  }, [agents, projectName, countText, labels, collapsed, selectedKey]);

  useEffect(() => {
    if (!effects || effects.length === 0) return;
    for (const eff of effects) {
      activeEffectsRef.current.push({
        type: eff.type,
        agentKey: eff.agentKey,
        elapsed: 0,
        duration: EFFECT_DURATIONS[eff.type],
      });
    }
    onEffectsConsumed?.();
  }, [effects, onEffectsConsumed]);

  // The static scene is drawn into an offscreen canvas, again only when the labels change.
  useEffect(() => {
    const bg = document.createElement("canvas");
    bg.width = SCENE_W;
    bg.height = SCENE_H;
    const bgCtx = bg.getContext("2d");
    if (!bgCtx) return;
    drawSceneBackground(bgCtx, labels);
    backgroundRef.current = bg;
    dirtyRef.current = true;
  }, [labels]);

  const draw = useCallback((ctx: CanvasRenderingContext2D, now: number) => {
    paintedRef.current = motionRef.current.frame(now);
    labelsByAgentRef.current = paintScene(
      ctx,
      backgroundRef.current,
      labelsRef.current,
      paintedRef.current,
      projectNameRef.current,
      countTextRef.current,
      frameRef.current,
      activeEffectsRef.current,
      selectedKeyRef.current,
    );
    dirtyRef.current = false;
  }, []);

  const loop = useCallback(
    (now: number) => {
      const delta = now - lastTimeRef.current;
      lastTimeRef.current = now;
      if (!collapsedRef.current) {
        frameTimerRef.current += delta;
        if (frameTimerRef.current >= FRAME_MS) {
          frameTimerRef.current = 0;
          frameRef.current = (frameRef.current + 1) % 2;
          dirtyRef.current = true;
        }
        const effs = activeEffectsRef.current;
        if (effs.length > 0) dirtyRef.current = true;
        for (let i = effs.length - 1; i >= 0; i--) {
          effs[i].elapsed += delta;
          if (effs[i].elapsed >= effs[i].duration) effs.splice(i, 1);
        }
        if (motionRef.current.walking) dirtyRef.current = true;
        const ctx = ctxRef.current;
        if (ctx && dirtyRef.current) draw(ctx, now);
      }
      animFrameRef.current = requestAnimationFrame(loop);
    },
    [draw],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    ctxRef.current = ctx;
    ctx.imageSmoothingEnabled = false;
    lastTimeRef.current = performance.now();
    draw(ctx, lastTimeRef.current);
    animFrameRef.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(animFrameRef.current);
  }, [draw, loop]);

  function hitAgent(event: MouseEvent<HTMLCanvasElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * SCENE_W / bounds.width;
    const y = (event.clientY - bounds.top) * SCENE_H / bounds.height;
    const contains = (rect: ReturnType<typeof slotRect>) =>
      x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
    const sprites = paintedRef.current;
    // Labels are painted above every sprite. Within each layer, the last drawn wins.
    const labelIndex = labelsByAgentRef.current.findLastIndex((bounds) => bounds && contains(bounds));
    return sprites[labelIndex] ?? sprites.findLast((sprite) => contains(slotRect(sprite.slot)));
  }

  return (
    <canvas
      ref={canvasRef}
      width={SCENE_W * SCALE}
      height={SCENE_H * SCALE}
      className="w-full"
      aria-hidden="true"
      onClick={(event) => {
        const sprite = hitAgent(event);
        if (sprite) onAgentSelect?.(sprite.key);
      }}
      onMouseMove={(event) => {
        event.currentTarget.style.cursor = onAgentSelect && hitAgent(event) ? "pointer" : "";
      }}
      data-testid="pixel-canvas"
      style={{ imageRendering: "pixelated", aspectRatio: `${SCENE_W} / ${SCENE_H}` }}
    />
  );
}
