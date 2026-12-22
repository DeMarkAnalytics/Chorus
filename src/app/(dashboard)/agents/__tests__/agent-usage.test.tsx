// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authFetch } from "@/lib/auth-client";
import type { WindowLimitState } from "@/lib/plan-limit-state";
import type { DashboardAgent } from "@/services/agent-dashboard.service";
import type { AgentTokens, TokenTotals } from "@/services/agent-token-usage.service";
import type { PlanLimitAccount, PlanLimitEntry } from "@/services/plan-limit.service";
import en from "../../../../../messages/en.json";
import { AgentsDashboard } from "../agents-dashboard";
import { AccountsSection, UsageTable, uncountedSources } from "../agent-usage";

vi.mock("@/lib/auth-client", () => ({
  authFetch: vi.fn(),
  resyncRefreshTokenFromStore: vi.fn(),
  purgeDeadSession: vi.fn(),
}));

const NOW = new Date("2026-12-09T12:00:00.000Z");

const totals = (in_: number, out: number, estUsd: number | null, cacheRead = 0, cacheWrite = 0): TokenTotals => ({
  in: in_, out, cacheRead, cacheWrite, estUsd,
});

const NO_TOKENS: AgentTokens = { h24: totals(0, 0, 0), d7: totals(0, 0, 0), byModel: [], coverage: [] };

function limit(kind: string, window: string, overrides: Partial<PlanLimitEntry> = {}): PlanLimitEntry {
  return {
    credentialKey: `homer:${kind}`,
    credentialKind: kind,
    source: kind === "codex" ? "codex" : "claude_code",
    window,
    usedPercent: 42,
    resetsAt: "2026-12-09T15:00:00.000Z",
    status: "allowed",
    observedAt: "2026-12-09T11:30:00.000Z",
    stale: false,
    ...overrides,
  };
}

const NO_DATA = { usedPercent: null, resetsAt: null, status: "no_data", observedAt: null, stale: false };

function agent(name: string, tokens: AgentTokens, planLimits: PlanLimitEntry[]): DashboardAgent {
  return {
    uuid: name,
    name,
    online: true,
    owner: null,
    activeSessions: [],
    lastHeartbeatAt: null,
    busyPct: { "24h": 0, "7d": 0 },
    historyComplete: { "24h": true, "7d": true },
    tokens,
    planLimits,
    limits: { effectiveState: "ok", windows: [] },
  };
}

const HOMER = agent(
  "homer",
  {
    h24: totals(1500, 2500, 1.25, 1_000_000, 50_000),
    d7: totals(12_000, 30_000, 12.5, 8_000_000, 400_000),
    byModel: [
      { model: "claude-opus-5-5", h24: totals(1500, 2500, 1.25, 1_000_000, 50_000), d7: totals(12_000, 30_000, 12.5, 8_000_000, 400_000) },
    ],
    coverage: ["daemon", "cli_session"],
  },
  [limit("daemon", "five_hour", { usedPercent: 92 }), limit("daemon", "seven_day", { usedPercent: 30 })],
);

function renderLocalized(ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC" now={NOW}>
      {ui}
    </NextIntlClientProvider>,
  );
}

function usageRow(name: string) {
  return screen.getByRole("row", { name: new RegExp(`^(Show models for )?${name}`) });
}

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  localStorage.clear();
});

