"use client";

// "Design" section of the project settings General tab: the "Require a design for UI ideas" switch and the
// designer select. Controlled by the modal, which saves both with the tab's Save changes button.

import Link from "next/link";
import { useTranslations } from "next-intl";
import { AlertTriangle, Info } from "lucide-react";
import { AgentSelect } from "@/components/agent-select";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { ProjectDesignOptions } from "@/services/design-plugins/project-design.service";

export type ProjectDesignSaveError = "design_plugin_disabled" | "designer_not_eligible";

interface ProjectDesignSettingsProps {
  /** Null while the options are loading or could not be read; the controls are disabled then. */
  options: ProjectDesignOptions | null;
  requireDesign: boolean;
  designerAgentUuid: string;
  onRequireDesignChange: (next: boolean) => void;
  onDesignerChange: (agentUuid: string) => void;
  disabled: boolean;
  saveError: ProjectDesignSaveError | null;
}

export function ProjectDesignSettings({
  options,
  requireDesign,
  designerAgentUuid,
  onRequireDesignChange,
  onDesignerChange,
  disabled,
  saveError,
}: ProjectDesignSettingsProps) {
  const t = useTranslations("projectSettings.design");
  const locked = disabled || !options;
  const pluginMissing = !!options && !options.designPluginEnabled;
  // Without a plugin the setting can be turned off but not on. A stored "on" can still be put back before saving.
  const switchDisabled = locked || (pluginMissing && !requireDesign && !options.requireDesign);

  // A designer that lost a permission is no longer a candidate, but stays the stored choice.
  const stored = options?.designerAgent;
  const candidates = options?.designerCandidates ?? [];
  const agents = stored && !candidates.some((agent) => agent.uuid === stored.uuid) ? [stored, ...candidates] : candidates;

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="project-design-settings">
      <div>
        <h3 className="text-[14px] font-semibold text-foreground">{t("title")}</h3>
        <p className="mt-1 text-[12px] text-muted-foreground">{t("description")}</p>
      </div>

      <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-4">
        <div className="min-w-0 space-y-1">
          <Label htmlFor="require-design" className="text-[13px] font-medium text-foreground">
            {t("requireLabel")}
          </Label>
          <p id="require-design-description" className="text-[12px] leading-relaxed text-muted-foreground">
            {t("requireDescription")}
          </p>
        </div>
        <Switch
          id="require-design"
          checked={requireDesign}
          disabled={switchDisabled}
          onCheckedChange={onRequireDesignChange}
          aria-describedby={pluginMissing ? "require-design-description require-design-no-plugin" : "require-design-description"}
        />
      </div>

      {pluginMissing && (
        <div
          id="require-design-no-plugin"
          data-testid="design-no-plugin"
          className="flex items-start gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-[12px] text-muted-foreground"
        >
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <p className="min-w-0 leading-relaxed">
            {t("noPlugin")}{" "}
            <Link href="/settings/design-plugins" className="block font-medium text-primary hover:underline">
              {t("pluginLink")}
            </Link>
          </p>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <Label id="designer-label" className="text-[12px] font-medium text-muted-foreground">
          {t("designer")}
        </Label>
        <AgentSelect
          agents={agents}
          value={designerAgentUuid}
          onValueChange={onDesignerChange}
          placeholder={t("designerPlaceholder")}
          emptyLabel={t("noCandidates")}
          disabled={locked || !requireDesign}
          ariaLabel={t("designer")}
        />
        <p className="text-[12px] text-muted-foreground">{t("designerHint")}</p>
        {!!options && requireDesign && !designerAgentUuid && (
          <p
            data-testid="design-no-designer"
            className="flex items-center gap-1.5 text-[12px] text-[#B45309] dark:text-[#F2C26B]"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {t("noDesigner")}
          </p>
        )}
      </div>

      {saveError && (
        <p role="alert" className="text-[12px] text-destructive">
          {t(saveError === "design_plugin_disabled" ? "pluginDisabledOnSave" : "designerNotEligible")}
        </p>
      )}
    </div>
  );
}
