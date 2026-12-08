import { describe, expect, it } from "vitest";
import { nextRuns } from "@/lib/cron";
import { addMonths, daysInMonth, monthRuns, zonedDate, zonedDayStart } from "@/lib/schedule-calendar";

const NY = "America/New_York";
const hours = (a: Date, b: Date) => (b.getTime() - a.getTime()) / 3_600_000;

describe("zonedDayStart", () => {
  it("returns local midnight, including on DST days", () => {
    const fallBack = zonedDayStart({ year: 2026, month: 10, day: 1 }, NY);
    const nextDay = zonedDayStart({ year: 2026, month: 10, day: 2 }, NY);
    expect(fallBack.toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(nextDay.toISOString()).toBe("2026-11-02T05:00:00.000Z");
    expect(hours(fallBack, nextDay)).toBe(25);
    expect(zonedDayStart({ year: 2026, month: 10, day: 31 }, NY)).toEqual(zonedDayStart({ year: 2026, month: 11, day: 1 }, NY));
    expect(hours(zonedDayStart({ year: 2026, month: 2, day: 8 }, NY), zonedDayStart({ year: 2026, month: 2, day: 9 }, NY))).toBe(23);
    expect(zonedDayStart({ year: 2026, month: 0, day: 1 }, "Asia/Kolkata").toISOString()).toBe("2025-12-31T18:30:00.000Z");
  });

  it("starts at the first existing instant when the zone skips local midnight", () => {
    // Chile springs forward at 00:00 on 2026-09-06, so that day begins at 01:00 local (04:00Z).
    const start = zonedDayStart({ year: 2026, month: 8, day: 6 }, "America/Santiago");
    expect(start.toISOString()).toBe("2026-09-06T04:00:00.000Z");
    expect(zonedDate(new Date(start.getTime() - 1000), "America/Santiago").day).toBe(5);
  });
});

describe("zonedDate", () => {
  it("stays correct after the formatter cache rolls over", () => {
    const instant = new Date("2026-12-08T12:00:00.000Z");
    for (const zone of Intl.supportedValuesOf("timeZone").slice(0, 40)) zonedDate(instant, zone);
    expect(zonedDate(instant, "Pacific/Kiritimati")).toEqual({ year: 2026, month: 11, day: 9 });
    expect(zonedDate(instant, "Etc/GMT+12")).toEqual({ year: 2026, month: 11, day: 8 });
  });
});

describe("month helpers", () => {
  it("counts days and steps across year ends", () => {
    expect(daysInMonth(2028, 1)).toBe(29);
    expect(daysInMonth(2026, 1)).toBe(28);
    expect(addMonths({ year: 2026, month: 11 }, 1)).toEqual({ year: 2027, month: 0 });
    expect(addMonths({ year: 2026, month: 11 }, 13)).toEqual({ year: 2028, month: 0 });
    expect(addMonths({ year: 2026, month: 0 }, -1)).toEqual({ year: 2025, month: 11 });
  });
});

function flatten(days: Map<number, { runs: Date[] }>) {
  return [...days.values()].flatMap((day) => day.runs.map((run) => run.toISOString()));
}

describe("monthRuns", () => {
  const cases: [string, string][] = [
    ["0 9 * * 1-5", NY],
    ["0 23 * * *", NY],
    ["30 1,2 * * *", NY],
    ["0 9 1 * 1", "Europe/London"],
    ["*/30 * * * 0", "Asia/Kolkata"],
    ["0 0 * * *", "America/Santiago"],
  ];

  it.each(cases)("equals the shared nextRuns output bucketed by local day for %s in %s", (cron, tz) => {
    // March and November hold the New York DST changes; September holds Santiago's skipped midnight.
    for (const month of tz === NY ? [{ year: 2026, month: 2 }, { year: 2026, month: 10 }] : [{ year: 2026, month: 8 }]) {
      const from = zonedDayStart({ ...month, day: 1 }, tz);
      const end = zonedDayStart({ ...addMonths(month, 1), day: 1 }, tz);
      const expected = nextRuns(cron, tz, new Date(from.getTime() - 1), 300)
        .filter((run) => run < end).map((run) => run.toISOString());
      const days = monthRuns(cron, tz, month, new Date(0), 100);
      expect(flatten(days)).toEqual(expected);
      for (const [day, { runs }] of days) {
        for (const run of runs) expect(zonedDate(run, tz)).toEqual({ ...month, day });
      }
    }
  });

  it("keeps a run on its local day across the fall-back boundary", () => {
    const days = monthRuns("0 23 * * *", NY, { year: 2026, month: 10 }, new Date(0), 3);
    expect(days.get(1)?.runs.map((run) => run.toISOString())).toEqual(["2026-11-02T04:00:00.000Z"]);
    expect(days.get(30)?.runs.map((run) => run.toISOString())).toEqual(["2026-12-01T04:00:00.000Z"]);
    expect(days.size).toBe(30);
  });

  it("skips past runs and caps each day, flagging the rest", () => {
    const now = new Date("2026-12-08T15:00:30.000Z");
    const days = monthRuns("* * * * *", "UTC", { year: 2026, month: 11 }, now, 3);
    expect([...days.keys()]).toEqual(Array.from({ length: 24 }, (_, index) => index + 8));
    expect(days.get(8)).toEqual({
      runs: ["15:01", "15:02", "15:03"].map((time) => new Date(`2026-12-08T${time}:00.000Z`)),
      more: true,
    });
    expect(monthRuns("0 12 * * *", "UTC", { year: 2026, month: 11 }, now, 3).get(8)).toBeUndefined();
  });

  it("includes a run at the first instant of the month and is empty for months without runs", () => {
    const january = monthRuns("0 0 1 1 *", NY, { year: 2027, month: 0 }, new Date(0), 3);
    expect(january.get(1)?.runs.map((run) => run.toISOString())).toEqual(["2027-01-01T05:00:00.000Z"]);
    expect(monthRuns("0 0 1 1 *", NY, { year: 2027, month: 1 }, new Date(0), 3).size).toBe(0);
  });
});
