// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const fetchAction = vi.hoisted(() => vi.fn());
const ctx = vi.hoisted(() => ({ open: true }));
const canvasProps = vi.hoisted(() => ({ last: null as null | { agents: PlacedAgentLike[]; countText: string; onAgentSelect: (key: string) => void } }));
type PlacedAgentLike = { key: string; name: string; zone: string; home: number; slot: { x: number; y: number } };
vi.mock("next-intl", () => ({
  useTranslations: () => (k: string, v?: Record<string, unknown>) => (v ? `${k}:${JSON.stringify(v)}` : k),
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/actions", () => ({ getProjectWorkspaceAgentsAction: fetchAction }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEvent: vi.fn() }));
vi.mock("@/contexts/pixel-activity-context", () => ({
  usePixelActivity: () => ({ open: ctx.open, setOpen: vi.fn(), setAvailable: vi.fn() }),
}));
vi.mock("@/components/pixel-canvas", () => ({
  PixelCanvas: (props: { agents: PlacedAgentLike[]; countText: string; onAgentSelect: (key: string) => void }) => {
    canvasProps.last = props;
    return null;
  },
}));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { PixelCanvasWidget } from "@/components/pixel-canvas-widget";

const worker = (key: string) => ({
  key,
  name: `Agent ${key}`,
  activity: "working",
  source: "lifecycle",
});

beforeEach(() => {
  vi.useFakeTimers();
  fetchAction.mockReset().mockResolvedValue({ success: true, data: [] });
  canvasProps.last = null;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("PixelCanvasWidget recheck", () => {
  it("re-fetches every 30s while open, so a lapsed lease clears without an event", async () => {
    ctx.open = true;
    render(<PixelCanvasWidget projectUuid="p" projectName="P" />);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchAction).toHaveBeenCalledTimes(3);
  });

  it("waits while closed and reads the roster as soon as the dialog opens", async () => {
    ctx.open = false;
    const { rerender } = render(<PixelCanvasWidget projectUuid="p" projectName="P" />);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchAction).not.toHaveBeenCalled();
    ctx.open = true;
    rerender(<PixelCanvasWidget projectUuid="p" projectName="P" />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchAction).toHaveBeenCalledTimes(1);
  });
});

describe("PixelCanvasWidget scene agents", () => {
  it("keeps each agent's slot across fetches and drops agents that went offline", async () => {
    ctx.open = true;
    const many = Array.from({ length: 20 }, (_, i) => worker(`agent-${i}`));
    fetchAction.mockResolvedValueOnce({ success: true, data: many });
    render(<PixelCanvasWidget projectUuid="p" projectName="P" />);
    await act(() => vi.advanceTimersByTimeAsync(0)); // initial open fetch
    const first = new Map(canvasProps.last!.agents.map((a) => [a.key, a.slot]));
    expect(first.size).toBe(20);
    expect(new Set([...first.values()]).size).toBe(20);

    fetchAction.mockResolvedValueOnce({ success: true, data: many.filter((w) => w.key !== "agent-7") });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    const second = canvasProps.last!.agents;
    expect(second.map((a) => a.key)).not.toContain("agent-7");
    for (const a of second) expect(a.slot).toBe(first.get(a.key));
  });

  it("keeps the last roster on a refresh failure but clears it when project access is denied", async () => {
    ctx.open = true;
    fetchAction
      .mockResolvedValueOnce({ success: true, data: [worker("online")] })
      .mockRejectedValueOnce(new Error("Temporary network error"))
      .mockResolvedValueOnce({ success: false, accessDenied: true });
    render(<PixelCanvasWidget projectUuid="p" projectName="P" />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => canvasProps.last!.onAgentSelect("online"));

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(canvasProps.last!.agents.map((agent) => agent.key)).toEqual(["online"]);
    expect(screen.getByRole("status").textContent).toBe("refreshFailed");
    expect(screen.getByRole("region", { name: "agentActivity" })).toBeTruthy();

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(canvasProps.last!.agents).toEqual([]);
    expect(screen.queryByRole("region", { name: "agentActivity" })).toBeNull();
  });

  it("counts agents beyond capacity as overflow", async () => {
    ctx.open = true;
    fetchAction.mockResolvedValueOnce({ success: true, data: Array.from({ length: 23 }, (_, i) => worker(`x${i}`)) });
    render(<PixelCanvasWidget projectUuid="p" projectName="P" />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(canvasProps.last!.agents).toHaveLength(20);
    expect(canvasProps.last!.countText).toBe('agentCountHidden:{"count":23,"hidden":3}');
  });

  it("ignores a response that arrives after a newer one", async () => {
    ctx.open = true;
    let resolveSlow: (v: unknown) => void = () => {};
    fetchAction
      .mockReturnValueOnce(new Promise((r) => (resolveSlow = r)))
      .mockResolvedValueOnce({ success: true, data: [worker("fresh")] });
    render(<PixelCanvasWidget projectUuid="p" projectName="P" />);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["fresh"]);
    await act(async () => resolveSlow({ success: true, data: [worker("stale")] }));
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["fresh"]);
  });

  it("fetches the new project at once on a switch and drops the old project's response", async () => {
    ctx.open = true;
    let resolveOld: (v: unknown) => void = () => {};
    fetchAction.mockReturnValueOnce(new Promise((r) => (resolveOld = r)));
    const { rerender } = render(<PixelCanvasWidget projectUuid="p1" projectName="P1" />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    fetchAction.mockResolvedValueOnce({ success: true, data: [worker("new-project-agent")] });
    rerender(<PixelCanvasWidget projectUuid="p2" projectName="P2" />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchAction).toHaveBeenLastCalledWith("p2");
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["new-project-agent"]);
    await act(async () => resolveOld({ success: true, data: [worker("old-project-agent")] }));
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["new-project-agent"]);
  });
});

describe("PixelCanvasWidget details", () => {
  it("displays a reported wait with its task, then updates to the derived idea in the same selection", async () => {
    ctx.open = true;
    fetchAction.mockResolvedValueOnce({
      success: true,
      data: [{ ...worker("a"), activity: "waiting", source: "reported", wait: { on: "machine" },
        reason: "CI is running", entity: { type: "task", uuid: "task-1", title: "Verify build" } }],
    }).mockResolvedValueOnce({
      success: true,
      data: [{ ...worker("a"), activity: "planning", entity: { type: "idea", uuid: "idea-1", title: "Plan build" } }],
    }).mockResolvedValueOnce({
      success: true,
      data: [{ ...worker("a"), activity: "researching", source: "reported",
        relatedEntity: { type: "task", uuid: "task-1", title: "Verify build" } }],
    });
    render(<PixelCanvasWidget projectUuid="p" projectName="P" />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => canvasProps.last!.onAgentSelect("a"));
    expect(canvasProps.last!.agents[0].zone).toBe("waiting");
    expect(screen.getByText("source.reported")).toBeTruthy();
    expect(screen.getByText("waitingOn.machine")).toBeTruthy();
    expect(screen.getByText("CI is running")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Verify build" }).getAttribute("href")).toBe("/projects/p/tasks/task-1");

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(canvasProps.last!.agents[0].zone).toBe("whiteboard");
    expect(screen.getByText("source.lifecycle")).toBeTruthy();
    expect(screen.getByText("reason.planning")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Plan build" });
    expect(link.getAttribute("href")).toBe("/projects/p/dashboard?panel=idea-1");

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(canvasProps.last!.agents[0].zone).toBe("library");
    expect(screen.getByText("relatedWork")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Verify build" }).getAttribute("href")).toBe("/projects/p/tasks/task-1");
  });
});
