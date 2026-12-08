"use client";

import { useTranslations } from "next-intl";
import type { PanelResizeHandleProps as HandleProps } from "@/hooks/use-resizable-panel-width";
import { cn } from "@/lib/utils";

export interface PanelResizeHandleProps extends HandleProps {
  /** id of the panel this handle resizes. */
  "aria-controls"?: string;
  className?: string;
}

/**
 * WAI-ARIA window splitter on the left edge of a right-anchored side panel.
 * The panel must be positioned (`fixed`/`relative`); render only when `isResizable`.
 */
export function PanelResizeHandle({ className, ...props }: PanelResizeHandleProps) {
  const t = useTranslations("common");
  return (
    <div
      {...props}
      aria-label={t("resizePanel")}
      data-testid="panel-resize-handle"
      className={cn(
        "group absolute inset-y-0 left-0 z-10 w-2 -translate-x-1/2 cursor-col-resize touch-none select-none",
        "focus-visible:outline-none",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-transparent transition-colors group-hover:bg-primary/60 group-focus-visible:w-0.5 group-focus-visible:bg-primary group-active:bg-primary"
      />
    </div>
  );
}
