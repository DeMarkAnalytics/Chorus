import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AT_MAX_TIME_TEXT_LENGTH, AT_PAST_SKEW_MS, AtTimeError, resolveAtTime, type AtAdjustment } from "@/lib/at-time";

const NY = "America/New_York";

function resolveError(input: Parameters<typeof resolveAtTime>[0]): AtTimeError {
  try {
    resolveAtTime(input);
  } catch (error) {
    expect(error).toBeInstanceOf(AtTimeError);
    return error as AtTimeError;
  }
  throw new Error("expected resolveAtTime to throw");
}

describe("resolveAtTime DST (wall clock in zone -> instant)", () => {
  // Instants cross-checked against system tzdata (`date`), not the code under test.
  const now = new Date("2027-01-15T00:00:00Z");
  const cases: {
    name: string;
    timezone: string;
    local: string;
    instant: string;
    wallClock: string;
    adjustment: AtAdjustment;
  }[] = [
    { name: "NY before the gap", timezone: NY, local: "2027-03-14T01:59:59", instant: "2027-03-14T06:59:59Z", wallClock: "2027-03-14T01:59:59", adjustment: "none" },
    { name: "NY gap start shifts an hour forward", timezone: NY, local: "2027-03-14T02:00:00", instant: "2027-03-14T07:00:00Z", wallClock: "2027-03-14T03:00:00", adjustment: "gap-shifted" },
    { name: "NY gap middle", timezone: NY, local: "2027-03-14T02:30", instant: "2027-03-14T07:30:00Z", wallClock: "2027-03-14T03:30:00", adjustment: "gap-shifted" },
    { name: "NY gap end is real", timezone: NY, local: "2027-03-14T03:00", instant: "2027-03-14T07:00:00Z", wallClock: "2027-03-14T03:00:00", adjustment: "none" },
    { name: "NY overlap start uses the earlier offset", timezone: NY, local: "2027-11-07T01:00", instant: "2027-11-07T05:00:00Z", wallClock: "2027-11-07T01:00:00", adjustment: "overlap-earlier" },
    { name: "NY overlap middle uses the earlier offset", timezone: NY, local: "2027-11-07T01:30", instant: "2027-11-07T05:30:00Z", wallClock: "2027-11-07T01:30:00", adjustment: "overlap-earlier" },
    { name: "NY after the overlap is not ambiguous", timezone: NY, local: "2027-11-07T02:00", instant: "2027-11-07T07:00:00Z", wallClock: "2027-11-07T02:00:00", adjustment: "none" },
    { name: "London gap", timezone: "Europe/London", local: "2027-03-28T01:30", instant: "2027-03-28T01:30:00Z", wallClock: "2027-03-28T02:30:00", adjustment: "gap-shifted" },
    { name: "London overlap", timezone: "Europe/London", local: "2027-10-31T01:30", instant: "2027-10-31T00:30:00Z", wallClock: "2027-10-31T01:30:00", adjustment: "overlap-earlier" },
    { name: "Southern hemisphere: Adelaide gap", timezone: "Australia/Adelaide", local: "2027-10-03T02:30", instant: "2027-10-02T17:00:00Z", wallClock: "2027-10-03T03:30:00", adjustment: "gap-shifted" },
    { name: "Half-hour offset, 30-minute gap: Lord Howe", timezone: "Australia/Lord_Howe", local: "2027-10-03T02:15", instant: "2027-10-02T15:45:00Z", wallClock: "2027-10-03T02:45:00", adjustment: "gap-shifted" },
    { name: "Half-hour offset, 30-minute overlap: Lord Howe", timezone: "Australia/Lord_Howe", local: "2027-04-04T01:45", instant: "2027-04-03T14:45:00Z", wallClock: "2027-04-04T01:45:00", adjustment: "overlap-earlier" },
    { name: "Half-hour offset: St John's gap", timezone: "America/St_Johns", local: "2027-03-14T02:30", instant: "2027-03-14T06:00:00Z", wallClock: "2027-03-14T03:30:00", adjustment: "gap-shifted" },
    { name: "Half-hour offset: St John's overlap", timezone: "America/St_Johns", local: "2027-11-07T01:30", instant: "2027-11-07T04:00:00Z", wallClock: "2027-11-07T01:30:00", adjustment: "overlap-earlier" },
    { name: "Half-hour offset without DST: Kolkata", timezone: "Asia/Kolkata", local: "2027-03-14T09:00", instant: "2027-03-14T03:30:00Z", wallClock: "2027-03-14T09:00:00", adjustment: "none" },
  ];

  it.each(cases)("$name", ({ timezone, local, instant, wallClock, adjustment }) => {
    const resolved = resolveAtTime({ local, timezone, now });
    expect(resolved.instant.toISOString()).toBe(new Date(instant).toISOString());
    expect(resolved.wallClock).toBe(wallClock);
    expect(resolved.adjustment).toBe(adjustment);
    expect(resolved.timezone).toBe(timezone);
  });

  it("reports the requested wall clock when a gap shifts it", () => {
    const resolved = resolveAtTime({ local: "2027-03-14T02:30", timezone: NY, now });
    expect(resolved).toMatchObject({ requestedWallClock: "2027-03-14T02:30:00", wallClock: "2027-03-14T03:30:00" });
  });

  it("resolves a gap time named by a phrase", () => {
    const resolved = resolveAtTime({ when: "2027-03-14 2:30am", timezone: NY, now });
    expect(resolved.instant.toISOString()).toBe("2027-03-14T07:30:00.000Z");
    expect(resolved.adjustment).toBe("gap-shifted");
  });
});

