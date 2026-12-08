// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

const fetchAction = vi.hoisted(() => vi.fn());
const ctx = vi.hoisted(() => ({ open: true }));
const canvasProps = vi.hoisted(() => ({ last: null as null | { agents: PlacedAgentLike[]; countText: string } }));
type PlacedAgentLike = { key: string; name: string; zone: string; home: number; slot: { x: number; y: number } };
vi.mock("next-intl", () => ({
  useTranslations: () => (k: string, v?: Record<string, unknown>) => (v ? `${k}:${JSON.stringify(v)}` : k),
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/actions", () => ({ getProjectActiveSessionsAction: fetchAction }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEvent: vi.fn() }));
vi.mock("@/contexts/pixel-activity-context", () => ({
  usePixelActivity: () => ({ open: ctx.open, setOpen: vi.fn(), setAvailable: vi.fn() }),
}));
vi.mock("@/components/pixel-canvas", () => ({
  PixelCanvas: (props: { agents: PlacedAgentLike[]; countText: string }) => {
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

import { PixelCanvasWidget, sceneAgentsFromSessions } from "@/components/pixel-canvas-widget";

const worker = (agent: string, session = "") => ({
  sessionUuid: session,
  sessionName: `${agent} ${session}`,
  agentUuid: agent,
  agentName: `Agent ${agent}`,
  checkinAt: "2026-12-08T00:00:00Z",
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
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchAction).toHaveBeenCalledTimes(2);
  });

  it("does not poll while closed", async () => {
    ctx.open = false;
    render(<PixelCanvasWidget projectUuid="p" projectName="P" />);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchAction).not.toHaveBeenCalled();
  });
});

describe("PixelCanvasWidget scene agents", () => {
  it("shows one character per online agent, collapsing its sessions", () => {
    expect(sceneAgentsFromSessions([worker("a", "s1"), worker("a", "s2"), worker("b")])).toEqual([
      { key: "a", name: "Agent a", activity: "working" },
      { key: "b", name: "Agent b", activity: "working" },
    ]);
  });

  it("keeps each agent's slot across fetches and drops agents that went offline", async () => {
    ctx.open = true;
    const many = Array.from({ length: 20 }, (_, i) => worker(`agent-${i}`));
    fetchAction.mockResolvedValueOnce({ success: true, data: many });
    render(<PixelCanvasWidget projectUuid="p" projectName="P" />);
    await act(() => vi.advanceTimersByTimeAsync(30_000)); // realtime is mocked; the recheck interval fetches
    const first = new Map(canvasProps.last!.agents.map((a) => [a.key, a.slot]));
    expect(first.size).toBe(20);
    expect(new Set([...first.values()]).size).toBe(20);

    fetchAction.mockResolvedValueOnce({ success: true, data: many.filter((w) => w.agentUuid !== "agent-7") });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    const second = canvasProps.last!.agents;
    expect(second.map((a) => a.key)).not.toContain("agent-7");
    for (const a of second) expect(a.slot).toBe(first.get(a.key));
  });

  it("counts agents beyond capacity as overflow", async () => {
    ctx.open = true;
    fetchAction.mockResolvedValueOnce({ success: true, data: Array.from({ length: 23 }, (_, i) => worker(`x${i}`)) });
    render(<PixelCanvasWidget projectUuid="p" projectName="P" />);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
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
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["fresh"]);
    await act(async () => resolveSlow({ success: true, data: [worker("stale")] }));
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["fresh"]);
  });

  it("fetches the new project at once on a switch and drops the old project's response", async () => {
    ctx.open = true;
    let resolveOld: (v: unknown) => void = () => {};
    fetchAction.mockReturnValueOnce(new Promise((r) => (resolveOld = r)));
    const { rerender } = render(<PixelCanvasWidget projectUuid="p1" projectName="P1" />);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    fetchAction.mockResolvedValueOnce({ success: true, data: [worker("new-project-agent")] });
    rerender(<PixelCanvasWidget projectUuid="p2" projectName="P2" />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchAction).toHaveBeenLastCalledWith("p2");
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["new-project-agent"]);
    await act(async () => resolveOld({ success: true, data: [worker("old-project-agent")] }));
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["new-project-agent"]);
  });
});