describe("UsageTable", () => {
  it("shows 24h/7d tokens, the API-equivalent estimate and 5h/weekly bars with reset and as-of", () => {
    renderLocalized(<UsageTable agents={[HOMER]} now={NOW} />);
    expect(screen.getByRole("columnheader", { name: "API-equivalent est. (24h)" })).toHaveAttribute("title", "Estimated at API list prices; not an invoice");
    const cells = within(usageRow("homer")).getAllByRole("cell");
    // Headline is input + output, as elsewhere in the app; cache is the second line.
    expect(cells[1]).toHaveTextContent(/^4kcache read 1M · write 50k$/);
    expect(cells[1].firstElementChild).toHaveAttribute("title", "Input 1.5k, output 2.5k, cache read 1M, cache write 50k");
    expect(cells[2]).toHaveTextContent(/^42kcache read 8M · write 400k$/);
    expect(cells[3]).toHaveTextContent("$1.25");
    expect(cells[4]).toHaveTextContent("$12.50");

    const bars = within(cells[5]).getAllByTestId("limit-bar");
    expect(within(cells[5]).getByText("Daemon token")).toHaveAttribute("title", "homer:daemon");
    expect(bars[0]).toHaveTextContent("5-hour92%Resets in 3 hours");
    expect(bars[0]).toHaveAttribute("title", "As of Dec 9, 2026, 11:30 AM");
    expect(within(bars[0]).getByRole("progressbar", { name: "5-hour" })).toBeInTheDocument();
    expect(bars[1]).toHaveTextContent("Weekly30%");
    expect(within(cells[5]).queryByText("Stale")).not.toBeInTheDocument();
  });

  it.each([
    [74, "allowed", null],
    [75, "allowed", "[--progress-indicator:#D4A017]"],
    [89, "allowed_warning", "[--progress-indicator:#D4A017]"],
    [90, "allowed_warning", "[--progress-indicator:var(--color-destructive)]"],
    [20, "rejected", "[--progress-indicator:var(--color-destructive)]"],
  ] as const)("colours a %s%% %s bar by threshold and status", (usedPercent, status, colour) => {
    renderLocalized(<UsageTable agents={[agent("bob", HOMER.tokens, [limit("daemon", "five_hour", { usedPercent, status })])]} now={NOW} />);
    const bar = within(usageRow("bob")).getAllByRole("progressbar")[0];
    if (colour) expect(bar).toHaveClass(colour);
    else expect(bar.className).not.toContain("--progress-indicator");
  });

  it("marks values older than the stale threshold", () => {
    const stale = agent("bob", HOMER.tokens, [
      limit("seat", "five_hour", { stale: true, observedAt: "2026-12-09T03:00:00.000Z" }),
      limit("seat", "seven_day"),
    ]);
    renderLocalized(<UsageTable agents={[stale]} now={NOW} />);
    const bars = within(usageRow("bob")).getAllByTestId("limit-bar");
    expect(within(bars[0]).getByText("Stale")).toBeInTheDocument();
    expect(within(bars[0]).getByRole("progressbar")).toHaveClass("opacity-50");
    expect(bars[0]).toHaveAttribute("title", "As of Dec 9, 2026, 3:00 AM");
    expect(within(bars[1]).queryByText("Stale")).not.toBeInTheDocument();
  });

  it("says a stale reading's reset has passed instead of a reset in the past", () => {
    const old = agent("bob", HOMER.tokens, [
      limit("daemon", "five_hour", { stale: true, observedAt: "2026-12-09T02:00:00.000Z", resetsAt: "2026-12-09T05:00:00.000Z" }),
      limit("daemon", "seven_day"),
    ]);
    renderLocalized(<UsageTable agents={[old]} now={NOW} />);
    const bars = within(usageRow("bob")).getAllByTestId("limit-bar");
    expect(bars[0]).toHaveTextContent("Reset since this reading");
    expect(bars[0]).not.toHaveTextContent(/ago/);
    expect(bars[1]).toHaveTextContent("Resets in 3 hours");
  });

  it("shows n/a, never 0, for no_data placeholders, a missing window, missing tokens and a null estimate", () => {
    const codexOnly = agent("bender", NO_TOKENS, [
      limit("daemon", "five_hour", { ...NO_DATA }),
      limit("daemon", "seven_day", { ...NO_DATA }),
      // Codex reported only its weekly window: the 5h bar is n/a, not 0%.
      limit("codex", "seven_day", { usedPercent: 10 }),
    ]);
    const none = agent("riker", NO_TOKENS, []);
    renderLocalized(<UsageTable agents={[codexOnly, none]} now={NOW} />);

    const cells = within(usageRow("bender")).getAllByRole("cell");
    expect(cells[1]).toHaveTextContent(/^n\/a$/);
    expect(cells[1].firstElementChild).toHaveAttribute("title", "No token usage reported in the last 7 days");
    expect(cells[2]).toHaveTextContent(/^n\/a$/);
    expect(cells[3]).toHaveTextContent(/^—$/);
    expect(cells[4]).toHaveTextContent(/^—$/);
    const bars = within(cells[5]).getAllByTestId("limit-bar");
    expect(bars).toHaveLength(4);
    expect(bars[0]).toHaveTextContent("5-hourn/a");
    expect(bars[0]).toHaveAttribute("title", "Not reported");
    expect(within(bars[0]).queryByRole("progressbar")).not.toBeInTheDocument();
    expect(bars[2]).toHaveTextContent("5-hourn/a");
    expect(bars[3]).toHaveTextContent("Weekly10%");
    expect(within(cells[5]).getByText("Codex")).toBeInTheDocument();
    expect(cells[5]).not.toHaveTextContent(/\b0%/);

    const riker = within(usageRow("riker")).getAllByRole("cell");
    expect(riker[5]).toHaveTextContent(/^n\/a$/);
  });

  it("shows — for an estimate with an unknown model, the priced part, and the model breakdown on expand", () => {
    const mario = agent(
      "mario",
      {
        h24: totals(100, 200, null),
        d7: totals(1000, 2000, null),
        byModel: [
          { model: "claude-sonnet-5-5", h24: totals(50, 100, 0.5), d7: totals(500, 1000, 2) },
          { model: null, h24: totals(50, 100, null), d7: totals(500, 1000, null) },
        ],
        coverage: ["daemon"],
      },
      [],
    );
    renderLocalized(<UsageTable agents={[mario]} now={NOW} />);
    const cells = within(usageRow("mario")).getAllByRole("cell");
    expect(cells[3]).toHaveTextContent("—$0.50 for priced models");
    expect(cells[4]).toHaveTextContent("—$2.00 for priced models");
    expect(within(cells[3]).getByText("—")).toHaveAttribute("title", "Not estimated: some usage has a model with no price");
    expect(screen.queryByTestId("model-breakdown")).not.toBeInTheDocument();

    const expand = screen.getByRole("button", { name: "Show models for mario" });
    expect(expand).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(expand);
    const breakdown = screen.getByTestId("model-breakdown");
    const rows = within(breakdown).getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("claude-sonnet-5-51501.5k$2.00");
    expect(rows[1]).toHaveTextContent("Unknown model1501.5k—");
    fireEvent.click(screen.getByRole("button", { name: "Hide models for mario" }));
    expect(screen.queryByTestId("model-breakdown")).not.toBeInTheDocument();
  });

  it("names every uncounted source in the coverage note, from the coverage field", () => {
    const daemonOnly = agent("bob", { ...HOMER.tokens, coverage: ["daemon"] }, []);
    renderLocalized(<UsageTable agents={[daemonOnly]} now={NOW} />);
    expect(screen.getByTestId("coverage-note")).toHaveTextContent(
      "Not counted: sessions that never report to Chorus, hand-started Codex sessions, hand-started Claude sessions (no agent has reported one yet).",
    );
    cleanup();

    renderLocalized(<UsageTable agents={[daemonOnly, HOMER]} now={NOW} />);
    expect(screen.getByTestId("coverage-note")).toHaveTextContent(
      "Not counted: sessions that never report to Chorus, hand-started Codex sessions.",
    );
    expect(uncountedSources([agent("x", undefined as unknown as AgentTokens, [])])).toContain("handStartedClaude");
  });
});

