"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { PRESET_ORDER, switchPreset, type SchedulePreset } from "@/lib/cron-presets";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { CronField, CronFieldName, CronModel } from "@/lib/cron-model";

type FieldKind = CronField["kind"];

/** Picker values per field. Day of week is 0-6 (Sunday first), as `parseCronModel` reports it. */
const FIELD_VALUES: Record<CronFieldName, number[]> = {
  minute: Array.from({ length: 60 }, (_, i) => i),
  hour: Array.from({ length: 24 }, (_, i) => i),
  dayOfMonth: Array.from({ length: 31 }, (_, i) => i + 1),
  month: Array.from({ length: 12 }, (_, i) => i + 1),
  dayOfWeek: [1, 2, 3, 4, 5, 6, 0],
};

const FIELDS: CronFieldName[] = ["minute", "hour", "dayOfMonth", "month", "dayOfWeek"];

const GRID: Record<CronFieldName, string> = {
  minute: "grid-cols-10",
  hour: "grid-cols-8 sm:grid-cols-12",
  dayOfMonth: "grid-cols-7",
  month: "grid-cols-4 sm:grid-cols-6",
  dayOfWeek: "grid-cols-4 sm:grid-cols-7",
};

/** Builder default for a new schedule: every weekday at 9:00 AM. */
export const DEFAULT_BUILDER_CRON = "0 9 * * 1-5";

/** croner's largest accepted step per field, so any stored step the parser models can be shown and re-entered. */
const MAX_STEP: Record<CronFieldName, number> = { minute: 60, hour: 24, dayOfMonth: 31, month: 12, dayOfWeek: 7 };

function clampStep(text: string, field: CronFieldName): number {
  const step = Math.trunc(Number(text));
  if (!Number.isFinite(step) || step < 1) return 1;
  return Math.min(step, MAX_STEP[field]);
}

const OTHER_DAY_FIELD: Partial<Record<CronFieldName, CronFieldName>> = {
  dayOfMonth: "dayOfWeek",
  dayOfWeek: "dayOfMonth",
};

/**
 * Sets one field. Day of month and day of week cannot both be restricted in the
 * builder (croner would OR them), so restricting one resets the other to "any".
 */
export function withField(model: CronModel, name: CronFieldName, field: CronField): CronModel {
  const next = { ...model, [name]: field };
  const other = OTHER_DAY_FIELD[name];
  if (other && field.kind !== "any" && next[other].kind !== "any") next[other] = { kind: "any" };
  return next;
}

/** Keeps the typed text while editing and commits in-range steps; required/min/max block submitting any other draft. */
function StepInput({ id, field, step, min = 1, onCommit }: {
  id: string;
  field: CronFieldName;
  step: number;
  min?: number;
  onCommit: (step: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      id={id}
      type="number"
      min={min}
      max={MAX_STEP[field]}
      required
      className="h-8 w-20"
      value={draft ?? step}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const value = Number(text);
        if (text !== "" && Number.isInteger(value) && value >= min && value <= MAX_STEP[field]) onCommit(value);
      }}
      onBlur={() => {
        if (draft !== null) onCommit(Math.max(min, clampStep(draft, field)));
        setDraft(null);
      }}
    />
  );
}

const pad2 = (value: number) => String(value).padStart(2, "0");

const SELECTED = "data-[state=on]:bg-primary data-[state=on]:text-primary-foreground";

