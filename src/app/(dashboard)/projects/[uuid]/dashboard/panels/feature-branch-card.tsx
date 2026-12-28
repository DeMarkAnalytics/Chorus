"use client";

// "Feature branch" on the tracker's idea panel (Overview tab), for ideas and themes.

import { useTranslations } from "next-intl";
import { GitBranch } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import type { FeatureBranchName as BranchName } from "@/services/idea-branches/feature-branch-name";
import type { IdeaFeatureBranch } from "@/services/idea-feature-branch.service";
import { FeatureBranchName } from "./feature-branch-name";

type Choice = "default" | "on" | "off";

const toChoice = (choice: boolean | null): Choice => (choice === null ? "default" : choice ? "on" : "off");
const fromChoice = (choice: Choice): boolean | null => (choice === "default" ? null : choice === "on");

const ITEM = "h-7 rounded-sm px-2.5 text-xs";
const ANSWER = "data-[state=on]:bg-primary data-[state=on]:text-primary-foreground";
// "Default" is not an own choice, so it is neutral when selected.
const DEFAULT = "data-[state=on]:bg-border data-[state=on]:text-foreground";
const TEXT = "text-[11px] leading-relaxed text-muted-foreground";

interface FeatureBranchCardProps {
  featureBranch: IdeaFeatureBranch;
  /** Null while the idea has no feature branch. */
  branchName: BranchName | null;
  /** The idea's tasks are in sets: each set then has a feature branch of its own. */
  hasSets?: boolean;
  canEdit: boolean;
  /** The choice that is being saved; undefined while nothing is. */
  saving: boolean | null | undefined;
  onChange: (choice: boolean | null) => void;
  onSaveName: (name: string | null) => Promise<boolean>;
}

export function FeatureBranchCard({ featureBranch, branchName, hasSets, canEdit, saving, onChange, onSaveName }: FeatureBranchCardProps) {
  const t = useTranslations("ideaTracker.featureBranch");
  const tShared = useTranslations("featureBranch");
  const { childDefault, source, theme, setByType } = featureBranch;
  const isTheme = childDefault !== null;
  const fixed = featureBranch.fixed && !isTheme;
  const editable = canEdit && !fixed;
  const isSaving = editable && saving !== undefined;
  const choice = isSaving ? saving : featureBranch.choice;
  const value = childDefault ?? featureBranch.enabled;
  const state = t(value ? "on" : "off");

  const describe = () => {
    if (fixed) return t("fixed");
    if (choice !== null) {
      const setBy = isSaving || setByType === "user" ? "person" : "agent";
      return t(editable ? `setBy.${setBy}` : `setByReadOnly.${setBy}`);
    }
    // What the default gives is only known once the cleared choice is stored.
    if (featureBranch.choice !== null) return t("saving");
    return source === "theme" ? t("fromTheme", { state, title: theme?.title ?? "" }) : t("fromProject", { state });
  };

  return (
    <div
      data-testid="feature-branch-card"
      className="mb-5 space-y-2 rounded-lg border border-[#EFEBE3] dark:border-[#2a2a2e] bg-background px-3.5 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span id="feature-branch-label" className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
          <GitBranch className="h-3.5 w-3.5 text-primary" aria-hidden />
          {t("label")}
        </span>
        {editable ? (
          // Stays enabled while saving, because a disabled button drops the keyboard focus.
          <ToggleGroup
            type="single"
            value={toChoice(choice)}
            aria-labelledby="feature-branch-label"
            aria-describedby="feature-branch-description feature-branch-state"
            aria-busy={isSaving}
            spacing={0.5}
            size="sm"
            className="shrink-0 border bg-background p-0.5"
            onValueChange={(next) => {
              // Radix sends "" when the selected item is pressed again; the choice stays then.
              if (next && !isSaving) onChange(fromChoice(next as Choice));
            }}
          >
            <ToggleGroupItem value="default" className={cn(ITEM, DEFAULT)}>{t("default")}</ToggleGroupItem>
            <ToggleGroupItem value="on" className={cn(ITEM, ANSWER)}>{t("on")}</ToggleGroupItem>
            <ToggleGroupItem value="off" className={cn(ITEM, ANSWER)}>{t("off")}</ToggleGroupItem>
          </ToggleGroup>
        ) : (
          <Badge variant="outline" className="shrink-0 text-xs font-medium">{state}</Badge>
        )}
      </div>
      <p id="feature-branch-state" aria-live="polite" className="text-[12px] leading-relaxed text-foreground [overflow-wrap:anywhere]">
        {describe()}
      </p>
      {branchName && !isTheme && <FeatureBranchName branch={branchName} workStarted={featureBranch.fixed} canEdit={canEdit} onSave={onSaveName} />}
      <p id="feature-branch-description" className={TEXT}>{t(isTheme ? "themeDescription" : hasSets ? "descriptionWithSets" : "description")}</p>
      <p className={TEXT}>{tShared("notFollowedYet")}</p>
    </div>
  );
}
