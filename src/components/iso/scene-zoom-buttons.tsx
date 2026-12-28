"use client";

import { useRef } from "react";
import { Fullscreen, Minus, Plus, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { ScreenRect } from "@/lib/iso/hit";
import type { ViewLimits } from "@/lib/iso/viewport";
import { cn } from "@/lib/utils";

/** Names of the three buttons, already translated: shown in the tooltip and read by screen readers. */
export interface SceneZoomLabels {
  zoomIn: string;
  zoomOut: string;
  wholeScene: string;
}

// The column, in CSS px: this far from the scene's left edge and from its bottom edge (or from the panel that lies
// along the bottom), with this much between two buttons. The class names below say the same.
const EDGE_PX = 8;
const GAP_PX = 6;
const SIZE_PX = { mouse: 32, finger: 44 };

/**
 * Where the three buttons are in a scene box `boxHeight` tall, in CSS px from its top left. Null when they are
 * hidden: a panel along the bottom leaves less of the scene than the column needs with its room below.
 */
export function zoomButtonsRect(boxHeight: number, coveredBottom: number, large: boolean): ScreenRect | null {
  const size = large ? SIZE_PX.finger : SIZE_PX.mouse;
  const h = 3 * size + 2 * GAP_PX;
  const covered = Math.max(0, coveredBottom);
  const open = boxHeight - covered;
  if (covered > 0 && open < h + EDGE_PX) return null;
  return { x: EDGE_PX, y: open - EDGE_PX - h, w: size, h };
}

interface SceneZoomButtonsProps {
  labels: SceneZoomLabels;
  limits: ViewLimits;
  // Buttons a finger can hit: 44 px with a 20 px icon, instead of 32 px with a 16 px icon.
  large?: boolean;
  // CSS px of the scene under a panel along its bottom edge: the buttons sit above it.
  coveredBottom?: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onWholeScene: () => void;
}

function ZoomButton({ icon: Icon, label, keyName, shortcut, enabled, large, onPress }: { icon: LucideIcon; label: string; keyName: string; shortcut: string; enabled: boolean; large: boolean; onPress: () => void }) {
  // The tooltip names a key, and is for the mouse and the keyboard. A finger's tap also moves the focus to the
  // button, which would open it: the focus that comes with the tap is kept from the tooltip. The tap ends with its
  // click, or when the browser takes the finger away. Some browsers move no focus for a tap, and the next focus by
  // the keyboard must open the tooltip.
  const byFingerRef = useRef(false);
  return (
    <Tooltip>
      <TooltipTrigger
        asChild
        onPointerDown={(event) => {
          byFingerRef.current = event.pointerType === "touch";
        }}
        onFocus={(event) => {
          if (byFingerRef.current) event.preventDefault();
        }}
        onBlur={() => {
          byFingerRef.current = false;
        }}
        onPointerCancel={() => {
          byFingerRef.current = false;
        }}
      >
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={label}
          aria-keyshortcuts={shortcut}
          // Not `disabled`: a button that reaches its limit while it has focus must keep the focus, and its tooltip.
          aria-disabled={!enabled}
          onClick={() => {
            byFingerRef.current = false;
            if (enabled) onPress();
          }}
          className={cn(
            // A solid surface in both themes: the room must never show through, also not on hover.
            "border-border bg-card shadow-sm hover:bg-accent dark:border-border dark:bg-card dark:hover:bg-accent",
            // The app's ring is hard to see on the room's colours: a ring in the text colour, set off by the background.
            "focus-visible:border-border focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2 focus-visible:ring-offset-background",
            !enabled && "cursor-default hover:bg-card dark:hover:bg-card",
            large && "size-11",
          )}
        >
          {/* Only the icon fades: a faded surface would let the room show through. */}
          <Icon aria-hidden="true" className={cn(large ? "size-5" : "size-4", !enabled && "opacity-40")} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right" className="flex items-center gap-2">
        {label}
        {/* A square key cap, as in the approved frame: with the usual padding alone a one-character key is a circle. */}
        <kbd className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[3px] border border-background/40 px-1 font-sans text-[11px] leading-none font-medium">{keyName}</kbd>
      </TooltipContent>
    </Tooltip>
  );
}

/** Zoom in, zoom out and whole scene, in one column at the bottom left of the scene, above a panel along its bottom. */
export function SceneZoomButtons({ labels, limits, large = false, coveredBottom = 0, onZoomIn, onZoomOut, onWholeScene }: SceneZoomButtonsProps) {
  return (
    <TooltipProvider>
      {/* The scene box sets the cursor of the scene, and its children inherit it: the gaps between the buttons keep the arrow. */}
      <div className="absolute left-2 flex cursor-default flex-col gap-1.5" style={{ bottom: EDGE_PX + Math.max(0, coveredBottom) }} data-testid="pixel-zoom-buttons">
        <ZoomButton icon={Plus} label={labels.zoomIn} keyName="+" shortcut="+" enabled={limits.canZoomIn} large={large} onPress={onZoomIn} />
        <ZoomButton icon={Minus} label={labels.zoomOut} keyName="−" shortcut="-" enabled={limits.canZoomOut} large={large} onPress={onZoomOut} />
        <ZoomButton icon={Fullscreen} label={labels.wholeScene} keyName="0" shortcut="0" enabled={!limits.whole} large={large} onPress={onWholeScene} />
      </div>
    </TooltipProvider>
  );
}
