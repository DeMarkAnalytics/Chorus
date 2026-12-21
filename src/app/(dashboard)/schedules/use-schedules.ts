import { useEffect, useState } from "react";
import { authFetch } from "@/lib/auth-client";
import type { ApiResponse } from "@/lib/api-response";
import type { ScheduleDto, ScheduleOptions, ScheduleRunDto } from "./schedule-types";

const REFRESH_INTERVAL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;

export class ScheduleRequestError extends Error {
  readonly reason?: string;

  constructor(public readonly status: number, error?: Extract<ApiResponse<unknown>, { success: false }>["error"]) {
    super(error?.message);
    const details = error?.details;
    if (details && typeof details === "object" && "reason" in details && typeof details.reason === "string") {
      this.reason = details.reason;
    }
  }
}

export async function scheduleRequest<T>(path: string, init?: RequestInit, resource: "schedules" | "at-jobs" = "schedules"): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body) headers.set("Content-Type", "application/json");
  const response = await authFetch(`/api/${resource}${path}`, { cache: "no-store", ...init, headers });
  const result: ApiResponse<T> | null = await response.json().catch(() => null);
  if (!response.ok || !result?.success) {
    throw new ScheduleRequestError(response.status, result && !result.success ? result.error : undefined);
  }
  return result.data;
}

type QueryState<T> = { data?: T; status: "loading" | "ready" | "error" | "forbidden" };

export function usePollingQuery<T>(
  path: string | null,
  revision: number,
  refreshSession?: () => Promise<boolean>,
  resource: "schedules" | "at-jobs" = "schedules",
): QueryState<T> {
  const [query, setQuery] = useState<QueryState<T> & { path: string }>();

  useEffect(() => {
    if (path === null) return;
    const url = path;
    let pending: AbortController | undefined;

    async function refresh() {
      if (document.hidden || pending) return;
      const request = new AbortController();
      pending = request;
      const deadline = setTimeout(() => {
        request.abort();
        pending = undefined;
        setQuery({ path: url, status: "error" });
      }, REQUEST_TIMEOUT_MS);
      request.signal.addEventListener("abort", () => clearTimeout(deadline), { once: true });

      try {
        const load = () => scheduleRequest<T>(url, { signal: request.signal }, resource);
        const data = await load().catch(async (error: unknown) => {
          if (error instanceof ScheduleRequestError && error.status === 401 &&
              !request.signal.aborted && await refreshSession?.() && !request.signal.aborted) {
            return load();
          }
          throw error;
        });
        if (!request.signal.aborted) setQuery({ path: url, status: "ready", data });
      } catch (error) {
        if (request.signal.aborted) return;
        const forbidden = error instanceof ScheduleRequestError && [401, 403].includes(error.status);
        setQuery({ path: url, status: forbidden ? "forbidden" : "error" });
      } finally {
        clearTimeout(deadline);
        if (pending === request) pending = undefined;
      }
    }

    void refresh();
    const timer = setInterval(refresh, REFRESH_INTERVAL_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      pending?.abort();
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [path, revision, refreshSession, resource]);

  return query?.path === path ? query : { status: "loading" };
}

export function useSchedules(
  enabled: boolean,
  projectUuid: string | null,
  revision: number,
  refreshSession?: () => Promise<boolean>,
) {
  const filter = projectUuid ? `?projectUuid=${encodeURIComponent(projectUuid)}` : "";
  const schedules = usePollingQuery<ScheduleDto[]>(enabled ? filter : null, revision, refreshSession);
  const options = usePollingQuery<ScheduleOptions>(enabled ? "/options" : null, revision, refreshSession);
  return { schedules, options };
}

export function useScheduleRuns(uuid: string | null, revision: number, refreshSession?: () => Promise<boolean>) {
  return usePollingQuery<ScheduleRunDto[]>(uuid ? `/${uuid}/runs` : null, revision, refreshSession);
}
