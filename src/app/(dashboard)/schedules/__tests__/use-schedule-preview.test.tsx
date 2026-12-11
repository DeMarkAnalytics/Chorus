// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSchedulePreview } from "../use-schedule-preview";
import { scheduleRequest, ScheduleRequestError } from "../use-schedules";

vi.mock("../use-schedules", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../use-schedules")>()),
  scheduleRequest: vi.fn(),
}));

const RUNS = ["2026-12-09T09:00:00.000Z", "2026-12-10T09:00:00.000Z"];
const CRON = "0 9 * * *";
const ZONE = "UTC";

interface Deferred {
  resolve: (runs: string[]) => void;
  reject: (error: unknown) => void;
  signal: AbortSignal;
  body: { cron: string; timezone: string };
}

/** Each preview request parks here until the test settles it. */
function parkRequests() {
  const requests: Deferred[] = [];
  vi.mocked(scheduleRequest).mockImplementation((_path, init) => new Promise((resolve, reject) => {
    requests.push({
      resolve: resolve as Deferred["resolve"],
      reject,
      signal: init?.signal as AbortSignal,
      body: JSON.parse(String(init?.body)),
    });
  }));
  return requests;
}

async function debounce() {
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
}

async function settle(request: Deferred, outcome: { runs: string[] } | { error: unknown }) {
  await act(async () => {
    if ("runs" in outcome) request.resolve(outcome.runs);
    else request.reject(outcome.error);
    await Promise.resolve();
  });
}

type Props = { cron: string; timezone: string; enabled: boolean };
const base: Props = { cron: CRON, timezone: ZONE, enabled: true };

function renderPreview(initial: Props = base) {
  return renderHook((props: Props) => useSchedulePreview(props.cron, props.timezone, props.enabled), {
    initialProps: initial,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("useSchedulePreview", () => {
  it("stays idle and sends nothing while disabled", async () => {
    const requests = parkRequests();
    const { result } = renderPreview({ ...base, enabled: false });
    await debounce();
    expect(result.current).toEqual({ status: "idle", rejected: false });
    expect(requests).toHaveLength(0);
  });

  it("loads after the debounce, then returns the runs", async () => {
    const requests = parkRequests();
    const { result } = renderPreview();
    expect(result.current.status).toBe("loading");

    await act(async () => { await vi.advanceTimersByTimeAsync(299); });
    expect(requests).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({ cron: CRON, timezone: ZONE });
    expect(scheduleRequest).toHaveBeenCalledWith("/preview", expect.objectContaining({ method: "POST" }));
    expect(result.current.status).toBe("loading");

    await settle(requests[0], { runs: RUNS });
    expect(result.current).toEqual({ status: "ready", runs: RUNS, rejected: false });
  });

  it("sends one request for a burst of edits", async () => {
    const requests = parkRequests();
    const { rerender } = renderPreview();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    rerender({ ...base, cron: "0 10 * * *" });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    rerender({ ...base, cron: "0 11 * * *" });
    await debounce();
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(requests).toHaveLength(1);
    expect(requests[0].body.cron).toBe("0 11 * * *");
  });

  it("aborts the in-flight request when the input is superseded", async () => {
    const requests = parkRequests();
    const { rerender } = renderPreview();
    await debounce();
    expect(requests[0].signal.aborted).toBe(false);

    rerender({ ...base, timezone: "Asia/Tokyo" });
    expect(requests[0].signal.aborted).toBe(true);
    await debounce();
    expect(requests).toHaveLength(2);
    expect(requests[1].signal.aborted).toBe(false);
  });

  it("aborts on unmount and when it becomes disabled", async () => {
    const requests = parkRequests();
    const { rerender, unmount } = renderPreview();
    await debounce();
    rerender({ ...base, enabled: false });
    expect(requests[0].signal.aborted).toBe(true);

    rerender(base);
    await debounce();
    unmount();
    expect(requests[1].signal.aborted).toBe(true);
  });

  it("never shows a result for an earlier cron or time zone", async () => {
    const requests = parkRequests();
    const { result, rerender } = renderPreview();
    await debounce();
    rerender({ ...base, cron: "0 10 * * *" });
    await settle(requests[0], { runs: RUNS });
    expect(result.current.status).toBe("loading");

    await debounce();
    await settle(requests[1], { runs: ["2026-12-09T10:00:00.000Z"] });
    expect(result.current).toEqual({ status: "ready", runs: ["2026-12-09T10:00:00.000Z"], rejected: false });

    rerender({ ...base, cron: "0 10 * * *", timezone: "Asia/Tokyo" });
    expect(result.current.status).toBe("loading");
  });

  it("drops a late failure of a superseded request", async () => {
    const requests = parkRequests();
    const { result, rerender } = renderPreview();
    await debounce();
    rerender({ ...base, cron: "0 10 * * *" });
    await settle(requests[0], { error: new Error("late") });
    expect(result.current.status).toBe("loading");
  });

  it("reports a transient failure as an error that is not a rejection", async () => {
    const requests = parkRequests();
    const failure = new Error("offline");
    const { result } = renderPreview();
    await debounce();
    await settle(requests[0], { error: failure });
    expect(result.current).toEqual({ status: "error", error: failure, rejected: false });
  });

  it("treats a server error without a reason as not rejected", async () => {
    const requests = parkRequests();
    const failure = new ScheduleRequestError(500, { code: "INTERNAL", message: "boom" });
    const { result } = renderPreview();
    await debounce();
    await settle(requests[0], { error: failure });
    expect(result.current).toEqual({ status: "error", error: failure, rejected: false });
  });

  it("treats a server error with a reason as a rejection", async () => {
    const requests = parkRequests();
    const failure = new ScheduleRequestError(400, {
      code: "VALIDATION_ERROR",
      message: "no future runs",
      details: { reason: "noFutureRuns" },
    });
    const { result } = renderPreview();
    await debounce();
    await settle(requests[0], { error: failure });
    expect(result.current).toEqual({ status: "error", error: failure, rejected: true });
  });

  it("returns to idle when disabled after a result", async () => {
    const requests = parkRequests();
    const { result, rerender } = renderPreview();
    await debounce();
    await settle(requests[0], { runs: RUNS });
    rerender({ ...base, enabled: false });
    expect(result.current).toEqual({ status: "idle", rejected: false });
  });
});