function ValueGrid({ field, values, single = false, onChange }: {
  field: CronFieldName;
  values: number[];
  single?: boolean;
  onChange: (values: number[]) => void;
}) {
  const t = useTranslations("schedules.builder");
  const format = useFormatter();

  function valueLabel(name: CronFieldName, value: number): string {
    switch (name) {
      case "minute":
        return `:${pad2(value)}`;
      case "hour":
        return pad2(value);
      case "dayOfMonth":
        return String(value);
      case "month":
        return format.dateTime(new Date(Date.UTC(2000, value - 1, 1)), { month: "short", timeZone: "UTC" });
      case "dayOfWeek":
        // 2000-01-02 was a Sunday.
        return format.dateTime(new Date(Date.UTC(2000, 0, 2 + value)), { weekday: "short", timeZone: "UTC" });
    }
  }

  function select(value: string | string[]) {
    if (!value.length) return;
    onChange(Array.isArray(value) ? value.map(Number).sort((a, b) => a - b) : [Number(value)]);
  }

  const selection = single
    ? { type: "single" as const, value: String(values[0]) }
    : { type: "multiple" as const, value: values.map(String) };

  return (
    <ToggleGroup {...selection} onValueChange={select} aria-label={t(`fields.${field}`)}
      spacing={1} variant="outline" className={`grid ${GRID[field]} w-full`}>
      {FIELD_VALUES[field].map((value) => (
        <ToggleGroupItem key={value} value={String(value)}
          className={`${field === "hour" ? "h-6 px-0.5" : "h-7 px-1"} text-xs tabular-nums ${SELECTED}`}>
          {valueLabel(field, value)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

interface ScheduleBuilderProps {
  idPrefix: string;
  model: CronModel;
  onChange: (model: CronModel) => void;
}

export function ScheduleBuilder({ idPrefix, model, onChange }: ScheduleBuilderProps) {
  const t = useTranslations("schedules.builder");
  function setKind(name: CronFieldName, kind: FieldKind) {
    const current = model[name];
    if (current.kind === kind) return;
    if (kind === "any") onChange(withField(model, name, { kind: "any" }));
    else if (kind === "every") onChange(withField(model, name, { kind: "every", step: 2 }));
    else onChange(withField(model, name, { kind: "values", values: [FIELD_VALUES[name][0]] }));
  }

  return (
    <div className="space-y-4" role="group" aria-label={t("label")}>
      {FIELDS.map((name) => {
        const field = model[name];
        const modeId = `${idPrefix}-${name}-mode`;
        const stepId = `${idPrefix}-${name}-step`;
        return (
          <div key={name} className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Label htmlFor={modeId} className="w-32 shrink-0">{t(`fields.${name}`)}</Label>
              <Select value={field.kind} onValueChange={(value: FieldKind) => setKind(name, value)}>
                <SelectTrigger id={modeId} className="w-48" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="z-[120]">
                  <SelectItem value="any">{t(`any.${name}`)}</SelectItem>
                  <SelectItem value="every">{t(`every.${name}`)}</SelectItem>
                  <SelectItem value="values">{t(`values.${name}`)}</SelectItem>
                </SelectContent>
              </Select>
              {field.kind === "every" && (
                <div className="flex items-center gap-2">
                  <Label htmlFor={stepId} className="sr-only">{t(`stepLabel.${name}`)}</Label>
                  <StepInput
                    id={stepId}
                    field={name}
                    step={field.step}
                    onCommit={(step) => onChange(withField(model, name, { kind: "every", step }))}
                  />
                  <span className="text-sm text-muted-foreground">{t(`stepUnit.${name}`)}</span>
                </div>
              )}
            </div>
            {field.kind === "values" && (
              <ValueGrid field={name} values={field.values}
                onChange={(values) => onChange(withField(model, name, { kind: "values", values }))}
              />
            )}
          </div>
        );
      })}
      <p className="text-xs text-muted-foreground">{t("dayHint")}</p>
    </div>
  );
}

interface PresetScheduleBuilderProps {
  idPrefix: string;
  preset: SchedulePreset;
  model: CronModel;
  onChange: (next: { preset: SchedulePreset; model: CronModel }) => void;
}

export function PresetScheduleBuilder({ idPrefix, preset, model, onChange }: PresetScheduleBuilderProps) {
  const t = useTranslations("schedules.builder");
  const stepField = preset === "hour" ? "minute" : "hour";

  return (
    <div className="space-y-4">
      <ToggleGroup type="single" value={preset} aria-label={t("presetLabel")}
        spacing={0.5} size="sm" className="w-full flex-wrap border bg-background p-0.5"
        onValueChange={(value) => {
          if (!value) return;
          const to = value as SchedulePreset;
          onChange({ preset: to, model: switchPreset(model, to) });
        }}>
        {[...PRESET_ORDER, "custom" as const].map((type) => (
          <ToggleGroupItem key={type} value={type} className={`flex-1 rounded-sm px-2 ${SELECTED}`}>{t(`presets.${type}`)}</ToggleGroupItem>
        ))}
      </ToggleGroup>
      {preset === "custom" ? (
        <ScheduleBuilder idPrefix={idPrefix} model={model} onChange={(model) => onChange({ preset, model })} />
      ) : FIELDS.map((name) => {
        // switchPreset leaves exactly the hidden fields unrestricted.
        const field = model[name];
        if (field.kind === "any") return null;
        const update = (next: CronField) => onChange({ preset, model: withField(model, name, next) });
        const stepId = `${idPrefix}-${name}-step`;
        return (
          <div key={name} className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{t(`fields.${name}`)}</span>
              {name === stepField && (
                <ToggleGroup type="single" value={field.kind} aria-label={t(`every.${name}`)}
                  size="sm" spacing={1} variant="outline"
                  onValueChange={(kind) => {
                    if (kind === "every") update({ kind, step: 2 });
                    if (kind === "values") update({ kind, values: [name === "hour" ? 9 : 0] });
                  }}>
                  <ToggleGroupItem value="values" className={SELECTED}>{t("chosen")}</ToggleGroupItem>
                  <ToggleGroupItem value="every" className={SELECTED}>{t("everyN")}</ToggleGroupItem>
                </ToggleGroup>
              )}
              {field.kind === "every" && (
                <>
                  <Label htmlFor={stepId} className="sr-only">{t(`stepLabel.${name}`)}</Label>
                  <StepInput id={stepId} field={name} step={field.step} min={2}
                    onCommit={(step) => update({ kind: "every", step })} />
                  <span className="text-sm text-muted-foreground">{t(`stepUnit.${name}`)}</span>
                </>
              )}
            </div>
            {field.kind === "values" && (
              <ValueGrid field={name} values={field.values} single={name === "minute" && preset !== "hour"}
                onChange={(values) => update({ kind: "values", values })} />
            )}
          </div>
        );
      })}
    </div>
  );
}
