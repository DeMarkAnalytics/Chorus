// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../messages/en.json";
import { NextRuns, ScheduleSummary } from "../schedule-preview";
import type { SchedulePreviewState } from "../use-schedule-preview";

const e = en.schedules.editor;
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

const rejected: SchedulePreviewState = { status: "error", error: new Error("refused"), rejected: true };

function renderRuns(props: Partial<React.ComponentProps<typeof NextRuns>> = {}) {
  const errorMessage = vi.fn((error: unknown) => `failed: ${String(error)}`);
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <NextRuns idPrefix="form" timezone="America/Phoenix" preview={ready} errorMessage={errorMessage} {...props} />
    </NextIntlClientProvider>,
  );
  return { errorMessage };
}

function renderSummary(props: Partial<React.ComponentProps<typeof ScheduleSummary>> = {}) {
  const { container } = render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <ScheduleSummary summary={SUMMARY} timezone="America/Phoenix" problem={null} {...props} />
    </NextIntlClientProvider>,
  );
  return container;
}

afterEach(cleanup);

describe("ScheduleSummary", () => {
  it("shows the summary and the time zone on one line", () => {
    expect(renderSummary()).toHaveTextContent(`${SUMMARY} · America/Phoenix`);
  });

  it.each(["cron", "timezone", "refused"] as const)("says so instead of the summary for a %s problem", (problem) => {
    const line = renderSummary({ problem });
    expect(line).toHaveTextContent(e.summaryProblem[problem]);
    expect(line).not.toHaveTextContent(SUMMARY);
    expect(line).not.toHaveTextContent("America/Phoenix");
  });
});

describe("NextRuns", () => {
  it("prompts while idle", () => {
    renderRuns({ preview: idle });
    expect(screen.getByText(e.previewPrompt)).toBeVisible();
    expect(screen.queryByRole("list", { name: e.nextRuns })).not.toBeInTheDocument();
  });

  it("shows the loading line while the preview loads", () => {
    renderRuns({ preview: loading });
    expect(screen.getByText(e.previewLoading)).toBeVisible();
    expect(screen.queryByText(e.previewPrompt)).not.toBeInTheDocument();
  });

  it("shows the caller's message for a failed preview", () => {
    const failure = new Error("offline");
    const { errorMessage } = renderRuns({ preview: { status: "error", error: failure, rejected: false } });
    expect(errorMessage).toHaveBeenCalledWith(failure);
    expect(screen.getByText("failed: Error: offline")).toHaveClass("text-destructive");
    expect(screen.queryByText(e.previewLoading)).not.toBeInTheDocument();
  });

  it("prompts for a valid schedule when the server refused this one, leaving the reason to the fields", () => {
    const { errorMessage } = renderRuns({ preview: rejected });
    expect(screen.getByText(e.previewPrompt)).toBeVisible();
    expect(errorMessage).not.toHaveBeenCalled();
  });

  it("lists the five next runs in the schedule's time zone", () => {
    renderRuns();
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
    renderRuns({ idPrefix: "editor-preview" });
    expect(screen.getByText(e.nextRuns)).toHaveAttribute("id", "editor-preview-next-runs");
    expect(screen.getByRole("list", { name: e.nextRuns })).toHaveAttribute("aria-labelledby", "editor-preview-next-runs");
  });
});