describe("AccountsSection", () => {
  const window = (w: string, overrides: Partial<PlanLimitEntry> = {}) => {
    const { credentialKind: _k, source: _s, ...rest } = limit("daemon", w, overrides);
    return rest;
  };

  it("lists a shared credential once with every agent on it, and an unaliased credential by its key", () => {
    const accounts: PlanLimitAccount[] = [
      {
        account: "team-seat-A",
        aliased: true,
        credentialKeys: ["bob:daemon", "homer:daemon"],
        agents: [{ uuid: "bob", name: "bob" }, { uuid: "homer", name: "homer" }],
        windows: [window("five_hour", { usedPercent: 55 }), window("seven_day", { stale: true })],
      },
      {
        account: "mario:codex",
        aliased: false,
        credentialKeys: ["mario:codex"],
        agents: [{ uuid: "mario", name: "mario" }],
        windows: [{ window: "seven_day", credentialKey: null, ...NO_DATA }],
      },
    ];
    renderLocalized(<AccountsSection accounts={accounts} now={NOW} />);
    const rows = within(screen.getByRole("table", { name: "Accounts" })).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(screen.getAllByText("team-seat-A")).toHaveLength(1);
    const shared = within(rows[0]).getAllByRole("cell");
    expect(shared[0]).toHaveTextContent("team-seat-Abob:daemon, homer:daemon");
    expect(shared[1]).toHaveTextContent(/^bob, homer$/);
    expect(shared[2]).toHaveTextContent("55%");
    expect(within(shared[3]).getByText("Stale")).toBeInTheDocument();

    const codex = within(rows[1]).getAllByRole("cell");
    expect(codex[0]).toHaveTextContent(/^mario:codex$/);
    expect(codex[2]).toHaveTextContent(/n\/a/);
    expect(codex[3]).toHaveTextContent(/n\/a/);
  });

  it("keeps two same-named agents' unaliased accounts as separate rows", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const row = (uuid: string, usedPercent: number): PlanLimitAccount => ({
      account: "homer:daemon",
      aliased: false,
      credentialKeys: ["homer:daemon"],
      agents: [{ uuid, name: "homer" }],
      windows: [window("five_hour", { usedPercent })],
    });
    renderLocalized(<AccountsSection accounts={[row("homer-1", 10), row("homer-2", 80)]} now={NOW} />);
    const rows = within(screen.getByRole("table", { name: "Accounts" })).getAllByRole("row").slice(1);
    expect(rows.map((r) => within(r).getAllByRole("cell")[2].textContent)).toEqual([
      expect.stringContaining("10%"),
      expect.stringContaining("80%"),
    ]);
    expect(error.mock.calls.map((args) => args.join(" ")).filter((m) => m.includes("same key"))).toEqual([]);
  });

  it("says so when no account has reported", () => {
    renderLocalized(<AccountsSection accounts={[]} now={NOW} />);
    expect(screen.getByText("No plan-limit accounts reported.")).toBeInTheDocument();
  });
});

