// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it } from "vitest";
import { nextRuns } from "@/lib/cron";
import { parseCronModel, serializeCronModel } from "@/lib/cron-model";
import en from "../../../../../messages/en.json";
import zh from "../../../../../messages/zh.json";
import { ScheduleCalendar } from "../schedule-calendar";

const NY = "America/New_York";

function renderCalendar(props: { cron: string; timezone: string; now: Date }, locale = "en") {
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

afterEach(cleanup);

describe("ScheduleCalendar", () => {
  it("shows a builder schedule's upcoming runs from the shared nextRuns logic", () => {
    const parsed = parseCronModel("0 9 * * 1-5");
    if (!parsed.ok || !parsed.representable) throw new Error("expected a representable schedule");
    const cron = serializeCronModel(parsed.model);
    const now = new Date("2026-12-08T12:00:00.000Z");
    renderCalendar({ cron, timezone: NY, now });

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
    const now = new Date("2026-12-08T12:00:00.000Z");
    renderCalendar({ cron, timezone: "Europe/London", now });

    expect(allRuns()).toEqual(expectedMonth(cron, "Europe/London", now, "2027-01-01T00:00:00.000Z"));
    expect(runsOn(14)).toEqual(["2026-12-14T09:00:00.000Z"]);
    fireEvent.click(screen.getByRole("button", { name: en.schedules.calendar.nextMonth }));
    expect(within(region()).getByText("January 2027")).toBeVisible();
    expect(runsOn(1)).toEqual(["2027-01-01T09:00:00.000Z"]);
    expect(runsOn(4)).toEqual(["2027-01-04T09:00:00.000Z"]);
  });

  it("places runs on the schedule time zone's day across the DST change", () => {
    renderCalendar({ cron: "0 23 * * *", timezone: NY, now: new Date("2026-10-31T12:00:00.000Z") });

    expect(runsOn(31)).toEqual(["2026-11-01T03:00:00.000Z"]);
    expect(within(cell(31)).getByText("11:00 PM")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: en.schedules.calendar.nextMonth }));
    expect(runsOn(1)).toEqual(["2026-11-02T04:00:00.000Z"]);
    expect(within(cell(1)).getByText("11:00 PM")).toBeVisible();
    expect(runsOn(2)).toEqual(["2026-11-03T04:00:00.000Z"]);
    expect(region().querySelectorAll("time")).toHaveLength(30);
  });

  it("updates live when the schedule or time zone changes", () => {
    const now = new Date("2026-12-08T12:00:00.000Z");
    const { update } = renderCalendar({ cron: "0 9 * * 1-5", timezone: NY, now });
    expect(runsOn(9)).toEqual(["2026-12-09T14:00:00.000Z"]);

    update({ cron: "0 9 * * 3", timezone: NY, now });
    expect(runsOn(9)).toEqual(["2026-12-09T14:00:00.000Z"]);
    expect(runsOn(10)).toEqual([]);

    update({ cron: "0 9 * * 3", timezone: "Asia/Tokyo", now });
    expect(runsOn(9)).toEqual(["2026-12-09T00:00:00.000Z"]);
    expect(within(cell(9)).getByText("9:00 AM")).toBeVisible();

    update({ cron: "61 * * * *", timezone: "Asia/Tokyo", now });
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    update({ cron: "0 9 * * 3", timezone: "Not/AZone", now });
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it("caps each day, bounds navigation and reports an empty month", () => {
    renderCalendar({ cron: "0 0 1 1 *", timezone: "UTC", now: new Date("2026-12-08T12:00:00.000Z") });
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

    renderCalendar({ cron: "*/5 * * * *", timezone: "UTC", now: new Date("2026-12-08T12:00:00.000Z") });
    expect(runsOn(8)).toEqual(["12:05", "12:10", "12:15"].map((time) => `2026-12-08T${time}:00.000Z`));
    expect(within(cell(8)).getByText(en.schedules.calendar.more)).toBeVisible();
  });

  it("localizes its labels", () => {
    renderCalendar({ cron: "0 9 * * *", timezone: "UTC", now: new Date("2026-12-08T12:00:00.000Z") }, "zh");
    expect(screen.getByRole("region", { name: zh.schedules.calendar.label })).toBeVisible();
    expect(screen.getByRole("button", { name: zh.schedules.calendar.nextMonth })).toBeVisible();
    expect(screen.getByText("2026年12月")).toBeVisible();
  });
});