describe("resolveAtTime phrases", () => {
  const now = new Date("2026-12-11T15:50:00Z"); // 10:50 in New York, 07:50 in Los Angeles
  // Phrases read against the user's zone, so results must not depend on the server's TZ.
  describe.each(["UTC", "Asia/Tokyo", "Pacific/Auckland", "America/Los_Angeles"])("with process TZ=%s", (processZone) => {
    const original = process.env.TZ;
    beforeAll(() => {
      process.env.TZ = processZone;
      expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(processZone);
    });
    afterAll(() => {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    });

    const cases: [string, string, string, string][] = [
      // phrase, zone, instant, wall clock
      ["in 2 hours", NY, "2026-12-11T17:50:00Z", "2026-12-11T12:50:00"],
      ["in 90 minutes", NY, "2026-12-11T17:20:00Z", "2026-12-11T12:20:00"],
      ["tomorrow 9am", NY, "2026-12-12T14:00:00Z", "2026-12-12T09:00:00"],
      ["tomorrow at 9am", "Asia/Tokyo", "2026-12-13T00:00:00Z", "2026-12-13T09:00:00"], // already Dec 12 there
      ["tomorrow 9am", "America/Los_Angeles", "2026-12-12T17:00:00Z", "2026-12-12T09:00:00"],
      ["9am", NY, "2026-12-12T14:00:00Z", "2026-12-12T09:00:00"], // already past today
      ["11am", NY, "2026-12-11T16:00:00Z", "2026-12-11T11:00:00"], // still ahead today
      ["friday at 3:30pm", NY, "2026-12-11T20:30:00Z", "2026-12-11T15:30:00"],
      ["next monday at 8am", "Asia/Kolkata", "2026-12-14T02:30:00Z", "2026-12-14T08:00:00"],
      ["Dec 25 at noon", NY, "2026-12-25T17:00:00Z", "2026-12-25T12:00:00"],
      ["on Friday at 9am", NY, "2026-12-18T14:00:00Z", "2026-12-18T09:00:00"],
      ["  tomorrow 9am  ", NY, "2026-12-12T14:00:00Z", "2026-12-12T09:00:00"],
    ];
    it.each(cases)("%s in %s", (when, timezone, instant, wallClock) => {
      const resolved = resolveAtTime({ when, timezone, now });
      expect(resolved.instant.toISOString()).toBe(new Date(instant).toISOString());
      expect(resolved.wallClock).toBe(wallClock);
      expect(resolved.adjustment).toBe("none");
    });
  });

  it("keeps sub-day durations exact across a DST jump but day durations on the wall clock", () => {
    const beforeSpring = new Date("2027-03-14T05:30:00Z"); // 00:30 EST, 02:00 becomes 03:00
    expect(resolveAtTime({ when: "in 3 hours", timezone: NY, now: beforeSpring }))
      .toMatchObject({ instant: new Date("2027-03-14T08:30:00Z"), wallClock: "2027-03-14T04:30:00", adjustment: "none" });
    const saturday = new Date("2027-03-13T15:00:00Z"); // 10:00 EST
    expect(resolveAtTime({ when: "in 2 days", timezone: NY, now: saturday }))
      .toMatchObject({ instant: new Date("2027-03-15T14:00:00Z"), wallClock: "2027-03-15T10:00:00" });
  });

  it.each([
    ["in 1 day 2 hours", "2027-03-14T16:00:00Z", "2027-03-14T12:00:00"],
    ["in 1 day and 2 hours", "2027-03-14T16:00:00Z", "2027-03-14T12:00:00"],
    ["in 1 day 30 minutes", "2027-03-14T14:30:00Z", "2027-03-14T10:30:00"],
    ["in 1 week and 3 hours", "2027-03-20T17:00:00Z", "2027-03-20T13:00:00"],
    ["in 2d", "2027-03-15T14:00:00Z", "2027-03-15T10:00:00"],
    ["in 1 month", "2027-04-13T14:00:00Z", "2027-04-13T10:00:00"],
    ["in 26 hours", "2027-03-14T17:00:00Z", "2027-03-14T13:00:00"],
  ])("keeps %s on the wall clock only when it names a day-or-longer unit", (when, instant, wallClock) => {
    const saturday = new Date("2027-03-13T15:00:00Z"); // 10:00 EST, DST starts the next night
    const resolved = resolveAtTime({ when, timezone: NY, now: saturday });
    expect(resolved.instant.toISOString()).toBe(new Date(instant).toISOString());
    expect(resolved.wallClock).toBe(wallClock);
  });

  it.each(["last friday at 9am", "last friday 5pm", "last monday at 9am", "last saturday at 3pm", "last sunday 9am"])(
    "rejects %s as past instead of rolling it to the coming week",
    (when) => {
      const saturday = new Date("2027-03-13T17:00:00Z"); // Saturday 12:00 EST
      expect(resolveError({ when, timezone: NY, now: saturday })).toMatchObject({ reason: "past" });
    },
  );

  it("reports a DST gap for a phrase that lands in it", () => {
    const resolved = resolveAtTime({ when: "today at 2:30am", timezone: NY, now: new Date("2027-03-14T05:30:00Z") });
    expect(resolved).toMatchObject({
      instant: new Date("2027-03-14T07:30:00Z"),
      wallClock: "2027-03-14T03:30:00",
      requestedWallClock: "2027-03-14T02:30:00",
      adjustment: "gap-shifted",
    });
  });

  it("honors an explicit zone in the phrase as an exact instant", () => {
    const resolved = resolveAtTime({ when: "tomorrow 9am EST", timezone: "Asia/Tokyo", now });
    expect(resolved.instant.toISOString()).toBe("2026-12-13T14:00:00.000Z"); // "tomorrow" is Dec 13 in Tokyo
    expect(resolved.wallClock).toBe("2026-12-13T23:00:00");
  });

  it("rejects unreadable, ambiguous, partial and range phrases", () => {
    for (const when of ["gibberish", "", "   ", "tomorrow 9am or friday", "tomorrow 9am-10am", "end of the day", "remind me tomorrow 9am"]) {
      expect(resolveError({ when, timezone: NY, now })).toMatchObject({ reason: "when" });
    }
  });

  it("moves a phrase that landed before now to its next occurrence", () => {
    // 2026-12-11 is a Friday; it is 10:50 in New York.
    const cases: [string, string, string][] = [
      ["9am", "2026-12-12T14:00:00Z", "time only: tomorrow"],
      ["friday at 9am", "2026-12-18T14:00:00Z", "weekday only: next week"],
      ["friday at 3:30pm", "2026-12-11T20:30:00Z", "weekday only, still ahead today"],
      ["friday", "2026-12-11T17:00:00Z", "bare weekday keeps today's noon"],
      ["dec 1 at 9am", "2027-12-01T14:00:00Z", "month and day: next year"],
    ];
    for (const [when, instant] of cases) {
      expect(resolveAtTime({ when, timezone: NY, now }).instant.toISOString(), when).toBe(new Date(instant).toISOString());
    }
  });

  it("rejects phrases in the past", () => {
    expect(resolveError({ when: "yesterday at 9am", timezone: NY, now })).toMatchObject({ reason: "past" });
    expect(resolveError({ when: "today at 8am", timezone: NY, now })).toMatchObject({ reason: "past" });
  });
});

