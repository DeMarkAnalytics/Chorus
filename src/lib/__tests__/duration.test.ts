import { describe, expect, it } from "vitest";
import { formatDuration, parseDuration } from "../duration";

describe("durations", () => {
  it.each([[1_209_600_000, "14d"], [3_600_000, "1h"], [300_000, "5m"], [90_000, "90s"], [1_500, "1500ms"], [0, "0s"]])("formats %d as %s and reads it back", (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
    expect(parseDuration(text)).toBe(ms);
  });
  it.each([["1h 30m", 5_400_000], [" 2D ", 172_800_000], ["1.5h", 5_400_000]])("reads %j", (text, ms) => {
    expect(parseDuration(text)).toBe(ms);
  });
  it.each(["", "10", "ten", "-5m", "5 minutes", "5m x"])("rejects %j", text => {
    expect(parseDuration(text)).toBeUndefined();
  });
});
