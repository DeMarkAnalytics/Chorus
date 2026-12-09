"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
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
function StepInput({ id, field, step, onCommit }: {
  id: string;
  field: CronFieldName;
  step: number;
  onCommit: (step: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      id={id}
      type="number"
      min={1}
      max={MAX_STEP[field]}
      required
      className="h-8 w-20"
      value={draft ?? step}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const value = Number(text);
        if (text !== "" && Number.isInteger(value) && value >= 1 && value <= MAX_STEP[field]) onCommit(value);
      }}
      onBlur={() => {
        if (draft !== null) onCommit(clampStep(draft, field));
        setDraft(null);
      }}
    />
  );
}

interface ScheduleBuilderProps {
  idPrefix: string;
  model: CronModel;
  onChange: (model: CronModel) => void;
}

export function ScheduleBuilder({ idPrefix, model, onChange }: ScheduleBuilderProps) {
  const t = useTranslations("schedules.builder");
  const format = useFormatter();

  function valueLabel(name: CronFieldName, value: number): string {
    switch (name) {
      case "minute":
        return `:${String(value).padStart(2, "0")}`;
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

  function setKind(name: CronFieldName, kind: FieldKind) {
    const current = model[name];
    if (current.kind === kind) return;
    if (kind === "any") onChange(withField(model, name, { kind: "any" }));
    else if (kind === "every") onChange(withField(model, name, { kind: "every", step: 2 }));
    else onChange(withField(model, name, { kind: "values", values: [FIELD_VALUES[name][0]] }));
  }

  function toggleValue(name: CronFieldName, value: number) {
    const current = model[name];
    if (current.kind !== "values") return;
    const selected = current.values.includes(value);
    // A field needs at least one value; switch to "any" instead of clearing it.
    if (selected && current.values.length === 1) return;
    const values = selected ? current.values.filter((v) => v !== value) : [...current.values, value];
    onChange(withField(model, name, { kind: "values", values: values.sort((a, b) => a - b) }));
  }

  return (
    <div className="space-y-4" role="group" aria-label={t("label")}>
      {FIELDS.map((name) => {
        const field = model[name];
        const modeId = `${idPrefix}-${name}-mode`;
        const stepId = `${idPrefix}-${name}-step`;
        const valuesLabelId = `${idPrefix}-${name}-values`;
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
              <div role="group" aria-labelledby={valuesLabelId} className={`grid gap-1 ${GRID[name]}`}>
                <span id={valuesLabelId} className="sr-only">{t(`fields.${name}`)}</span>
                {FIELD_VALUES[name].map((value) => {
                  const pressed = field.values.includes(value);
                  return (
                    <Button
                      key={value}
                      type="button"
                      size="sm"
                      variant={pressed ? "default" : "outline"}
                      aria-pressed={pressed}
                      className="h-7 px-1 text-xs tabular-nums"
                      onClick={() => toggleValue(name, value)}
                    >
                      {valueLabel(name, value)}
                    </Button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      <p className="text-xs text-muted-foreground">{t("dayHint")}</p>
    </div>
  );
}
