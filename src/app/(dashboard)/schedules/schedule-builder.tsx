"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Plus, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { PRESET_ORDER, switchPreset, type SchedulePreset } from "@/lib/cron-presets";
import { Input } from "@/components/ui/input";
import { isImeComposing } from "@/lib/ime";
import { cn } from "@/lib/utils";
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

const FIELDS: CronFieldName[] = ["hour", "minute", "dayOfMonth", "month", "dayOfWeek"];

const GRID: Record<CronFieldName, string> = {
  minute: "grid-cols-3 max-w-64",
  hour: "grid-cols-6 max-w-64",
  dayOfMonth: "grid-cols-7 sm:grid-cols-11",
  month: "grid-cols-4 sm:grid-cols-6",
  dayOfWeek: "grid-cols-4 sm:grid-cols-7",
};

const FIELDS_ROW = "flex flex-wrap items-start gap-x-4 gap-y-3";

/** Hours and minutes share a row until their basis widths no longer fit, then wrap. */
const FIELD_WIDTH: Record<CronFieldName, string> = {
  hour: "basis-64",
  minute: "grow basis-48",
  dayOfMonth: "basis-full",
  month: "basis-full",
  dayOfWeek: "basis-full",
};

const isTimeField = (name: CronFieldName) => name === "minute" || name === "hour";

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
      className="h-7 w-16 px-2 text-xs md:text-xs"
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
const ascending = (a: number, b: number) => a - b;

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
    onChange((value as string[]).map(Number).sort(ascending));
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

const minuteLabel = (minute: number) => `:${pad2(minute)}`;

/** 5-minute grid plus a [+] input; minutes off the grid show as removable chips and the model keeps them. */
function MinuteGrid({ values, mode, onChange }: {
  values: number[];
  mode: "multiple" | "single";
  onChange: (minutes: number[]) => void;
}) {
  const t = useTranslations("schedules.builder");
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [rejected, setRejected] = useState(false);
  const onGrid = values.filter((minute) => minute % 5 === 0);
  const extras = values.filter((minute) => minute % 5 !== 0).sort(ascending);

  function selectGrid(value: string | string[]) {
    if (mode === "single") {
      if (value) onChange([Number(value)]);
      return;
    }
    const next = [...(value as string[]).map(Number), ...extras].sort(ascending);
    if (next.length) onChange(next);
  }

  function remove(minute: number) {
    const rest = values.filter((value) => value !== minute);
    onChange(rest.length ? rest : [0]);
  }

  function commit() {
    const text = draft.trim();
    const minute = /^\d{1,2}$/.test(text) ? Number(text) : NaN;
    if (!(minute >= 0 && minute <= 59)) {
      setRejected(true);
      return;
    }
    if (values.includes(minute)) {
      // Single mode: the typed minute is already the choice, so there is nothing to add.
      if (mode === "single" && values.length === 1) closeInput();
      else setRejected(true);
      return;
    }
    onChange(mode === "single" ? [minute] : [...values, minute].sort(ascending));
    setDraft("");
    setRejected(false);
    if (mode === "single") setAdding(false);
  }

  function closeInput() {
    setAdding(false);
    setDraft("");
    setRejected(false);
  }

  const selection = mode === "single"
    ? { type: "single" as const, value: extras.length ? "" : String(values[0]) }
    : { type: "multiple" as const, value: onGrid.map(String) };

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
            <Button type="button" variant="ghost" size="icon-xs" className="size-4 rounded-full p-0 hover:bg-primary-foreground/20 hover:text-inherit"
              aria-label={t("minutes.remove", { minute: minuteLabel(minute) })} onClick={() => remove(minute)}>
              <X />
            </Button>
          </Badge>
        ))}
        <Button type="button" variant="outline" size="icon-xs" aria-label={t("minutes.add")} aria-expanded={adding}
          onClick={() => (adding ? closeInput() : setAdding(true))}>
          <Plus />
        </Button>
        {adding && (
          <>
            <Input type="number" step="any" inputMode="numeric" autoFocus className="h-6 w-16 px-2 text-xs"
              aria-label={t("minutes.inputLabel")} aria-invalid={rejected || undefined}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setRejected(false);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || isImeComposing(event)) return;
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
  /** For the dropdowns only: a disabled fieldset does not stop Radix opening them with the mouse. */
  selectsDisabled?: boolean;
  onChange: (model: CronModel) => void;
}

