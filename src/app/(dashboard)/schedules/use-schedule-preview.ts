"use client";

import { useEffect, useState } from "react";
import { scheduleRequest, ScheduleRequestError } from "./use-schedules";

export type SchedulePreviewState =
  | { status: "idle" | "loading"; rejected: false }
  | { status: "ready"; runs: string[]; rejected: false }
  | { status: "error"; error: unknown; rejected: boolean };

type PreviewResult = { key: string; data: string[] } | { key: string; error: unknown };

const DEBOUNCE_MS = 300;

/** Next runs for a cron and time zone. `enabled` is the caller's validity check; `rejected` means the server refused the cadence. */
export function useSchedulePreview(cron: string, timezone: string, enabled: boolean): SchedulePreviewState {
  const [result, setResult] = useState<PreviewResult | null>(null);
  const key = JSON.stringify([cron, timezone]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      void scheduleRequest<string[]>("/preview", {
        method: "POST",
        body: JSON.stringify({ cron, timezone }),
        signal: controller.signal,
      }).then((data) => {
        if (!controller.signal.aborted) setResult({ key, data });
      }).catch((error: unknown) => {
        if (!controller.signal.aborted) setResult({ key, error });
      });
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [enabled, cron, timezone, key]);

  // A result for an earlier cron or time zone never counts for the current one.
  const current = enabled && result?.key === key ? result : null;
  if (!current) return { status: enabled ? "loading" : "idle", rejected: false };
  if ("error" in current) {
    return {
      status: "error",
      error: current.error,
      rejected: current.error instanceof ScheduleRequestError && Boolean(current.error.reason),
    };
  }
  return { status: "ready", runs: current.data, rejected: false };
}
