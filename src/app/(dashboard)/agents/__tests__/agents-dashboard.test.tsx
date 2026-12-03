// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authFetch } from "@/lib/auth-client";
import { getServerAuthContext } from "@/lib/auth-server";
import type { DashboardAgent } from "@/services/agent-dashboard.service";
import en from "../../../../../messages/en.json";
import Layout from "../../layout";
import AgentsPage from "../page";
import { AgentsDashboard } from "../agents-dashboard";

vi.mock("@/lib/auth-client", () => ({ authFetch: vi.fn() }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: vi.fn() }));
vi.mock("@/lib/auth", () => ({ isUser: (auth: { type: string }) => auth.type === "user" }));
vi.mock("../../dashboard-layout", () => ({
  default: ({ children, canViewAgents }: { children: React.ReactNode; canViewAgents: boolean }) => (
    <>{canViewAgents && <a href="/agents">Agents</a>}{children}</>
  ),
}));

const GENERATED_AT = "2026-12-03T12:00:00.000Z";

function agent(name: string, online: boolean, lastHeartbeatAt: string | null, busy24h: number, busy7d: number): DashboardAgent {
  return {
    uuid: name,
    name,
    online,
    owner: null,
    activeSessions: [],
    lastHeartbeatAt,
    busyPct: { "24h": busy24h, "7d": busy7d },
    historyComplete: { "24h": true, "7d": true },
  };
}

const AGENTS: DashboardAgent[] = [
  agent("Abe", true, "2026-12-03T10:00:00.000Z", 35, 5),
  {
    ...agent("Zoe", true, "2026-12-03T11:45:00.000Z", 12.5, 15),
    owner: { uuid: "owner", name: "Ada" },
    activeSessions: [
      {
        sessionUuid: "first-session",
        instance: null,
        lastActiveAt: GENERATED_AT,
        stale: true,
        checkins: [
          { taskUuid: "task", taskTitle: "Build report", ideaUuid: "idea", ideaTitle: "Reporting", ideaProjectUuid: "idea-project", projectUuid: "project" },
          { taskUuid: "private", taskTitle: null, ideaUuid: null, ideaTitle: null, projectUuid: "private-project" },
        ],
      },
      {
        sessionUuid: "second-session",
        instance: null,
        lastActiveAt: "2026-12-02T11:00:00.000Z",
        stale: false,
        checkins: [],
      },
    ],
    historyComplete: { "24h": true, "7d": false },
  },
  agent("Bea", false, "2026-12-03T11:55:00.000Z", 0, 50),
  agent("Cal", false, null, 0, 0),
];

function response(agents: DashboardAgent[] = AGENTS, generatedAt = GENERATED_AT) {
  return Response.json({ success: true, data: { agents, generatedAt } });
}

function renderLocalized(children = <AgentsDashboard canViewAgents />) {
  return render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {children}
    </NextIntlClientProvider>,
  );
}

function rowNames() {
  return screen.getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0].textContent);
}

