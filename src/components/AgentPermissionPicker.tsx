"use client";

import { Info } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { computeEffectivePermissions, limitDesignPermissions } from "@/lib/authz/permissions";
import { ROLE_PRESETS, type PresetKey } from "@/lib/authz/presets";
import {
  ACTIONS,
  RESOURCES,
  type Action,
  type Permission,
  type Resource,
} from "@/lib/authz/types";

const PRESET_LABEL_KEY: Record<PresetKey | "custom", string> = {
  admin_agent: "agent.permissions.presetAdmin",
  designer_agent: "agent.permissions.presetDesigner",
  pm_agent: "agent.permissions.presetPm",
  developer_agent: "agent.permissions.presetDev",
  custom: "agent.permissions.presetCustom",
};

const PRESET_HELP_KEY: Record<PresetKey | "custom", string | undefined> = {
  admin_agent: "agent.permissions.help.admin",
  designer_agent: "agent.permissions.help.designer",
  pm_agent: "agent.permissions.help.pm",
  developer_agent: "agent.permissions.help.dev",
  custom: "agent.permissions.help.custom",
};

const PRESET_CHOICES: readonly (PresetKey | "custom")[] = [
  "admin_agent",
  "pm_agent",
  "developer_agent",
  "designer_agent",
  "custom",
];
const UNKNOWN_OWNER_DESIGN_PERMISSIONS: readonly Permission[] = ["design:read"];

type SelectedPreset = PresetKey | "custom";

export interface AgentPermissionPickerChange {
  preset: SelectedPreset;
  roles: string[];
  permissions: string[];
}

export interface AgentPermissionPickerProps {
  preset: PresetKey | "custom" | null;
  permissions: Permission[];
  /** Null while the owner's design permissions are unavailable. */
  ownerDesignPermissions: readonly Permission[] | null;
  onChange: (next: AgentPermissionPickerChange) => void;
  readOnly?: boolean;
}

function perm(resource: Resource, action: Action): Permission {
  return `${resource}:${action}` as Permission;
}