describe("Agents dashboard usage tab", () => {
  beforeEach(() => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  });

  function respond(accounts?: PlanLimitAccount[]) {
    vi.mocked(authFetch).mockResolvedValue(
      Response.json({ success: true, data: { generatedAt: NOW.toISOString(), agents: [HOMER], ...(accounts ? { accounts } : {}) } }),
    );
  }

  it("keeps the v1 presence view by default, switches to usage, and remembers the choice", async () => {
    respond([]);
    renderLocalized(<AgentsDashboard canViewAgents />);
    const presence = await screen.findByRole("tab", { name: "Presence" });
    expect(presence).toHaveAttribute("aria-selected", "true");
    expect(screen.getAllByRole("table")).toHaveLength(1);
    expect(screen.getByRole("group", { name: "View" })).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Usage" }));
    expect(await screen.findByRole("table", { name: "Token spend and plan limits" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Accounts" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "View" })).not.toBeInTheDocument();
    expect(localStorage.getItem("chorus_agents_tab")).toBe("usage");
    cleanup();

    respond();
    renderLocalized(<AgentsDashboard canViewAgents />);
    expect(await screen.findByRole("tab", { name: "Usage" })).toHaveAttribute("aria-selected", "true");
    // An API without accounts[] (older server) still renders the section.
    expect(screen.getByText("No plan-limit accounts reported.")).toBeInTheDocument();
  });
});

describe("session limit markers and state", () => {
  const win = (window: WindowLimitState["window"], o: Partial<WindowLimitState> = {}): WindowLimitState => ({
    window, usedPercent: 40, slow: 70, stop: 90, state: "ok", source: "default",
    observedAt: "2026-12-09T11:30:00.000Z", stale: false, staleReason: null, ...o,
  });
  const withLimits = (windows: WindowLimitState[], effectiveState: "ok" | "slow" | "stop" = "ok") =>
    ({ ...agent("bob", NO_TOKENS, []), limits: { effectiveState, windows } });
  const bars = () => within(usageRow("bob")).getAllByTestId("limit-bar");

  it.each([[0], [1], [70], [90], [100]])("places a marker at %i%%, labelled for assistive tech", (pct) => {
    renderLocalized(<UsageTable agents={[withLimits([win("five_hour", { slow: pct, stop: pct }), win("seven_day")])]} now={NOW} />);
    const slow = within(bars()[0]).getByTestId("limit-marker-slow");
    expect(slow).toHaveStyle({ left: `${pct}%` });
    expect(slow).toHaveAccessibleName(`Slow at ${pct}% · Source: Default`);
    expect(within(bars()[0]).getByRole("img", { name: `Stop at ${pct}% · Source: Default` })).toHaveStyle({ left: `${pct}%` });
  });

  it("keeps both markers when the thresholds sit one point apart", () => {
    renderLocalized(<UsageTable agents={[withLimits([win("five_hour", { slow: 98, stop: 99 }), win("seven_day")])]} now={NOW} />);
    expect(within(bars()[0]).getByTestId("limit-marker-slow")).toHaveStyle({ left: "98%" });
    expect(within(bars()[0]).getByTestId("limit-marker-stop")).toHaveStyle({ left: "99%" });
  });

  it.each([
    ["ok", "OK", null],
    ["slow", "Slow", "[--progress-indicator:#D4A017]"],
    ["stop", "Stop", "[--progress-indicator:var(--color-destructive)]"],
  ] as const)("colours a %s bar and states it in text", (state, text, colour) => {
    renderLocalized(<UsageTable agents={[withLimits([win("five_hour", { state, usedPercent: 95 }), win("seven_day")])]} now={NOW} />);
    const bar = within(bars()[0]).getByRole("progressbar");
    if (colour) expect(bar).toHaveClass(colour);
    else expect(bar.className).not.toContain("--progress-indicator");
    expect(within(bars()[0]).getByTestId("limit-state")).toHaveTextContent(text);
    expect(bar.querySelector("[data-slot=progress-indicator]")).toHaveStyle({ transform: "translateX(-5%)" });
  });

  it("shows the agent's worst state across both windows", () => {
    renderLocalized(<UsageTable agents={[withLimits([win("five_hour", { state: "slow" }), win("seven_day", { state: "stop" })], "stop")]} now={NOW} />);
    const summary = within(usageRow("bob")).getByTestId("agent-limits");
    expect(summary).toHaveTextContent("worst fresh credential");
    expect(within(summary).getAllByTestId("limit-state")[0]).toHaveAttribute("data-state", "stop");
  });

  it.each([["agent", "Per-agent"], ["global", "Global"], ["default", "Default"]] as const)("names the %s threshold source in the marker tooltip", (source, text) => {
    renderLocalized(<UsageTable agents={[withLimits([win("five_hour", { source }), win("seven_day")])]} now={NOW} />);
    const slow = within(bars()[0]).getByTestId("limit-marker-slow");
    expect(slow).toHaveAccessibleName(`Slow at 70% · Source: ${text}`);
    expect(within(bars()[0]).getByTestId("limit-marker-stop")).toHaveAccessibleName(`Stop at 90% · Source: ${text}`);
  });

  it("shows the threshold source in a tooltip when the marker takes keyboard focus", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    renderLocalized(<UsageTable agents={[withLimits([win("five_hour", { source: "agent" }), win("seven_day")])]} now={NOW} />);
    const slow = within(bars()[0]).getByTestId("limit-marker-slow");
    expect(slow).toHaveAttribute("tabindex", "0");
    act(() => slow.focus());
    expect((await screen.findAllByText("Slow at 70% · Source: Per-agent")).length).toBeGreaterThan(0);
  });

  it("renders a missing reading neutral as 'No reading', still showing thresholds, and counts it as ok", () => {
    const none = { usedPercent: null, observedAt: null, stale: true, staleReason: "no_reading" as const };
    renderLocalized(<UsageTable agents={[withLimits([win("five_hour", none), win("seven_day", none)])]} now={NOW} />);
    const bar = within(bars()[0]).getByRole("progressbar");
    expect(bar).toHaveClass("[--progress-indicator:var(--color-muted-foreground)]");
    expect(bar.querySelector("[data-slot=progress-indicator]")).toHaveStyle({ transform: "translateX(-100%)" });
    expect(within(bars()[0]).getByTestId("limit-state")).toHaveTextContent("No reading");
    expect(within(bars()[0]).getByTestId("limit-marker-stop")).toBeInTheDocument();
    expect(within(usageRow("bob")).getAllByTestId("limit-state")[0]).toHaveAttribute("data-state", "neutral");
    expect(within(bars()[0]).queryByText("Stale")).not.toBeInTheDocument();
  });

  it("renders a stale reading above stop neutral rather than as stop", () => {
    const stale = { usedPercent: 99, stale: true, staleReason: "older_than_6h" as const, observedAt: "2026-12-09T03:00:00.000Z" };
    renderLocalized(<UsageTable agents={[withLimits([win("five_hour", stale), win("seven_day")])]} now={NOW} />);
    const bar = within(bars()[0]).getByRole("progressbar");
    expect(bar).not.toHaveClass("[--progress-indicator:var(--color-destructive)]");
    expect(within(bars()[0]).getByTestId("limit-state")).toHaveAttribute("data-state", "neutral");
    expect(within(bars()[0]).getByText("Stale")).toBeInTheDocument();
  });

  it("shows no summary and the unchanged per-credential bars when the agent has no limit windows", () => {
    renderLocalized(<UsageTable agents={[HOMER]} now={NOW} />);
    const row = within(usageRow("homer"));
    expect(row.queryByTestId("agent-limits")).not.toBeInTheDocument();
    expect(row.queryByTestId("limit-state")).not.toBeInTheDocument();
    expect(row.queryByRole("img")).not.toBeInTheDocument();
  });
});
