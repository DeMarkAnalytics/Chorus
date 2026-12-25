"use client";

// "Branches" section of the project settings General tab. Controlled by the modal, which saves it with the tab's
// Save changes button.

import { useTranslations } from "next-intl";
import { Info } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

interface ProjectBranchSettingsProps {
  featureBranchPerIdea: boolean;
  onChange: (next: boolean) => void;
  disabled: boolean;
}

export function ProjectBranchSettings({ featureBranchPerIdea, onChange, disabled }: ProjectBranchSettingsProps) {
  const t = useTranslations("projectSettings.branches");
  const tShared = useTranslations("featureBranch");

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="project-branch-settings">
      <h3 className="text-[14px] font-semibold text-foreground">{t("title")}</h3>

      <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-4">
        <div className="min-w-0 space-y-1">
          <Label htmlFor="feature-branch-per-idea" className="text-[13px] font-medium text-foreground">
            {t("label")}
          </Label>
          <p id="feature-branch-per-idea-description" className="text-[12px] leading-relaxed text-muted-foreground">
            {t("description")}
          </p>
        </div>
        <Switch
          id="feature-branch-per-idea"
          checked={featureBranchPerIdea}
          disabled={disabled}
          onCheckedChange={onChange}
          aria-describedby="feature-branch-per-idea-description feature-branch-per-idea-note"
        />
      </div>

      <p
        id="feature-branch-per-idea-note"
        className="flex items-start gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-[12px] leading-relaxed text-muted-foreground"
      >
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
        {tShared("notFollowedYet")}
      </p>
    </div>
  );
}