export function ScheduleBuilder({ idPrefix, model, selectsDisabled, onChange }: ScheduleBuilderProps) {
  const t = useTranslations("schedules.builder");
  function setKind(name: CronFieldName, kind: FieldKind) {
    const current = model[name];
    if (current.kind === kind) return;
    if (kind === "any") onChange(withField(model, name, { kind: "any" }));
    else if (kind === "every") onChange(withField(model, name, { kind: "every", step: 2 }));
    else onChange(withField(model, name, { kind: "values", values: [FIELD_VALUES[name][0]] }));
  }

  return (
    <div className="space-y-3" role="group" aria-label={t("label")}>
      <div className={FIELDS_ROW}>{FIELDS.map((name) => {
        const field = model[name];
        const modeId = `${idPrefix}-${name}-mode`;
        const stepId = `${idPrefix}-${name}-step`;
        return (
          <div key={name} className={`space-y-1.5 ${FIELD_WIDTH[name]}`}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Label htmlFor={modeId} className={cn("shrink-0 text-xs", !isTimeField(name) && "w-24")}>{t(`fields.${name}`)}</Label>
              <Select value={field.kind} disabled={selectsDisabled} onValueChange={(value: FieldKind) => setKind(name, value)}>
                <SelectTrigger id={modeId} className="px-2 text-xs data-[size=sm]:h-7" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="z-[120]">
                  <SelectItem value="any">{t(`any.${name}`)}</SelectItem>
                  <SelectItem value="every">{t(`every.${name}`)}</SelectItem>
                  <SelectItem value="values">{t(`values.${name}`)}</SelectItem>
                </SelectContent>
              </Select>
              {field.kind === "every" && (
                <div className="flex items-center gap-1.5">
                  <Label htmlFor={stepId} className="sr-only">{t(`stepLabel.${name}`)}</Label>
                  <StepInput
                    id={stepId}
                    field={name}
                    step={field.step}
                    onCommit={(step) => onChange(withField(model, name, { kind: "every", step }))}
                  />
                  <span className="text-xs text-muted-foreground">{t(`stepUnit.${name}`)}</span>
                </div>
              )}
            </div>
            {field.kind === "values" && (name === "minute" ? (
              <MinuteGrid key="multiple" mode="multiple" values={field.values}
                onChange={(values) => onChange(withField(model, name, { kind: "values", values }))}
              />
            ) : (
              <ValueGrid field={name} values={field.values}
                onChange={(values) => onChange(withField(model, name, { kind: "values", values }))}
              />
            ))}
          </div>
        );
      })}</div>
      <p className="text-xs text-muted-foreground">{t("dayHint")}</p>
    </div>
  );
}

interface PresetScheduleBuilderProps {
  idPrefix: string;
  preset: SchedulePreset;
  model: CronModel;
  selectsDisabled?: boolean;
  onChange: (next: { preset: SchedulePreset; model: CronModel }) => void;
}

export function PresetScheduleBuilder({ idPrefix, preset, model, selectsDisabled, onChange }: PresetScheduleBuilderProps) {
  const t = useTranslations("schedules.builder");
  const stepField = preset === "hour" ? "minute" : "hour";

  return (
    <div className="max-w-120 space-y-3">
      <ToggleGroup type="single" value={preset} aria-label={t("presetLabel")}
        spacing={0.5} size="sm" className="w-full flex-wrap border bg-background p-0.5"
        onValueChange={(value) => {
          if (!value) return;
          const to = value as SchedulePreset;
          onChange({ preset: to, model: switchPreset(model, to) });
        }}>
        {[...PRESET_ORDER, "custom" as const].map((type) => (
          <ToggleGroupItem key={type} value={type} className={`h-7 flex-1 rounded-sm px-2 text-xs ${SELECTED}`}>{t(`presets.${type}`)}</ToggleGroupItem>
        ))}
      </ToggleGroup>
      {preset === "custom" ? (
        <ScheduleBuilder idPrefix={idPrefix} model={model} selectsDisabled={selectsDisabled}
          onChange={(model) => onChange({ preset, model })} />
      ) : <div className={FIELDS_ROW}>{FIELDS.map((name) => {
        // switchPreset leaves exactly the hidden fields unrestricted.
        const field = model[name];
        if (field.kind === "any") return null;
        const update = (next: CronField) => onChange({ preset, model: withField(model, name, next) });
        const stepId = `${idPrefix}-${name}-step`;
        return (
          <div key={name} className={`space-y-1.5 ${FIELD_WIDTH[name]}`}>
            <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-1", isTimeField(name) && "min-h-7")}>
              <span className="text-xs font-medium">{t(`fields.${name}`)}</span>
              {name === stepField && (
                <ToggleGroup type="single" value={field.kind} aria-label={t(`every.${name}`)}
                  size="sm" spacing={1} variant="outline"
                  onValueChange={(kind) => {
                    if (kind === "every") update({ kind, step: 2 });
                    if (kind === "values") update({ kind, values: [name === "hour" ? 9 : 0] });
                  }}>
                  <ToggleGroupItem value="values" className={`h-7 px-2 text-xs ${SELECTED}`}>{t("chosen")}</ToggleGroupItem>
                  <ToggleGroupItem value="every" className={`h-7 px-2 text-xs ${SELECTED}`}>{t("everyN")}</ToggleGroupItem>
                </ToggleGroup>
              )}
              {field.kind === "every" && (
                <div className="flex items-center gap-1.5">
                  <Label htmlFor={stepId} className="sr-only">{t(`stepLabel.${name}`)}</Label>
                  <StepInput id={stepId} field={name} step={field.step} min={2}
                    onCommit={(step) => update({ kind: "every", step })} />
                  <span className="text-xs text-muted-foreground">{t(`stepUnit.${name}`)}</span>
                </div>
              )}
            </div>
            {field.kind === "values" && (name === "minute" ? (
              <MinuteGrid key={preset === "hour" ? "multiple" : "single"} mode={preset === "hour" ? "multiple" : "single"} values={field.values}
                onChange={(values) => update({ kind: "values", values })} />
            ) : (
              <ValueGrid field={name} values={field.values}
                onChange={(values) => update({ kind: "values", values })} />
            ))}
          </div>
        );
      })}</div>}
    </div>
  );
}
