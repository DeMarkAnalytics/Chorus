import type { CronField, CronFieldName, CronModel } from "./cron-model";

export const PRESET_ORDER = ["hour", "day", "week", "month", "year"] as const;
type NamedPreset = (typeof PRESET_ORDER)[number];
export type SchedulePreset = NamedPreset | "custom";

type Rule = "any" | "single" | "values" | "time";
const shapes: Record<NamedPreset, Record<CronFieldName, Rule>> = {
  hour:  { minute: "time",   hour: "any",  dayOfMonth: "any",    month: "any",    dayOfWeek: "any" },
  day:   { minute: "single", hour: "time", dayOfMonth: "any",    month: "any",    dayOfWeek: "any" },
  week:  { minute: "single", hour: "time", dayOfMonth: "any",    month: "any",    dayOfWeek: "values" },
  month: { minute: "single", hour: "time", dayOfMonth: "values", month: "any",    dayOfWeek: "any" },
  year:  { minute: "single", hour: "time", dayOfMonth: "values", month: "values", dayOfWeek: "any" },
};

const defaults: Record<CronFieldName, number[]> = {
  minute: [0], hour: [9], dayOfMonth: [1], month: [1], dayOfWeek: [1, 2, 3, 4, 5],
};
const fields = Object.keys(defaults) as CronFieldName[];

function matches(field: CronField, rule: Rule): boolean {
  if (rule === "any") return field.kind === "any";
  // Every 1 serializes as *, which would reopen with a different shape.
  if (field.kind === "every") return rule === "time" && field.step >= 2;
  if (field.kind !== "values") return false;
  return rule === "single" ? field.values.length === 1 : field.values.length > 0;
}

export function fitsPreset(model: CronModel, preset: SchedulePreset): boolean {
  return preset === "custom" || fields.every(name => matches(model[name], shapes[preset][name]));
}

export function detectPreset(model: CronModel): SchedulePreset {
  return PRESET_ORDER.find(preset => fitsPreset(model, preset)) ?? "custom";
}

export function switchPreset(model: CronModel, to: SchedulePreset): CronModel {
  if (to === "custom") return model;
  const result = { ...model };
  for (const name of fields) {
    const rule = shapes[to][name];
    if (!matches(model[name], rule)) {
      result[name] = rule === "any" ? { kind: "any" } : { kind: "values", values: [...defaults[name]] };
    }
  }
  return result;
}
