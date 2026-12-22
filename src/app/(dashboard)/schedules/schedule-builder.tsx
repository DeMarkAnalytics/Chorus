"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Plus, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
  minute: Array.from({ length: 12 }, (_, i) => i * 5),
  hour: Array.from({ length: 24 }, (_, i) => i),
  dayOfMonth: Array.from({ length: 31 }, (_, i) => i + 1),
  month: Array.from({ length: 12 }, (_, i) => i + 1),
  dayOfWeek: [1, 2, 3, 4, 5, 6, 0],
};

const FIELDS: CronFieldName[] = ["minute", "hour", "dayOfMonth", "month", "dayOfWeek"];

const GRID: Record<CronFieldName, string> = {
  minute: "grid-cols-6 sm:grid-cols-12",
  hour: "grid-cols-6 sm:grid-cols-8",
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

const SELECTED = "data-[state=on]:bg-primary data-[state=on]:text-primary-foreground";

function ValueGrid({ field, values, onChange }: {
  field: Exclude<CronFieldName, "minute">;
  values: number[];
  onChange: (values: number[]) => void;
}) {
  const t = useTranslations("schedules.builder");
  const format = useFormatter();

  function valueLabel(name: Exclude<CronFieldName, "minute">, value: number): string {
    switch (name) {
      case "hour":
        return format.dateTime(new Date(Date.UTC(2000, 0, 1, value)), { hour: "numeric", timeZone: "UTC" });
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
    onChange((value as string[]).map(Number).sort((a, b) => a - b));
  }

  return (
    <ToggleGroup type="multiple" value={values.map(String)} onValueChange={select} aria-label={t(`fields.${field}`)}
      spacing={1} variant="outline" className={`grid ${GRID[field]} w-full`}>
      {FIELD_VALUES[field].map((value) => (
        <ToggleGroupItem key={value} value={String(value)} className={`h-7 px-1 text-xs tabular-nums ${SELECTED}`}>
          {valueLabel(field, value)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

const minuteLabel = (minute: number) => `:${String(minute).padStart(2, "0")}`;

/** 5-minute grid plus a [+] input; minutes off the grid show as removable chips and the model keeps them. */
export function MinuteGrid({ values, mode, onChange }: {
  values: number[];
  mode: "multiple" | "single";
  onChange: (minutes: number[]) => void;
}) {
  const t = useTranslations("schedules.builder");
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [rejected, setRejected] = useState(false);
  const extras = values.filter((minute) => minute % 5 !== 0).sort((a, b) => a - b);
  const sorted = (minutes: number[]) => [...minutes].sort((a, b) => a - b);

  function selectGrid(value: string | string[]) {
    if (mode === "single") {
      if (value) onChange([Number(value)]);
      return;
    }
    const next = sorted([...(value as string[]).map(Number), ...extras]);
    if (next.length) onChange(next);
  }

  function remove(minute: number) {
    const rest = values.filter((value) => value !== minute);
    onChange(rest.length ? rest : [0]);
  }

  function commit() {
    const text = draft.trim();
    const minute = /^\d{1,2}$/.test(text) ? Number(text) : NaN;
    if (!(minute >= 0 && minute <= 59) || values.includes(minute)) {
      setRejected(true);
      return;
    }
    onChange(mode === "single" ? [minute] : sorted([...values, minute]));
    setDraft("");
    setRejected(false);
    if (mode === "single") setAdding(false);
  }

  const selection = mode === "single"
    ? { type: "single" as const, value: values.length === 1 && values[0] % 5 === 0 ? String(values[0]) : "" }
    : { type: "multiple" as const, value: values.filter((minute) => minute % 5 === 0).map(String) };

  return (
    <div className="space-y-1.5">
      <ToggleGroup {...selection} onValueChange={selectGrid} aria-label={t("fields.minute")}
        spacing={1} variant="outline" className={`grid ${GRID.minute} w-full`}>
        {FIELD_VALUES.minute.map((minute) => (
          <ToggleGroupItem key={minute} value={String(minute)} className={`h-7 px-1 text-xs tabular-nums ${SELECTED}`}>
            {minuteLabel(minute)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div className="flex flex-wrap items-center gap-1.5">
        {extras.map((minute) => (
          <Badge key={minute} className="gap-0.5 pr-0.5 tabular-nums">
            {minuteLabel(minute)}
            <button type="button" aria-label={t("minutes.remove", { minute: minuteLabel(minute) })}
              className="rounded-full p-0.5 hover:bg-primary-foreground/20" onClick={() => remove(minute)}>
              <X />
            </button>
          </Badge>
        ))}
        <Button type="button" variant="outline" size="icon-xs" aria-label={t("minutes.add")} aria-expanded={adding}
          onClick={() => {
            setAdding(!adding);
            setDraft("");
            setRejected(false);
          }}>
          <Plus />
        </Button>
        {adding && (
          <>
            <Input type="number" min={0} max={59} inputMode="numeric" autoFocus className="h-6 w-16 px-2 text-xs"
              aria-label={t("minutes.inputLabel")} aria-invalid={rejected || undefined}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setRejected(false);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                commit();
              }} />
            <Button type="button" variant="outline" size="xs" onClick={commit}>{t("minutes.confirm")}</Button>
            {rejected && <span role="alert" className="text-xs text-destructive">{t("minutes.invalid")}</span>}
          </>
        )}
      </div>
    </div>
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
            {field.kind === "values" && (name === "minute" ? (
              <MinuteGrid mode="multiple" values={field.values}
                onChange={(values) => onChange(withField(model, name, { kind: "values", values }))}
              />
            ) : (
              <ValueGrid field={name} values={field.values}
                onChange={(values) => onChange(withField(model, name, { kind: "values", values }))}
              />
            ))}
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
            {field.kind === "values" && (name === "minute" ? (
              <MinuteGrid mode={preset === "hour" ? "multiple" : "single"} values={field.values}
                onChange={(values) => update({ kind: "values", values })} />
            ) : (
              <ValueGrid field={name} values={field.values}
                onChange={(values) => update({ kind: "values", values })} />
            ))}
          </div>
        );
      })}
    </div>
  );
}
