// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextRuns } from "@/lib/cron";
import { parseCronModel, serializeCronModel } from "@/lib/cron-model";
import en from "../../../../../messages/en.json";
import zh from "../../../../../messages/zh.json";
import { ScheduleCalendar } from "../schedule-calendar";

const NY = "America/New_York";

const DEC_8 = "2026-12-08T12:00:00.000Z";

function renderCalendar({ now = DEC_8, ...props }: { cron: string; timezone: string; now?: string }, locale = "en") {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
  const ui = (next: typeof props) => (
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : zh} timeZone="UTC">
      <ScheduleCalendar {...next} />
    </NextIntlClientProvider>
  );
  const result = render(ui(props));
  return { ...result, update: (next: typeof props) => result.rerender(ui(next)) };
}

const region = () => screen.getByRole("region", { name: en.schedules.calendar.label });
const cell = (day: number) => region().querySelector<HTMLElement>(`td[data-day="${day}"]`)!;
const runsOn = (day: number) => [...cell(day).querySelectorAll("time")].map((time) => time.dateTime);
const allRuns = () => [...region().querySelectorAll("time")].map((time) => time.dateTime);

function expectedMonth(cron: string, timezone: string, now: Date, end: string) {
  return nextRuns(cron, timezone, now, 200).filter((run) => run < new Date(end)).map((run) => run.toISOString());
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ScheduleCalendar", () => {
  it("shows a builder schedule's upcoming runs from the shared nextRuns logic", () => {
    const parsed = parseCronModel("0 9 * * 1-5");
    if (!parsed.ok || !parsed.representable) throw new Error("expected a representable schedule");
    const cron = serializeCronModel(parsed.model);
    const now = new Date(DEC_8);
    renderCalendar({ cron, timezone: NY });

    expect(within(region()).getByText("December 2026")).toBeVisible();
    expect(allRuns()).toEqual(expectedMonth(cron, NY, now, "2027-01-01T05:00:00.000Z"));
    expect(runsOn(8)).toEqual(["2026-12-08T14:00:00.000Z"]);
    expect(within(cell(8)).getByText("9:00 AM")).toBeVisible();
    expect(cell(8)).toHaveAttribute("aria-current", "date");
    expect(runsOn(12)).toEqual([]);
    expect(runsOn(7)).toEqual([]);
  });

  it("shows a typed cron the builder cannot represent", () => {
    const cron = "0 9 1 * 1";
    expect(parseCronModel(cron)).toMatchObject({ ok: true, representable: false });
    const now = new Date(DEC_8);
    renderCalendar({ cron, timezone: "Europe/London" });

    expect(allRuns()).toEqual(expectedMonth(cron, "Europe/London", now, "2027-01-01T00:00:00.000Z"));
    expect(runsOn(14)).toEqual(["2026-12-14T09:00:00.000Z"]);
    fireEvent.click(screen.getByRole("button", { name: en.schedules.calendar.nextMonth }));
    expect(within(region()).getByText("January 2027")).toBeVisible();
    expect(runsOn(1)).toEqual(["2027-01-01T09:00:00.000Z"]);
    expect(runsOn(4)).toEqual(["2027-01-04T09:00:00.000Z"]);
  });

  it("places runs on the schedule time zone's day across the DST change", () => {
    renderCalendar({ cron: "0 23 * * *", timezone: NY, now: "2026-10-31T12:00:00.000Z" });

    expect(runsOn(31)).toEqual(["2026-11-01T03:00:00.000Z"]);
    expect(within(cell(31)).getByText("11:00 PM")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: en.schedules.calendar.nextMonth }));
    expect(runsOn(1)).toEqual(["2026-11-02T04:00:00.000Z"]);
    expect(within(cell(1)).getByText("11:00 PM")).toBeVisible();
    expect(runsOn(2)).toEqual(["2026-11-03T04:00:00.000Z"]);
    expect(region().querySelectorAll("time")).toHaveLength(30);
  });

  it("cuts off past runs by the schedule time zone's day and clock", () => {
    // 03:00Z is 12:00 in Tokyo: that day's 08:00 run has passed, its 20:00 run has not.
    renderCalendar({ cron: "0 8,20 * * *", timezone: "Asia/Tokyo", now: "2026-12-08T03:00:00.000Z" });
    expect(runsOn(7)).toEqual([]);
    expect(runsOn(8)).toEqual(["2026-12-08T11:00:00.000Z"]);
    expect(cell(8)).toHaveAttribute("aria-current", "date");
    expect(runsOn(9)).toEqual(["2026-12-08T23:00:00.000Z", "2026-12-09T11:00:00.000Z"]);
  });

  it("updates live when the schedule or time zone changes", () => {
    const { update } = renderCalendar({ cron: "0 9 * * 1-5", timezone: NY });
    expect(runsOn(9)).toEqual(["2026-12-09T14:00:00.000Z"]);

    update({ cron: "0 9 * * 3", timezone: NY });
    expect(runsOn(9)).toEqual(["2026-12-09T14:00:00.000Z"]);
    expect(runsOn(10)).toEqual([]);

    update({ cron: "0 9 * * 3", timezone: "Asia/Tokyo" });
    expect(runsOn(9)).toEqual(["2026-12-09T00:00:00.000Z"]);
    expect(within(cell(9)).getByText("9:00 AM")).toBeVisible();

    update({ cron: "61 * * * *", timezone: "Asia/Tokyo" });
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    update({ cron: "0 9 * * 3", timezone: "Not/AZone" });
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it("caps each day, bounds navigation and reports an empty month", () => {
    renderCalendar({ cron: "0 0 1 1 *", timezone: "UTC" });
    const previous = screen.getByRole("button", { name: en.schedules.calendar.previousMonth });
    const next = screen.getByRole("button", { name: en.schedules.calendar.nextMonth });
    expect(previous).toBeDisabled();
    expect(within(region()).getByText(en.schedules.calendar.empty)).toBeVisible();
    for (let index = 0; index < 12; index += 1) fireEvent.click(next);
    expect(next).toBeDisabled();
    expect(within(region()).getByText("December 2027")).toBeVisible();
    fireEvent.click(previous);
    expect(within(region()).getByText("November 2027")).toBeVisible();
    cleanup();

    renderCalendar({ cron: "*/5 * * * *", timezone: "UTC" });
    expect(runsOn(8)).toEqual(["12:05", "12:10", "12:15"].map((time) => `2026-12-08T${time}:00.000Z`));
    expect(within(cell(8)).getByText(en.schedules.calendar.more)).toBeVisible();
  });

  it("localizes its labels", () => {
    renderCalendar({ cron: "0 9 * * *", timezone: "UTC" }, "zh");
    expect(screen.getByRole("region", { name: zh.schedules.calendar.label })).toBeVisible();
    expect(screen.getByRole("button", { name: zh.schedules.calendar.nextMonth })).toBeVisible();
    expect(screen.getByText("2026年12月")).toBeVisible();
  });
});
