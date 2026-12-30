// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../messages/en.json";
import ja from "../../../../../messages/ja.json";
import { agentLimitState } from "@/lib/plan-limit-state";
import AgentPage from "../[uuid]/page";
import type { AgentSearchParams } from "../navigation";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  limits: vi.fn(),
  capabilities: vi.fn(),
  dashboard: vi.fn(),
  queue: vi.fn(),
  blockers: vi.fn(),
  log: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: mocks.auth }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/logger", () => ({ default: { error: mocks.log, child: () => ({}) } }));
vi.mock("@/services/agent-capabilities.service", () => ({ readCapabilities: mocks.capabilities }));
vi.mock("@/services/agent-dashboard.service", () => ({ getAgentDashboard: mocks.dashboard }));
vi.mock("@/services/blockers-to-clear.service", () => ({ getBlockersToClear: mocks.blockers }));
vi.mock("@/services/agent-queue.service", () => ({ getAgentQueue: mocks.queue }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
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

const auth = { type: "user", companyUuid: "company", actorUuid: "viewer" };
const generatedAt = "2026-12-22T23:00:00.000Z";
const builtin = { source: "builtin", fiveHourSlowPercent: 70, fiveHourStopPercent: 90, weeklySlowPercent: 70, weeklyStopPercent: 90 };
const totals = { in: 1000, out: 500, cacheRead: 0, cacheWrite: 0, estUsd: 3 };

/** Limits as the dashboard service returns them for these thresholds. */
function limitsFor({ source, ...limit }: typeof builtin) {
  return agentLimitState(
    [{ window: "five_hour", usedPercent: 60, resetsAt: "2026-12-23T01:00:00.000Z", observedAt: generatedAt }],
    { ...limit, source: source as "builtin" | "default" | "override" },
    new Date(generatedAt),
  );
}

const queue = {
  generatedAt,
  agent: { uuid: "agent", name: "Example agent" },
  now: [],
  inProgress: [],
  nextUp: [{
    taskUuid: "waiting", title: "Waiting task", status: "assigned", priority: "high", projectUuid: "project",
    projectName: "Example project", ideaUuid: null, ideaTitle: null, assignedAt: null, pinnedTo: null, queued: false,
    blockers: [], ready: true,
  }],
  waiting: [],
  waitingLeftOut: 0,
  totals: { now: 0, inProgress: 0, nextUp: 1, waiting: 0 },
  leftOut: 0,
};

function dashboardWith(effective: typeof builtin) {
  return {
    generatedAt,
    agents: [{
      online: true,
      owner: { name: "Example owner" },
      activeSessions: [{
        sessionUuid: "session", instance: null, lastActiveAt: generatedAt, stale: false,
        checkins: [{ taskUuid: "task", taskTitle: "Example task", ideaUuid: null, ideaTitle: null, projectUuid: "project" }],
      }],
      lastHeartbeatAt: null,
      busyPct: { "24h": 12, "7d": 6 },
      historyComplete: { "24h": true, "7d": false },
      tokens: { h24: totals, d7: totals, byModel: [{ model: "example-model", h24: totals, d7: totals }], coverage: ["daemon"] },
      planLimits: [],
      limits: limitsFor(effective),
    }],
  };
}

let resize = () => {};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  window.history.replaceState(null, "", "/agents/agent");
  const replaceState = window.history.replaceState.bind(window.history);
  vi.spyOn(window.history, "replaceState").mockImplementation((...args) => {
    replaceState(...args);
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  mocks.auth.mockResolvedValue(auth);
  mocks.limits.mockResolvedValue({
    name: "Example agent",
    editable: true,
    effective: builtin,
    company: null,
  });
  mocks.capabilities.mockResolvedValue({ status: "not reported", reportedAt: null, items: null });
  mocks.dashboard.mockResolvedValue(dashboardWith(builtin));
  mocks.queue.mockResolvedValue(queue);
  mocks.blockers.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function page(search: AgentSearchParams = {}, locale = "en", messages = en) {
  return (
    <NextIntlClientProvider locale={locale} timeZone="UTC" messages={messages}>
      {await AgentPage({ params: Promise.resolve({ uuid: "agent" }), searchParams: Promise.resolve(search) })}
    </NextIntlClientProvider>
  );
}

async function openPage(search: AgentSearchParams = {}) {
  return render(await page(search));
}

const isBefore = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("Agent detail", () => {
  it("loads the summary and opens capabilities first", async () => {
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

  it("shows usage, then the session graphs, above the tabs without a click", async () => {
    await openPage();

    const usage = screen.getByRole("region", { name: "Token spend and plan limits" });
    const graphs = screen.getByTestId("agent-limits");
    expect(isBefore(usage, graphs)).toBe(true);
    expect(isBefore(graphs, screen.getByRole("tablist"))).toBe(true);
    expect(within(usage).getByRole("cell", { name: "example-model" })).toBeVisible();
    expect(within(usage).getByTestId("coverage-note")).toHaveTextContent("(none reported yet)");
    expect(graphs).toHaveTextContent("State (worst window)");
    expect(graphs).toHaveTextContent("5-hourOK60%Resets in 2 hours");
    expect(graphs).toHaveTextContent("WeeklyNo reading");
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Capabilities", "Queue", "Sessions", "Session limits"]);
  });

  it("opens Sessions from the URL and writes it on a tab change", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/agents/agent?from=agents&tab=sessions");
    await openPage({ from: "agents", tab: "sessions" });

    const sessions = screen.getByRole("tab", { name: "Sessions" });
    expect(sessions).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("link", { name: "Example task" })).toHaveAttribute("href", "/projects/project/tasks/task");
    await user.click(screen.getByRole("tab", { name: "Capabilities" }));
    expect(window.location.search).toBe("?from=agents");
    await user.click(sessions);
    expect(window.location.search).toBe("?from=agents&tab=sessions");
  });

  it("opens Queue from the URL with this agent's queue", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/agents/agent?from=agents&tab=queue");
    await openPage({ from: "agents", tab: "queue" });

    const tab = screen.getByRole("tab", { name: "Queue" });
    expect(tab).toHaveAttribute("aria-selected", "true");
    expect(mocks.queue).toHaveBeenCalledWith(auth, "agent");
    expect(screen.getByRole("link", { name: "Waiting task" })).toHaveAttribute("href", "/projects/project/tasks/waiting");
    await user.click(screen.getByRole("tab", { name: "Capabilities" }));
    expect(window.location.search).toBe("?from=agents");
    await user.click(tab);
    expect(window.location.search).toBe("?from=agents&tab=queue");
  });

  it("keeps standalone waits available to the server list and out of the QueueList props", async () => {
    const fullQueue = { ...queue, waiting: [{ uuid: "server-only" }], totals: { ...queue.totals, waiting: 1 } };
    mocks.queue.mockResolvedValue(fullQueue);

    const page = await AgentPage({ params: Promise.resolve({ uuid: "agent" }) });

    expect(mocks.blockers).toHaveBeenCalledWith(auth, fullQueue);
    expect(page.props.queue.props.queue).toEqual({
      agent: { name: queue.agent.name },
      now: queue.now,
      inProgress: queue.inProgress,
      nextUp: queue.nextUp,
      totals: { now: 0, inProgress: 0, nextUp: 1 },
    });
  });

  it.each(["rejects", "finds no agent"])("shows the error text when the queue read %s, and keeps the rest", async (failure) => {
    const user = userEvent.setup();
    const error = new Error("queue lookup failed");
    if (failure === "rejects") mocks.queue.mockRejectedValue(error);
    else mocks.queue.mockResolvedValue(null);
    window.history.replaceState(null, "", "/agents/agent?tab=queue");
    await openPage({ tab: "queue" });

    expect(screen.getByText(/^The queue couldn't be read/)).toBeVisible();
    expect(screen.getByText("Example owner")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Sessions" }));
    expect(screen.getByRole("link", { name: "Example task" })).toBeVisible();
    expect(mocks.log).toHaveBeenCalledWith(
      failure === "rejects" ? expect.objectContaining({ err: error }) : { agentUuid: "agent" }, expect.any(String),
    );
  });

  it("keeps the queue visible when reading blockers fails", async () => {
    const error = new Error("blocker lookup failed");
    mocks.blockers.mockRejectedValue(error);
    window.history.replaceState(null, "", "/agents/agent?tab=queue");
    await openPage({ tab: "queue" });

    expect(mocks.blockers).toHaveBeenCalledWith(auth, queue);
    expect(screen.getByText("Couldn’t read blockers to clear.")).toHaveAttribute("role", "status");
    expect(screen.getByRole("link", { name: "Waiting task" })).toBeVisible();
    expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({ err: error }), expect.any(String));
  });

  it("keeps the Queue tab when only the summary can't be read", async () => {
    mocks.dashboard.mockRejectedValue(new Error("summary lookup failed"));
    window.history.replaceState(null, "", "/agents/agent?tab=queue");
    await openPage({ tab: "queue" });
    expect(screen.getByRole("link", { name: "Waiting task" })).toBeVisible();
  });

  it("scrolls the row of tabs, not the page, to the selected tab", async () => {
    const at = (left: number, right: number) => ({ left, right }) as DOMRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.getAttribute("role") === "tablist") return at(16, 304);
      return this.textContent === "Session limits" ? at(280, 380) : at(0, 90);
    });
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/agents/agent?tab=limits");
    await openPage({ tab: "limits" });
    const list = screen.getByRole("tablist");
    expect(list.scrollLeft).toBe(76);
    await user.click(screen.getByRole("tab", { name: "Capabilities" }));
    expect(list.scrollLeft).toBe(60);
  });

  it("keeps the selected tab in view when the row gets narrower", async () => {
    let rowEnd = 400;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return (this.getAttribute("role") === "tablist" ? { left: 16, right: rowEnd } : { left: 280, right: 380 }) as DOMRect;
    });
    window.history.replaceState(null, "", "/agents/agent?tab=limits");
    await openPage({ tab: "limits" });
    expect(screen.getByRole("tablist").scrollLeft).toBe(0);
    rowEnd = 304;
    resize();
    expect(screen.getByRole("tablist").scrollLeft).toBe(76);
  });

  it("reveals the same selected tab when a locale change makes its label extend beyond the row", async () => {
    const at = (left: number, right: number) => ({ left, right }) as DOMRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.getAttribute("role") === "tablist") return at(16, 324);
      if (this.textContent === en.agentPage.limits) {
        const scroll = this.closest('[role="tablist"]')?.scrollLeft ?? 0;
        return at(270 - scroll, 364 - scroll);
      }
      return at(242, 318);
    });
    const search = { tab: "limits" };
    window.history.replaceState(null, "", "/agents/agent?tab=limits");
    const { rerender } = render(await page(search, "ja", ja));
    const list = screen.getByRole("tablist");
    expect(list.scrollLeft).toBe(0);

    // LocaleContext publishes the new locale before the translations finish loading.
    rerender(await page(search, "en", ja));
    expect(list.scrollLeft).toBe(0);

    rerender(await page(search));
    expect(screen.getByRole("tab", { selected: true })).toHaveTextContent(en.agentPage.limits);
    expect(screen.getByRole("tablist")).toBe(list);
    expect(list.scrollLeft).toBe(40);
  });

  it("opens Capabilities for an unknown tab", async () => {
    window.history.replaceState(null, "", "/agents/agent?tab=usage");
    await openPage({ tab: "usage" });
    expect(screen.getByRole("tab", { name: "Capabilities" })).toHaveAttribute("aria-selected", "true");
  });

  describe("saving session limits", () => {
    const override = { ...builtin, source: "override", fiveHourSlowPercent: 40, fiveHourStopPercent: 50 };
    const companyDefault = { ...builtin, source: "default", fiveHourSlowPercent: 55, fiveHourStopPercent: 65 };
    const markers = () => within(screen.getByTestId("agent-limits")).getAllByRole("img").slice(0, 2).map((m) => m.getAttribute("aria-label"));

    /** Opens the page on Session limits. The result waits for the page's refresh, then re-renders it as the server would. */
    async function openLimits(before: typeof builtin, after: typeof builtin, company = builtin) {
      const snapshot = (effective: typeof builtin) => ({ name: "Example agent", editable: true, effective, company });
      mocks.dashboard.mockResolvedValue(dashboardWith(before));
      mocks.limits.mockImplementation(async (_uuid: string, change?: unknown) => {
        if (!change) return snapshot(before);
        mocks.dashboard.mockResolvedValue(dashboardWith(after));
        return snapshot(after);
      });
      window.history.replaceState(null, "", "/agents/agent?tab=limits");
      const { rerender } = await openPage({ tab: "limits" });
      return async () => {
        await vi.waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
        rerender(await page({ tab: "limits" }));
      };
    }

    it("moves the markers after the agent's limit is saved, not while typing", async () => {
      const user = userEvent.setup();
      const refreshed = await openLimits(builtin, override);
      expect(markers()).toEqual(["Slow at 70% · Source: Default", "Stop at 90% · Source: Default"]);
      const slow = screen.getAllByLabelText("5-hour slow (%)")[0];
      await user.clear(slow);
      await user.type(slow, "40");
      expect(markers()[0]).toBe("Slow at 70% · Source: Default");
      expect(mocks.refresh).not.toHaveBeenCalled();
      await user.click(screen.getAllByRole("button", { name: "Save" })[0]);

      await refreshed();
      expect(markers()).toEqual(["Slow at 40% · Source: Per-agent", "Stop at 50% · Source: Per-agent"]);
      expect(within(screen.getByTestId("agent-limits")).getAllByTestId("limit-state")[0]).toHaveTextContent("Stop");
    });

    it("moves the markers back after the agent's limit is cleared", async () => {
      const user = userEvent.setup();
      const refreshed = await openLimits(override, builtin);
      await user.click(screen.getByRole("button", { name: "Clear" }));
      await refreshed();
      expect(markers()).toEqual(["Slow at 70% · Source: Default", "Stop at 90% · Source: Default"]);
    });

    it("moves the markers after the company default is saved", async () => {
      const user = userEvent.setup();
      const refreshed = await openLimits(builtin, companyDefault);
      await user.click(screen.getAllByRole("button", { name: "Save" })[1]);
      await refreshed();
      expect(markers()).toEqual(["Slow at 55% · Source: Global", "Stop at 65% · Source: Global"]);
    });

    it("keeps unsaved agent values when the company default is saved and the agent has its own limit", async () => {
      const user = userEvent.setup();
      const refreshed = await openLimits(override, override);
      const slow = screen.getAllByLabelText("5-hour slow (%)")[0];
      await user.clear(slow);
      await user.type(slow, "33");
      await user.click(screen.getAllByRole("button", { name: "Save" })[1]);
      await refreshed();
      expect(screen.getByText("Saved")).toBeVisible();
      expect(screen.getAllByLabelText("5-hour slow (%)")[0]).toHaveValue(33);
    });

    it("does not refresh when a save fails", async () => {
      const user = userEvent.setup();
      await openPage({ tab: "limits" });
      mocks.limits.mockResolvedValue(null);
      await user.click(screen.getByRole("tab", { name: "Session limits" }));
      await user.click(screen.getByRole("button", { name: "Save" }));
      await vi.waitFor(() => expect(mocks.limits).toHaveBeenCalledTimes(2));
      expect(mocks.refresh).not.toHaveBeenCalled();
    });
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
    await user.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    expect(capabilities).toHaveAttribute("aria-selected", "true");
    expect(window.location.search).toBe("?from=settings");
    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(limits).toHaveAttribute("aria-selected", "true");
    expect(window.location.search).toBe("?from=settings&tab=limits");
    expect(input).toHaveValue(55);
  });

  it("selects the URL tab when history restores a cached page without it", async () => {
    window.history.replaceState(null, "", "/agents/agent?from=agents&tab=limits");
    await openPage({ from: "agents" });

    expect(screen.getByRole("tab", { name: "Session limits" })).toHaveAttribute("aria-selected", "true");
  });

  describe("without the right to change any limit", () => {
    beforeEach(() => {
      mocks.limits.mockResolvedValue({ name: "Example agent", editable: false, effective: builtin, company: null });
    });

    it("shows everything but the Session limits tab", async () => {
      await openPage({ from: "agents" });

      expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Capabilities", "Queue", "Sessions"]);
      expect(screen.getByRole("region", { name: "Token spend and plan limits" })).toBeVisible();
      expect(within(screen.getByTestId("agent-limits")).getAllByRole("img")[0]).toHaveAccessibleName("Slow at 70% · Source: Default");
      expect(screen.queryByRole("spinbutton")).toBeNull();
    });

    it("opens Capabilities for a link to Session limits", async () => {
      window.history.replaceState(null, "", "/agents/agent?from=settings&tab=limits");
      await openPage({ from: "settings", tab: "limits" });

      expect(screen.getByRole("tab", { name: "Capabilities" })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByText("Not reported")).toBeVisible();
      expect(screen.getByRole("link", { name: "Back to Settings" })).toHaveAttribute("href", "/settings");
    });
  });

  it("shows only the company default to someone who may change only that", async () => {
    mocks.limits.mockResolvedValue({ name: "Example agent", editable: false, effective: builtin, company: { ...builtin, fiveHourSlowPercent: 55 } });
    window.history.replaceState(null, "", "/agents/agent?tab=limits");
    await openPage({ tab: "limits" });

    expect(screen.getByRole("tab", { name: "Session limits" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getAllByRole("spinbutton")).toHaveLength(4);
    expect(screen.getByLabelText("5-hour slow (%)")).toHaveValue(55);
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  });

  it.each([
    ["an agent key", { type: "agent", companyUuid: "company", actorUuid: "agent" }],
    ["nobody", null],
  ])("answers not found to %s and reads nothing", async (_name, caller) => {
    mocks.auth.mockResolvedValue(caller);
    await expect(AgentPage({ params: Promise.resolve({ uuid: "agent" }) })).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    for (const read of [mocks.capabilities, mocks.dashboard, mocks.queue, mocks.blockers]) expect(read).not.toHaveBeenCalled();
  });

  it.each(["rejects", "finds no agent"])("keeps the tabs when the capabilities read %s", async (failure) => {
    if (failure === "rejects") mocks.capabilities.mockRejectedValue(new Error("capabilities lookup failed"));
    else mocks.capabilities.mockResolvedValue(null);
    await openPage();

    expect(screen.getByText("Inventory unavailable")).toBeVisible();
    expect(screen.getAllByRole("tab")).toHaveLength(4);
    expect(mocks.log).toHaveBeenCalledTimes(1);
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
    expect(screen.queryByTestId("agent-limits")).toBeNull();
    expect(screen.queryByRole("tab", { name: "Sessions" })).toBeNull();
  });

  it("opens Capabilities for tab=sessions when the summary can't be read", async () => {
    mocks.dashboard.mockRejectedValue(new Error("summary lookup failed"));
    window.history.replaceState(null, "", "/agents/agent?tab=sessions");
    await openPage({ tab: "sessions" });
    expect(screen.getByRole("tab", { name: "Capabilities" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Not reported")).toBeVisible();
  });
});
