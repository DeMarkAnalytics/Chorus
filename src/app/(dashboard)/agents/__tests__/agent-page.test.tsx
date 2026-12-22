// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../messages/en.json";
import AgentPage from "../[uuid]/page";
import type { AgentSearchParams } from "../navigation";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  allowed: vi.fn(),
  limits: vi.fn(),
  capabilities: vi.fn(),
  dashboard: vi.fn(),
  log: vi.fn(),
}));

vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: mocks.auth }));
vi.mock("@/lib/agent-dashboard-access", () => ({ canViewAgentDashboard: mocks.allowed }));
vi.mock("@/lib/logger", () => ({ default: { error: mocks.log } }));
vi.mock("@/services/agent-capabilities.service", () => ({ readCapabilities: mocks.capabilities }));
vi.mock("@/services/agent-dashboard.service", () => ({ getAgentDashboard: mocks.dashboard }));
vi.mock("../[uuid]/actions", () => ({ sessionLimits: mocks.limits }));

vi.mock("next/navigation", async importOriginal => ({
  ...await importOriginal<typeof import("next/navigation")>(),
  useSearchParams() {
    const search = useSyncExternalStore(subscribeToHistory, () => window.location.search);
    return new URLSearchParams(search);
  },
}));

// Model the App Router notification when its patched history method updates the URL.
function subscribeToHistory(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  return () => window.removeEventListener("popstate", onChange);
}

const auth = { companyUuid: "company", actorUuid: "viewer" };
const generatedAt = "2026-12-22T23:00:00.000Z";

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, "", "/agents/agent");
  const replaceState = window.history.replaceState.bind(window.history);
  vi.spyOn(window.history, "replaceState").mockImplementation((...args) => {
    replaceState(...args);
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  mocks.auth.mockResolvedValue(auth);
  mocks.allowed.mockResolvedValue(true);
  mocks.limits.mockResolvedValue({
    name: "Example agent",
    editable: true,
    effective: { source: "builtin", fiveHourSlowPercent: 70, fiveHourStopPercent: 90, weeklySlowPercent: 70, weeklyStopPercent: 90 },
    company: null,
  });
  mocks.capabilities.mockResolvedValue({ status: "not reported", reportedAt: null, items: null });
  mocks.dashboard.mockResolvedValue({
    generatedAt,
    agents: [{
      online: true,
      owner: { name: "Example owner" },
      activeSessions: [{ sessionUuid: "session" }],
      lastHeartbeatAt: null,
      busyPct: { "24h": 12, "7d": 6 },
      historyComplete: { "24h": true, "7d": false },
    }],
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openPage(search: AgentSearchParams = {}) {
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={en}>
      {await AgentPage({ params: Promise.resolve({ uuid: "agent" }), searchParams: Promise.resolve(search) })}
    </NextIntlClientProvider>,
  );
}

describe("Agent detail", () => {
  it("loads an allow-listed viewer's summary and opens capabilities first", async () => {
    await openPage({ from: "agents", q: "report" });

    expect(mocks.capabilities).toHaveBeenCalledWith(auth.companyUuid, "agent");
    expect(mocks.dashboard).toHaveBeenCalledWith(auth, undefined, "agent");
    expect(screen.getByRole("heading", { name: "Example agent" })).toBeVisible();
    for (const text of ["Online", "Example owner", "12%", "Partial history"]) {
      expect(screen.getByText(text)).toBeVisible();
    }
    expect(screen.getByText(/^As of/)).toHaveAttribute("datetime", generatedAt);
    expect(screen.getByRole("tab", { name: "Capabilities" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Not reported")).toBeVisible();
    expect(screen.getByRole("link", { name: "Back to Agents" })).toHaveAttribute("href", "/agents?q=report");
  });

  it("opens limits from Settings and retains unsaved fields through keyboard tab switches", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/agents/agent?from=settings&tab=limits");
    await openPage({ from: "settings", tab: "limits" });

    const limits = screen.getByRole("tab", { name: "Session limits" });
    const capabilities = screen.getByRole("tab", { name: "Capabilities" });
    const input = screen.getByLabelText("Weekly slow (%)");
    expect(limits).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("link", { name: "Back to Settings" })).toHaveAttribute("href", "/settings");
    await user.clear(input);
    await user.type(input, "55");
    await user.click(limits);
    await user.keyboard("{ArrowLeft}");
    expect(capabilities).toHaveAttribute("aria-selected", "true");
    expect(window.location.search).toBe("?from=settings");
    await user.keyboard("{ArrowRight}");
    expect(limits).toHaveAttribute("aria-selected", "true");
    expect(window.location.search).toBe("?from=settings&tab=limits");
    expect(input).toHaveValue(55);
  });

  it("selects the URL tab when history restores a cached page without it", async () => {
    window.history.replaceState(null, "", "/agents/agent?from=agents&tab=limits");
    await openPage({ from: "agents" });

    expect(screen.getByRole("tab", { name: "Session limits" })).toHaveAttribute("aria-selected", "true");
  });

  it("keeps the name and limits and never fetches dashboard data for other viewers", async () => {
    mocks.allowed.mockResolvedValue(false);
    await openPage({ from: "agents", tab: "capabilities" });

    expect(mocks.dashboard).not.toHaveBeenCalled();
    expect(mocks.capabilities).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Example agent" })).toBeVisible();
    expect(screen.getByLabelText("Weekly slow (%)")).toBeVisible();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByText("Example owner")).toBeNull();
    expect(screen.getByRole("link", { name: "Back to Settings" })).toHaveAttribute("href", "/settings");
  });

  it("logs a summary failure and retains capabilities and limits", async () => {
    const error = new Error("summary lookup failed");
    mocks.dashboard.mockRejectedValue(error);
    window.history.replaceState(null, "", "/agents/agent?tab=limits");
    await openPage({ tab: "limits" });

    expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({ err: error }), expect.any(String));
    expect(screen.getByRole("heading", { name: "Example agent" })).toBeVisible();
    expect(screen.getByRole("tab", { name: "Capabilities" })).toBeVisible();
    expect(screen.getByRole("tab", { name: "Session limits" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("Weekly slow (%)")).toBeVisible();
    expect(screen.queryByText("Partial history")).toBeNull();
  });
});
