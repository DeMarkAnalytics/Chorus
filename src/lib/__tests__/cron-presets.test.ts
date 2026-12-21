import { describe, expect, it } from "vitest";
import { parseCronModel, serializeCronModel } from "../cron-model";
import { detectPreset, fitsPreset, PRESET_ORDER, switchPreset, type SchedulePreset } from "../cron-presets";

function parse(expression: string) {
  const result = parseCronModel(expression);
  if (!result.ok || !result.representable) throw new Error(expression);
  return result.model;
}

const samples: [string, SchedulePreset][] = [
  ["0 9 * * 1-5", "week"],
  ["0 9 * * MON-FRI", "week"],
  ["0 9 * * *", "day"],
  ["0 9 * * 0-6", "week"],
  ["*/15 * * * *", "hour"],
  ["5,20 * * * *", "hour"],
  ["7 * * * *", "hour"],
  ["0 */2 * * *", "day"],
  ["0 9 */2 * *", "custom"],
  ["0 9 1,15 * *", "month"],
  ["0 9 1 1 *", "year"],
  ["0 9 1 JAN *", "year"],
  ["30 */3 * * 2", "week"],
  ["30 */3 15 * *", "month"],
  ["30 */3 15 2,4 *", "year"],
  ["* * * * *", "custom"],
  ["0,30 9 * * *", "custom"],
  ["*/5 9 * * *", "custom"],
  ["0 9 * 1 2", "custom"],
  ["0 9 1 */2 *", "custom"],
  ["0 9 * * */2", "custom"],
];

describe("cron presets", () => {
  it.each(samples)("classifies %s as %s without losing restrictions", (expression, expected) => {
    const model = parse(expression);
    expect(detectPreset(model)).toBe(expected);
    expect(PRESET_ORDER.filter(p => fitsPreset(model, p))).toEqual(expected === "custom" ? [] : [expected]);
    expect(switchPreset(model, expected)).toEqual(model);
  });

  it.each(samples)("switches %s to every target and preserves its shape after saving", (expression) => {
    const model = parse(expression);
    expect(switchPreset(model, "custom")).toBe(model);
    expect(fitsPreset(model, "custom")).toBe(true);
    for (const to of PRESET_ORDER) {
      const result = switchPreset(model, to);
      expect(fitsPreset(result, to)).toBe(true);
      expect(detectPreset(result)).toBe(to);
      expect(detectPreset(parse(serializeCronModel(result)))).toBe(to);
    }
    expect(model).toEqual(parse(expression));
  });

  it.each([
    ["0 9 * * 1-5", "day", "0 9 * * *"],
    ["7 * * * *", "day", "7 9 * * *"],
    ["*/15 * * * *", "week", "0 9 * * 1-5"],
    ["5,20 * * * *", "year", "0 9 1 1 *"],
    ["30 */3 15 2 *", "month", "30 */3 15 * *"],
    ["30 8,12 15 * *", "year", "30 8,12 15 1 *"],
    ["30 8,12 * * 2", "hour", "30 * * * *"],
    ["* * * * *", "hour", "0 * * * *"],
  ] as const)("switches %s to %s with compatible values", (expression, to, expected) => {
    expect(switchPreset(parse(expression), to)).toEqual(parse(expected));
  });

  it("replaces a Custom step of one before saving a preset", () => {
    const model = parse("0 9 * * *");
    model.hour = { kind: "every", step: 1 };
    expect(detectPreset(model)).toBe("custom");
    expect(switchPreset(model, "day")).toEqual(parse("0 9 * * *"));
  });
});
