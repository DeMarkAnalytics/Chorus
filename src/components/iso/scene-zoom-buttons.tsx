"use client";

import { Fullscreen, Minus, Plus, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { ViewLimits } from "@/lib/iso/viewport";
import { cn } from "@/lib/utils";

/** Names of the three buttons, already translated: shown in the tooltip and read by screen readers. */
export interface SceneZoomLabels {
  zoomIn: string;
  zoomOut: string;
  wholeScene: string;
}

interface SceneZoomButtonsProps {
  labels: SceneZoomLabels;
  limits: ViewLimits;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onWholeScene: () => void;
}

function ZoomButton({ icon: Icon, label, keyName, shortcut, enabled, onPress }: { icon: LucideIcon; label: string; keyName: string; shortcut: string; enabled: boolean; onPress: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={label}
          aria-keyshortcuts={shortcut}
          // Not `disabled`: a button that reaches its limit while it has focus must keep the focus, and its tooltip.
          aria-disabled={!enabled}
          onClick={() => {
            if (enabled) onPress();
          }}
          className={cn(
            // A solid surface in both themes: the room must never show through, also not on hover.
            "border-border bg-card shadow-sm hover:bg-accent dark:border-border dark:bg-card dark:hover:bg-accent",
            // The app's ring is hard to see on the room's colours: a ring in the text colour, set off by the background.
            "focus-visible:border-border focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2 focus-visible:ring-offset-background",
            !enabled && "cursor-default hover:bg-card dark:hover:bg-card",
          )}
        >
          {/* Only the icon fades: a faded surface would let the room show through. */}
          <Icon aria-hidden="true" className={cn("size-4", !enabled && "opacity-40")} />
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

/** Zoom in, zoom out and whole scene, in one column at the bottom left of the scene. */
export function SceneZoomButtons({ labels, limits, onZoomIn, onZoomOut, onWholeScene }: SceneZoomButtonsProps) {
  return (
    <TooltipProvider>
      <div className="absolute bottom-2 left-2 flex flex-col gap-1.5" data-testid="pixel-zoom-buttons">
        <ZoomButton icon={Plus} label={labels.zoomIn} keyName="+" shortcut="+" enabled={limits.canZoomIn} onPress={onZoomIn} />
        <ZoomButton icon={Minus} label={labels.zoomOut} keyName="−" shortcut="-" enabled={limits.canZoomOut} onPress={onZoomOut} />
        <ZoomButton icon={Fullscreen} label={labels.wholeScene} keyName="0" shortcut="0" enabled={!limits.whole} onPress={onWholeScene} />
      </div>
    </TooltipProvider>
  );
}