describe("resolveAtTime absolute input", () => {
  const now = new Date("2026-12-11T15:50:00Z");

  it("reads a local date-time as wall clock in the zone", () => {
    expect(resolveAtTime({ local: "2026-12-25T09:00", timezone: NY, now }))
      .toMatchObject({ instant: new Date("2026-12-25T14:00:00Z"), wallClock: "2026-12-25T09:00:00", adjustment: "none" });
    expect(resolveAtTime({ local: "2026-12-25 09:00:30", timezone: NY, now }).instant.toISOString()).toBe("2026-12-25T14:00:30.000Z");
  });

  it.each([
    ["2026-12-25T14:00:00.999Z", "2026-12-25T14:00:00.999Z"],
    ["2026-12-25T14:00:00.5Z", "2026-12-25T14:00:00.500Z"],
    ["2026-12-25T14:00:00.05-00:00", "2026-12-25T14:00:00.050Z"],
    ["2026-12-25T09:00:00.250", "2026-12-25T00:00:00.250Z"],
    ["2026-12-25T14:00:00Z", "2026-12-25T14:00:00.000Z"],
    ["2026-12-25T14:00:00.000z", "2026-12-25T14:00:00.000Z"],
    ["2026-12-25T09:00:00-05:00", "2026-12-25T14:00:00.000Z"],
    ["2026-12-25T09:00:00-0500", "2026-12-25T14:00:00.000Z"],
    ["2026-12-25T19:30:00+05:30", "2026-12-25T14:00:00.000Z"],
    ["2026-12-25T19:30:00+05", "2026-12-25T14:30:00.000Z"],
  ])("takes %s as an exact instant", (local, instant) => {
    const resolved = resolveAtTime({ local, timezone: "Asia/Tokyo", now });
    expect(resolved.instant.toISOString()).toBe(instant);
    expect(resolved.adjustment).toBe("none");
    expect(resolved.wallClock).toBe(resolved.requestedWallClock);
  });

  it.each(["2026-02-30T09:00", "2026-13-01T09:00", "2026-12-25T24:00", "2026-12-25T09:60", "2026-12-25T09:00:60",
    "2026-12-25T09:00:00.1234", "2026-12-25", "next year", "2026-12-25T09:00+15:00", "2026-12-25T09:00+05:60"])("rejects %s", (local) => {
    expect(resolveError({ local, timezone: NY, now })).toMatchObject({ reason: "when" });
  });

  it("requires exactly one of when and local", () => {
    expect(resolveError({ timezone: NY, now } as never)).toMatchObject({ reason: "when" });
    expect(resolveError({ when: "tomorrow", local: "2026-12-25T09:00", timezone: NY, now } as never)).toMatchObject({ reason: "when" });
  });

  it("rejects past instants but allows a few seconds of clock skew", () => {
    const skewed = new Date(now.getTime() - AT_PAST_SKEW_MS).toISOString();
    expect(resolveAtTime({ local: skewed, timezone: NY, now }).instant.toISOString()).toBe(skewed);
    const tooOld = new Date(now.getTime() - AT_PAST_SKEW_MS - 1000).toISOString();
    expect(resolveError({ local: tooOld, timezone: NY, now })).toMatchObject({ reason: "past" });
    expect(resolveError({ local: "2020-01-01T09:00", timezone: NY, now }).message).toContain("2020-01-01T09:00:00");
  });

  it("defaults now to the current time", () => {
    const soon = new Date(Math.floor(Date.now() / 1000) * 1000 + 3_600_000).toISOString();
    expect(resolveAtTime({ local: soon, timezone: NY }).instant.toISOString()).toBe(soon);
  });
});