beforeEach(() => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe("Agents dashboard", () => {
  it("renders API values, groups check-ins by session, and respects title redaction", async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(response());
    renderLocalized();

    expect(screen.getByRole("status")).toHaveTextContent("Loading agents");
    const row = await screen.findByRole("row", { name: /Zoe/ });
    const cells = within(row).getAllByRole("cell");
    expect(cells[1]).toHaveTextContent("Ada");
    expect(cells[2]).toHaveTextContent("Online");
    expect(cells[3]).toHaveTextContent(/^2$/);
    expect(cells[4]).toHaveTextContent("Private task");
    expect(within(cells[4]).getAllByRole("link")).toHaveLength(2);
    expect(within(row).getByRole("link", { name: "Build report" })).toHaveAttribute("href", "/projects/project/tasks/task");
    expect(within(row).getByRole("link", { name: "Reporting" })).toHaveAttribute("href", "/projects/idea-project/dashboard?panel=idea");
    expect(within(row).getAllByText("Stale")).toHaveLength(1);
    expect(cells[5]).toHaveTextContent("15m ago");
    expect(cells[6]).toHaveTextContent("12.5%");
    expect(cells[6]).not.toHaveTextContent("Partial history");
    expect(cells[7]).toHaveTextContent("15%Partial history");
    const missingValues = within(screen.getByRole("row", { name: /^Cal/ })).getAllByRole("cell");
    expect(missingValues[1]).toHaveTextContent("Unknown");
    expect(missingValues[5]).toHaveTextContent("Unknown");
    expect(screen.getByText(/Last refreshed/)).toHaveAttribute("datetime", GENERATED_AT);
  });

  it("defaults to online then recent and sorts by name, status, heartbeat and each busy window", async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(response());
    renderLocalized();
    await screen.findByRole("table");

    expect(rowNames()).toEqual(["Zoe", "Abe", "Bea", "Cal"]);
    fireEvent.click(screen.getByRole("button", { name: "Status" }));
    expect(rowNames()).toEqual(["Bea", "Cal", "Zoe", "Abe"]);
    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(rowNames()).toEqual(["Abe", "Bea", "Cal", "Zoe"]);
    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(rowNames()).toEqual(["Zoe", "Cal", "Bea", "Abe"]);
    fireEvent.click(screen.getByRole("button", { name: "Last heartbeat" }));
    expect(rowNames()).toEqual(["Bea", "Zoe", "Abe", "Cal"]);
    fireEvent.click(screen.getByRole("button", { name: "Busy (24h)" }));
    expect(rowNames()).toEqual(["Abe", "Zoe", "Bea", "Cal"]);
    fireEvent.click(screen.getByRole("button", { name: "Busy (7d)" }));
    expect(rowNames()).toEqual(["Bea", "Zoe", "Abe", "Cal"]);
    expect(screen.getByRole("columnheader", { name: "Busy (7d)" })).toHaveAttribute("aria-sort", "descending");
  });

  it("presents the empty and error states", async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(response([])).mockRejectedValueOnce(new Error("offline"));
    const first = renderLocalized();
    expect(await screen.findByText("No agents to display.")).toBeVisible();
    first.unmount();

    renderLocalized();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not refresh");
    expect(screen.queryByText(/Last refreshed/)).toBeNull();
  });

  it("polls at 60 seconds, pauses when hidden, refreshes on return, and clears rows on a 403", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.mocked(authFetch);
    fetchMock
      .mockResolvedValueOnce(response())
      .mockResolvedValueOnce(response([], "2026-12-03T12:01:00.000Z"))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    renderLocalized();
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Last refreshed/)).toHaveAttribute("datetime", GENERATED_AT);

    await act(() => vi.advanceTimersByTimeAsync(59_999));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Last refreshed/)).toHaveAttribute("datetime", "2026-12-03T12:01:00.000Z");

    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("alert")).toHaveTextContent("not authorised");
    expect(screen.queryByText(/Last refreshed/)).toBeNull();
  });

  it("refreshes on returning to the tab even if the previous request is still settling", async () => {
    const fetchMock = vi.mocked(authFetch);
    let finishOldRequest!: (result: Response) => void;
    fetchMock
      .mockReturnValueOnce(new Promise<Response>((resolve) => { finishOldRequest = resolve; }))
      .mockResolvedValueOnce(response([], "2026-12-03T12:01:00.000Z"));
    renderLocalized();
    const signal = fetchMock.mock.calls[0][1]?.signal;

    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(signal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => { finishOldRequest(response()); });
    expect(screen.getByText(/Last refreshed/)).toHaveAttribute("datetime", "2026-12-03T12:01:00.000Z");
    expect(screen.getByText("No agents to display.")).toBeVisible();
  });

  it.each([true, false])("passes an allow-listed user's access decision to the nav and direct route (allowed=%s)", async (allowed) => {
    vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", "admin");
    vi.mocked(getServerAuthContext).mockResolvedValue({
      type: "user",
      actorUuid: allowed ? "admin" : "member",
      companyUuid: "company",
      email: "same@example.com",
      name: "Member",
    });
    vi.mocked(authFetch).mockResolvedValueOnce(response());

    renderLocalized(await Layout({ children: await AgentsPage() }));
    if (allowed) {
      expect(screen.getByRole("link", { name: "Agents" })).toHaveAttribute("href", "/agents");
      expect(await screen.findByRole("table")).toBeVisible();
    } else {
      expect(screen.queryByRole("link", { name: "Agents" })).toBeNull();
      expect(screen.getByRole("alert")).toHaveTextContent("not authorised");
      expect(authFetch).not.toHaveBeenCalled();
    }
  });
});
