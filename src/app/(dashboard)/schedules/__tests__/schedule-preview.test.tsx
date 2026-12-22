// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../messages/en.json";
import { SchedulePreview } from "../schedule-preview";
import type { SchedulePreviewState } from "../use-schedule-preview";

const e = en.schedules.editor;
const calendarLabel = en.schedules.calendar.label;
const CRON = "0 9 * * 1-5";
const SUMMARY = "Every weekday at 9:00 AM";
const RUNS = [
  "2026-12-09T16:00:00.000Z",
  "2026-12-10T16:00:00.000Z",
  "2026-12-11T16:00:00.000Z",
  "2026-12-14T16:00:00.000Z",
  "2026-12-15T16:00:00.000Z",
];

const idle: SchedulePreviewState = { status: "idle", rejected: false };
const loading: SchedulePreviewState = { status: "loading", rejected: false };
const ready: SchedulePreviewState = { status: "ready", runs: RUNS, rejected: false };

function renderPreview(props: Partial<React.ComponentProps<typeof SchedulePreview>> = {}) {
  const errorMessage = vi.fn((error: unknown) => `failed: ${String(error)}`);
  const ui = (next: typeof props) => (
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <SchedulePreview
        idPrefix="form"
        cron={CRON}
        timezone="America/Phoenix"
        summary={SUMMARY}
        preview={ready}
        errorMessage={errorMessage}
        {...next}
      />
    </NextIntlClientProvider>
  );
  const result = render(ui(props));
  return { ...result, errorMessage, update: (next: typeof props) => result.rerender(ui(next)) };
}

const calendar = () => screen.queryByRole("region", { name: calendarLabel });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-08T12:00:00.000Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("SchedulePreview", () => {
  it("shows the summary, the cron and the time zone", () => {
    renderPreview();
    expect(screen.getByText(SUMMARY)).toBeVisible();
    expect(screen.getByText(CRON).tagName).toBe("CODE");
    expect(screen.getByText(CRON).closest("p")).toHaveTextContent(`${CRON} · America/Phoenix`);
  });

  it("omits the summary block when there is no summary", () => {
    renderPreview({ summary: null, preview: idle, cron: "" });
    expect(screen.queryByText(SUMMARY)).not.toBeInTheDocument();
    expect(document.querySelector("code")).toBeNull();
    expect(screen.getByText(e.nextRuns)).toBeVisible();
  });

  it("prompts while idle", () => {
    renderPreview({ preview: idle, cron: "" });
    expect(screen.getByText(e.previewPrompt)).toBeVisible();
    expect(screen.queryByRole("list", { name: e.nextRuns })).not.toBeInTheDocument();
  });

  it("shows the loading line while the preview loads", () => {
    renderPreview({ preview: loading });
    expect(screen.getByText(e.previewLoading)).toBeVisible();
    expect(screen.queryByText(e.previewPrompt)).not.toBeInTheDocument();
  });

  it("shows the caller's message for a failed preview", () => {
    const failure = new Error("offline");
    const { errorMessage } = renderPreview({ preview: { status: "error", error: failure, rejected: false } });
    expect(errorMessage).toHaveBeenCalledWith(failure);
    expect(screen.getByText("failed: Error: offline")).toHaveClass("text-destructive");
    expect(screen.queryByText(e.previewLoading)).not.toBeInTheDocument();
  });

  it("lists the five next runs in the schedule's time zone", () => {
    renderPreview();
    const list = screen.getByRole("list", { name: e.nextRuns });
    const times = [...list.querySelectorAll("time")];
    expect(times.map((time) => time.dateTime)).toEqual(RUNS);
    // 16:00Z is 9:00 AM in Phoenix (UTC-7, no DST).
    expect(times.map((time) => time.textContent)).toEqual([
      "Dec 9, 2026, 9:00 AM",
      "Dec 10, 2026, 9:00 AM",
      "Dec 11, 2026, 9:00 AM",
      "Dec 14, 2026, 9:00 AM",
      "Dec 15, 2026, 9:00 AM",
    ]);
  });

  it("labels the list by the heading under the given id prefix", () => {
    renderPreview({ idPrefix: "editor-preview" });
    expect(screen.getByText(e.nextRuns)).toHaveAttribute("id", "editor-preview-next-runs");
    expect(screen.getByRole("list", { name: e.nextRuns })).toHaveAttribute("aria-labelledby", "editor-preview-next-runs");
  });

  it("draws the calendar from the cron and time zone it is given", () => {
    renderPreview();
    const region = within(calendar()!);
    // 9:00 AM Phoenix, on a weekday of the current month.
    expect(region.getAllByText("9:00 AM").length).toBeGreaterThan(0);
  });

  it("keeps the calendar while loading and after a transient failure", () => {
    const { update } = renderPreview({ preview: loading });
    expect(calendar()).toBeInTheDocument();
    update({ preview: { status: "error", error: new Error("offline"), rejected: false } });
    expect(calendar()).toBeInTheDocument();
  });

  it("hides the calendar when the server rejected the preview", () => {
    const { update } = renderPreview();
    expect(calendar()).toBeInTheDocument();
    update({ preview: { status: "error", error: new Error("refused"), rejected: true } });
    expect(calendar()).not.toBeInTheDocument();
    update({ preview: ready });
    expect(calendar()).toBeInTheDocument();
  });

  it("draws no grid for the masked cron the caller passes when the cron never runs", () => {
    renderPreview({ cron: "", summary: null, preview: idle });
    expect(calendar()).not.toBeInTheDocument();
  });
});
