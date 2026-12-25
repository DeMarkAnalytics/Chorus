"use client";

// "Includes UI" on the tracker's idea panel (Overview tab) and on the idea panel a proposal opens from its source ideas.
// Rendered only in projects that require a design. The tracker's panel leaves it off themes; the proposal's shows it.

import { useTranslations } from "next-intl";
import { AppWindow } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

type Mark = "unset" | "yes" | "no";

const toMark = (includesUi: boolean | null): Mark => (includesUi === null ? "unset" : includesUi ? "yes" : "no");
const fromMark = (mark: Mark): boolean | null => (mark === "unset" ? null : mark === "yes");

const ITEM = "h-7 rounded-sm px-2.5 text-xs";
const ANSWER = "data-[state=on]:bg-primary data-[state=on]:text-primary-foreground";
// "Not set" is not an answer, so it is neutral when selected.
const UNSET = "data-[state=on]:bg-border data-[state=on]:text-foreground";

interface IncludesUiCardProps {
  includesUi: boolean | null;
  /** "user" | "agent"; null while the mark is not set. */
  setByType: string | null;
  canEdit: boolean;
  saving: boolean;
  onChange: (includesUi: boolean | null) => void;
}

export function IncludesUiCard({ includesUi, setByType, canEdit, saving, onChange }: IncludesUiCardProps) {
  const t = useTranslations("ideaTracker.includesUi");
  const mark = toMark(includesUi);
  const setBy = includesUi === null ? null : setByType === "user" ? "person" : "agent";

  return (
    <div
      data-testid="includes-ui-card"
      className="mb-5 space-y-2 rounded-lg border border-[#EFEBE3] dark:border-[#2a2a2e] bg-background px-3.5 py-3"
    >
      <div className="flex items-center justify-between gap-3">
        <span id="includes-ui-label" className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
          <AppWindow className="h-3.5 w-3.5 text-primary" aria-hidden />
          {t("label")}
        </span>
        {canEdit ? (
          <ToggleGroup
            type="single"
            value={mark}
            disabled={saving}
            aria-labelledby="includes-ui-label"
            spacing={0.5}
            size="sm"
            className="shrink-0 border bg-background p-0.5"
            onValueChange={(value) => {
              // Radix sends "" when the selected item is pressed again; the mark keeps its value then.
              if (value && value !== mark) onChange(fromMark(value as Mark));
            }}
          >
            <ToggleGroupItem value="unset" className={cn(ITEM, UNSET)}>{t("unset")}</ToggleGroupItem>
            <ToggleGroupItem value="yes" className={cn(ITEM, ANSWER)}>{t("yes")}</ToggleGroupItem>
            <ToggleGroupItem value="no" className={cn(ITEM, ANSWER)}>{t("no")}</ToggleGroupItem>
          </ToggleGroup>
        ) : (
          <Badge
            variant="outline"
            className={cn(
              "shrink-0 text-xs font-medium",
              mark === "unset" && "border-[#FDE68A] bg-[#FFFBEB] text-[#B45309] dark:border-[#4A3A14] dark:bg-[#2E2310] dark:text-[#F2C26B]",
            )}
          >
            {t(mark)}
          </Badge>
        )}
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">{t("description")}</p>
      {setBy && (
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {t(canEdit ? `setBy.${setBy}` : `setByReadOnly.${setBy}`)}
        </p>
      )}
    </div>
  );
}
