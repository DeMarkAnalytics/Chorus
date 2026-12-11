"use client";

import { Grid2X2, List } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type ViewMode = "list" | "grid";

export const VIEW_MODES: readonly ViewMode[] = ["list", "grid"];

export interface ViewModeToggleLabels {
  /** Accessible name of the button group. */
  group?: string;
  list?: string;
  grid?: string;
}

export interface ViewModeToggleProps {
  value: ViewMode;
  onChange: (mode: ViewMode) => void;
  /** Overrides for the strings; each defaults to the `common` namespace. */
  labels?: ViewModeToggleLabels;
  className?: string;
}

/**
 * List/Grid view toggle shared by list pages. Markup and classes match the Agents toggle
 * (Projects' lacks the group role and `aria-pressed`). Hidden below `md`, where pages show a list.
 */
export function ViewModeToggle({ value, onChange, labels, className }: ViewModeToggleProps) {
  const t = useTranslations("common");
  const text = {
    group: labels?.group ?? t("viewMode"),
    list: labels?.list ?? t("listView"),
    grid: labels?.grid ?? t("gridView"),
  };

  return (
    <div
      role="group"
      aria-label={text.group}
      className={cn(
        "hidden self-center overflow-hidden rounded-lg border border-[#E5E2DC] dark:border-[#2a2a2e] md:flex",
        className,
      )}
    >
      {VIEW_MODES.map((mode) => {
        const Icon = mode === "list" ? List : Grid2X2;
        const active = value === mode;
        return (
          <Button
            key={mode}
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={active}
            onClick={() => onChange(mode)}
            className={cn(
              "flex items-center gap-1.5 rounded-none px-2.5 py-1.5 text-xs font-medium transition-colors",
              active ? "bg-secondary text-primary" : "text-[#9A9A9A] hover:text-muted-foreground",
            )}
          >
            <Icon aria-hidden="true" className="h-3.5 w-3.5" />
            {text[mode]}
          </Button>
        );
      })}
    </div>
  );
}
