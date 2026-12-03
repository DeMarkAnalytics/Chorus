import { useEffect, useState } from "react";
import { authFetch } from "@/lib/auth-client";
import type { ApiResponse } from "@/lib/api-response";
import type { AgentDashboard } from "@/services/agent-dashboard.service";

const REFRESH_INTERVAL_MS = 60_000;

export function useAgentDashboard(enabled: boolean) {
  const [dashboard, setDashboard] = useState<AgentDashboard | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error" | "forbidden">("loading");

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setInterval> | undefined;
    let inFlight = false;

    async function refresh() {
      if (document.hidden || inFlight) return;
      inFlight = true;
      try {
        const response = await authFetch("/api/agents/dashboard", {
          signal: controller.signal,
          cache: "no-store",
        });
        if (controller.signal.aborted) return;
        if (response.status === 403 || response.status === 401) {
          setDashboard(null);
          setStatus("forbidden");
          return;
        }
        if (!response.ok) throw new Error("Agent dashboard request failed");
        const result: ApiResponse<AgentDashboard> = await response.json();
        if (controller.signal.aborted) return;
        if (!result.success) throw new Error("Agent dashboard response failed");
        setDashboard(result.data);
        setStatus("ready");
      } catch {
        if (!controller.signal.aborted) setStatus("error");
      } finally {
        inFlight = false;
      }
    }

    function syncPolling() {
      clearInterval(timer);
      if (document.hidden) return;
      void refresh();
      timer = setInterval(refresh, REFRESH_INTERVAL_MS);
    }

    syncPolling();
    document.addEventListener("visibilitychange", syncPolling);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", syncPolling);
    };
  }, [enabled]);

  return { dashboard, status };
}