describe("resolveAtTime input bounds", () => {
  const now = new Date("2026-12-11T15:50:00Z");

  it("rejects over-long input before chrono sees it, and does so quickly", () => {
    const started = Date.now();
    const text = `tomorrow${" ".repeat(80_000)}x`;
    expect(resolveError({ when: text, timezone: NY, now })).toMatchObject({ reason: "when", message: expect.stringContaining("longer than") });
    expect(resolveError({ local: text, timezone: NY, now })).toMatchObject({ reason: "when" });
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("still parses a phrase padded with whitespace up to the limit", () => {
    const when = `tomorrow${" ".repeat(AT_MAX_TIME_TEXT_LENGTH - "tomorrow 9am".length - 1)}\t9am`;
    expect(when.length).toBeLessThanOrEqual(AT_MAX_TIME_TEXT_LENGTH);
    expect(resolveAtTime({ when, timezone: NY, now }).wallClock).toBe("2026-12-12T09:00:00");
  });

  it.each([null, 5, {}, ["tomorrow"]])("rejects non-text input %j without a TypeError", (value) => {
    expect(resolveError({ when: value, timezone: NY, now } as never)).toMatchObject({ reason: "when" });
    expect(resolveError({ local: value, timezone: NY, now } as never)).toMatchObject({ reason: "when" });
  });

  it("rejects instants beyond the year 9999 and accepts the last representable minute", () => {
    expect(resolveError({ local: "9999-12-31T23:59", timezone: "America/New_York", now })).toMatchObject({ reason: "when" });
    expect(resolveError({ when: "in 100000 years", timezone: NY, now })).toMatchObject({ reason: "when" });
    expect(resolveAtTime({ local: "9999-12-31T23:59:59Z", timezone: "UTC", now }).instant.toISOString()).toBe("9999-12-31T23:59:59.000Z");
  });
});

describe("resolveAtTime time zone validation", () => {
  const now = new Date("2026-12-11T15:50:00Z");

  it.each(["", "  ", "Mars/Phobos", "+05:00", "not a zone"])("rejects the zone %j", (timezone) => {
    expect(resolveError({ when: "tomorrow 9am", timezone, now })).toMatchObject({ reason: "timezone" });
    expect(resolveError({ local: "2026-12-25T09:00", timezone, now })).toMatchObject({ reason: "timezone" });
  });

  it("trims the zone and echoes it", () => {
    expect(resolveAtTime({ local: "2026-12-25T09:00", timezone: ` ${NY} `, now }).timezone).toBe(NY);
  });
});

describe("resolveAtTime does not depend on the server's TZ", () => {
  const originalZone = process.env.TZ;
  const processZones = ["UTC", "Asia/Tokyo", "America/Los_Angeles", "America/New_York", "Europe/London", "Australia/Lord_Howe", "Pacific/Auckland"];
  const nows = [
    "2026-12-11T15:50:00Z", "2027-03-14T05:30:00Z", "2027-03-14T07:10:00Z", "2027-11-07T05:30:00Z",
    "2027-11-07T06:30:00Z", "2026-06-30T23:59:30Z", "2027-10-02T15:20:00Z", "2027-03-27T23:30:00Z",
  ];
  const zones = [NY, "Asia/Tokyo", "Asia/Kolkata", "Australia/Lord_Howe", "Europe/London", "America/St_Johns"];
  const phrases = [
    "in 2 hours", "in 3 hours", "in 90 minutes", "in 2 days", "in 1 week", "in 1 day 2 hours", "in 1 week and 3 hours", "tomorrow 9am", "tomorrow", "today at 2:30am",
    "9am", "11pm", "noon", "friday", "friday at 9am", "friday at 3:30pm", "this friday", "next friday", "monday at 8am",
    "saturday at 1:30am", "sunday at 2:30am", "dec 25 at noon", "dec 1 at 9am", "feb 29 at 9am", "tonight", "next week",
  ];

  afterAll(() => {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  });

  function sweep(): string[] {
    const lines: string[] = [];
    for (const now of nows) {
      for (const timezone of zones) {
        for (const when of phrases) {
          try {
            const r = resolveAtTime({ when, timezone, now: new Date(now) });
            lines.push(`${now} ${timezone} ${when} => ${r.instant.toISOString()} ${r.wallClock} ${r.adjustment}`);
          } catch (error) {
            lines.push(`${now} ${timezone} ${when} => ${(error as AtTimeError).reason}`);
          }
        }
      }
    }
    return lines;
  }

  it("resolves every phrase identically under every process zone", () => {
    const results = new Map<string, string[]>();
    for (const zone of processZones) {
      process.env.TZ = zone;
      expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone);
      results.set(zone, sweep());
    }
    const baseline = results.get("UTC")!;
    expect(baseline.length).toBe(nows.length * zones.length * phrases.length);
    for (const zone of processZones) expect(results.get(zone), `process TZ ${zone}`).toEqual(baseline);
  });
});