export function AgentPermissionPicker({
  preset,
  permissions,
  ownerDesignPermissions,
  onChange,
  readOnly = false,
}: AgentPermissionPickerProps) {
  const t = useTranslations();
  const ownerLimitId = useId();
  const allowedDesign = ownerDesignPermissions ?? UNKNOWN_OWNER_DESIGN_PERMISSIONS;
  const presetHelp = { ...PRESET_HELP_KEY };
  let ownerLimitKey: string | undefined;
  if (!ownerDesignPermissions) {
    presetHelp.admin_agent = undefined;
    presetHelp.designer_agent = undefined;
  } else if (!ownerDesignPermissions.includes("design:admin")) {
    if (ownerDesignPermissions.includes("design:write")) {
      presetHelp.admin_agent = "agent.permissions.help.adminDesignWrite";
      ownerLimitKey = "agent.permissions.ownerLimit.designWrite";
    } else {
      presetHelp.admin_agent = "agent.permissions.help.adminViewOnly";
      presetHelp.designer_agent = "agent.permissions.help.designerViewOnly";
      ownerLimitKey = "agent.permissions.ownerLimit.viewOnly";
    }
  }

  const selectedPreset: SelectedPreset = preset ?? "custom";
  // What is stored, with the design levels it includes. `checked` is the part the owner can pass on.
  const granted = computeEffectivePermissions([], selectedPreset === "custom" ? permissions : ROLE_PRESETS[selectedPreset]);
  const checked = limitDesignPermissions(granted, allowedDesign);

  function handlePresetChange(value: string) {
    if (value === "custom") {
      onChange({
        preset: "custom",
        roles: [],
        permissions: Array.from(granted),
      });
      return;
    }
    const key = value as PresetKey;
    if (!(key in ROLE_PRESETS)) return;
    onChange({
      preset: key,
      roles: [key],
      permissions: [],
    });
  }

  function handleToggle(resource: Resource, action: Action, next: boolean) {
    const p = perm(resource, action);
    const nextSet = new Set(granted);
    if (next) nextSet.add(p);
    // A design level includes the ones below it, so removing it removes those above it too.
    else if (resource === "design") ACTIONS.slice(ACTIONS.indexOf(action)).forEach((a) => nextSet.delete(perm(resource, a)));
    else nextSet.delete(p);
    onChange({
      preset: "custom",
      roles: [],
      permissions: Array.from(nextSet),
    });
  }

  return (
    <div data-testid="agent-permission-picker" className="space-y-4">
      <div className="space-y-1">
        <Label className="text-[13px] font-medium">
          {t("agent.permissions.title")}
        </Label>
        <p className="text-muted-foreground text-xs">
          {t("agent.permissions.description")}
        </p>
      </div>
      <div>
        <div className="mb-4 space-y-2">
          <Label htmlFor="agent-permission-preset">
            {t("agent.permissions.presetLabel")}
          </Label>
          <Select
            value={selectedPreset}
            onValueChange={handlePresetChange}
            disabled={readOnly}
          >
            <SelectTrigger
              id="agent-permission-preset"
              className="w-full"
              aria-label={t("agent.permissions.presetLabel")}
            >
              <SelectValue placeholder={t(PRESET_LABEL_KEY[selectedPreset])}>
                {t(PRESET_LABEL_KEY[selectedPreset])}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {PRESET_CHOICES.map((key) => (
                <SelectItem
                  key={key}
                  value={key}
                  textValue={t(PRESET_LABEL_KEY[key])}
                >
                  <div className="flex flex-col gap-0.5 py-0.5">
                    <span className="text-sm font-semibold">
                      {t(PRESET_LABEL_KEY[key])}
                    </span>
                    {presetHelp[key] && (
                      <span className="text-muted-foreground text-xs">
                        {t(presetHelp[key])}
                      </span>
                    )}
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div
          role="grid"
          aria-label={t("agent.permissions.title")}
          aria-describedby={ownerLimitKey ? ownerLimitId : undefined}
          className="overflow-hidden rounded-md border"
        >
          <div
            role="row"
            className="bg-muted/50 text-muted-foreground grid grid-cols-[1.5fr_repeat(3,1fr)] items-center gap-2 px-4 py-2 text-xs font-medium"
          >
            <div role="columnheader">{t("agent.permissions.resourceHeader")}</div>
            {ACTIONS.map((action) => (
              <div
                key={action}
                role="columnheader"
                className="text-center"
              >
                {t(`agent.permissions.actions.${action}`)}
              </div>
            ))}
          </div>
          {RESOURCES.map((resource) => (
            <div
              key={resource}
              role="row"
              className="border-t grid grid-cols-[1.5fr_repeat(3,1fr)] items-center gap-2 px-4 py-2 text-sm"
            >
              <div role="rowheader" className="font-medium">
                {t(`agent.permissions.resources.${resource}`)}
              </div>
              {ACTIONS.map((action) => {
                const p = perm(resource, action);
                const inputId = `perm-${resource}-${action}`;
                const disabled = readOnly ||
                  (resource === "design" && !allowedDesign.includes(p));
                return (
                  <div
                    key={action}
                    role="gridcell"
                    className="flex items-center justify-center"
                  >
                    <Checkbox
                      id={inputId}
                      checked={checked.has(p)}
                      disabled={disabled}
                      aria-label={`${t(
                        `agent.permissions.resources.${resource}`,
                      )} ${t(`agent.permissions.actions.${action}`)}`}
                      onCheckedChange={(v) => {
                        if (disabled) return;
                        handleToggle(resource, action, v === true);
                      }}
                    />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        {ownerLimitKey && (
          <p id={ownerLimitId} className="mt-2 flex items-start gap-2 text-xs text-muted-foreground">
            <Info className="size-3.5 shrink-0" aria-hidden="true" />
            {t(ownerLimitKey)}
          </p>
        )}
      </div>
    </div>
  );
}

export default AgentPermissionPicker;
