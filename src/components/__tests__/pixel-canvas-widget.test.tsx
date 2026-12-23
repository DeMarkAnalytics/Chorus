// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const fetchAction = vi.hoisted(() => vi.fn());
const optionsAction = vi.hoisted(() => vi.fn());
const ctx = vi.hoisted(() => ({ open: true, setOpen: vi.fn() }));
const stream = vi.hoisted(() => ({
  listeners: new Set<(event: Record<string, unknown>) => void>(),
  openGeneration: 1,
}));
const canvasProps = vi.hoisted(() => ({ last: null as null | { agents: PlacedAgentLike[]; countText: string; onAgentsSelect: (keys: string[]) => void } }));
type PlacedAgentLike = { key: string; name: string; zone: string; home: number };
vi.mock("next-intl", () => ({
  useTranslations: () => (k: string, v?: Record<string, unknown>) => (v ? `${k}:${JSON.stringify(v)}` : k),
}));
vi.mock("@/app/(dashboard)/workspace-actions", () => ({
  getWorkspaceAgentsAction: fetchAction,
  getWorkspaceScopeOptionsAction: optionsAction,
}));
vi.mock("@/contexts/dashboard-event-context", async (importOriginal) => {
  // Like the real provider, `subscribe` keeps one identity across renders.
  const subscribe = (cb: (event: Record<string, unknown>) => void) => {
    stream.listeners.add(cb);
    return () => stream.listeners.delete(cb);
  };
  return {
    ...await importOriginal<typeof import("@/contexts/dashboard-event-context")>(),
    useDashboardEventsOptional: () => ({ subscribe, openGeneration: stream.openGeneration }),
  };
});
vi.mock("@/contexts/pixel-activity-context", () => ({
  usePixelActivity: () => ({ open: ctx.open, setOpen: ctx.setOpen }),
}));
vi.mock("@/components/ui/select", async () => {
  const React = await import("react");
  const Change = React.createContext<(value: string) => void>(() => {});
  type Kids = { children?: React.ReactNode };
  return {
    Select: ({ onValueChange, children }: Kids & { onValueChange: (v: string) => void }) => (
      <Change.Provider value={onValueChange}>{children}</Change.Provider>
    ),
    SelectTrigger: ({ children, "aria-label": label }: Kids & { "aria-label"?: string }) => <div aria-label={label}>{children}</div>,
    SelectValue: () => null,
    SelectContent: ({ children }: Kids) => <div>{children}</div>,
    SelectGroup: ({ children }: Kids) => <div>{children}</div>,
    SelectLabel: ({ children }: Kids) => <div>{children}</div>,
    SelectItem: ({ value, children }: Kids & { value: string }) => {
      const onChange = React.useContext(Change);
      return <button type="button" onClick={() => onChange(value)}>{children}</button>;
    },
  };
});
vi.mock("@/components/iso/scene-canvas", () => ({
  SceneCanvas: (props: { agents: PlacedAgentLike[]; countText: string; onAgentsSelect: (keys: string[]) => void }) => {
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
import { defaultWorkspaceScope } from "@/lib/workspace-scope";
import type { WorkspaceScope } from "@/services/workspace-scope.service";

const scopeOf = (projectUuid: string): WorkspaceScope => ({ kind: "project", projectUuid });
const P = scopeOf("p");

const worker = (key: string) => ({
  key,
  name: `Agent ${key}`,
  activity: "working",
  source: "lifecycle",
});

beforeEach(() => {
  vi.useFakeTimers();
  fetchAction.mockReset().mockResolvedValue({ success: true, data: [] });
  optionsAction.mockReset().mockResolvedValue({ success: false });
  ctx.setOpen = vi.fn();
  stream.listeners.clear();
  stream.openGeneration = 1;
  canvasProps.last = null;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("PixelCanvasWidget recheck", () => {
  it("re-fetches every 30s while open, so a lapsed lease clears without an event", async () => {
    ctx.open = true;
    render(<PixelCanvasWidget defaultScope={P} />);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchAction).toHaveBeenCalledTimes(3);
  });

  it("waits while closed and reads the roster as soon as the dialog opens", async () => {
    ctx.open = false;
    const { rerender } = render(<PixelCanvasWidget defaultScope={P} />);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchAction).not.toHaveBeenCalled();
    ctx.open = true;
    rerender(<PixelCanvasWidget defaultScope={P} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchAction).toHaveBeenCalledTimes(1);
  });
});

describe("PixelCanvasWidget scene agents", () => {
  it("keeps each agent's slot across fetches and drops agents that went offline", async () => {
    ctx.open = true;
    const many = Array.from({ length: 20 }, (_, i) => worker(`agent-${i}`));
    fetchAction.mockResolvedValueOnce({ success: true, data: many });
    render(<PixelCanvasWidget defaultScope={P} />);
    await act(() => vi.advanceTimersByTimeAsync(0)); // initial open fetch
    const first = new Map(canvasProps.last!.agents.map((a) => [a.key, a.home]));
    expect(first.size).toBe(20);
    expect(new Set([...first.values()]).size).toBe(20);

    fetchAction.mockResolvedValueOnce({ success: true, data: many.filter((w) => w.key !== "agent-7") });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    const second = canvasProps.last!.agents;
    expect(second.map((a) => a.key)).not.toContain("agent-7");
    for (const a of second) expect(a.home).toBe(first.get(a.key));
  });

  it("keeps the last roster on a refresh failure but clears it when project access is denied", async () => {
    ctx.open = true;
    fetchAction
      .mockResolvedValueOnce({ success: true, data: [worker("online")] })
      .mockRejectedValueOnce(new Error("Temporary network error"))
      .mockResolvedValueOnce({ success: false, accessDenied: true });
    render(<PixelCanvasWidget defaultScope={P} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => canvasProps.last!.onAgentsSelect(["online"]));

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(canvasProps.last!.agents.map((agent) => agent.key)).toEqual(["online"]);
    expect(screen.getByRole("status").textContent).toBe("refreshFailed");
    expect(screen.getByRole("region", { name: "agentActivity" })).toBeTruthy();

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(canvasProps.last!.agents).toEqual([]);
    expect(screen.queryByRole("region", { name: "agentActivity" })).toBeNull();
  });

  it("seats every online agent as the roster grows, and counts agents beyond the layout's clamp as overflow", async () => {
    ctx.open = true;
    fetchAction.mockResolvedValueOnce({ success: true, data: Array.from({ length: 23 }, (_, i) => worker(`x${i}`)) });
    render(<PixelCanvasWidget defaultScope={P} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(canvasProps.last!.agents).toHaveLength(23);
    expect(canvasProps.last!.countText).toBe('agentCount:{"count":23}');

    fetchAction.mockResolvedValueOnce({ success: true, data: Array.from({ length: 1200 }, (_, i) => worker(`x${i}`)) });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(canvasProps.last!.agents).toHaveLength(1100);
    expect(canvasProps.last!.countText).toBe('agentCountHidden:{"count":1200,"hidden":100}');
  });

  it("keeps every agent in its slot when the online count grows and when it shrinks", async () => {
    ctx.open = true;
    const roster = (n: number) => Array.from({ length: n }, (_, i) => worker(`agent-${i}`));
    const homes = () => new Map(canvasProps.last!.agents.map((a) => [a.key, a.home]));
    fetchAction.mockResolvedValueOnce({ success: true, data: roster(20) });
    render(<PixelCanvasWidget defaultScope={P} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const at20 = homes();

    fetchAction.mockResolvedValueOnce({ success: true, data: roster(60) });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    const at60 = homes();
    expect(at60.size).toBe(60);
    for (const [key, home] of at20) expect(at60.get(key)).toBe(home);
    expect(new Set(at60.values()).size).toBe(60);

    fetchAction.mockResolvedValueOnce({ success: true, data: roster(5) });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    const at5 = homes();
    expect(at5.size).toBe(5);
    for (const [key, home] of at5) expect(home).toBe(at60.get(key));
  });

  it("shows a summary for every agent under one click", async () => {
    ctx.open = true;
    fetchAction.mockResolvedValueOnce({ success: true, data: [worker("a"), { ...worker("b"), activity: "idle" }] });
    render(<PixelCanvasWidget defaultScope={P} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => canvasProps.last!.onAgentsSelect(["a", "b"]));
    const regions = screen.getAllByRole("region", { name: "agentActivity" });
    expect(regions.map((r) => r.querySelector("h3")?.textContent)).toEqual(["Agent a", "Agent b"]);
    act(() => canvasProps.last!.onAgentsSelect(["b"]));
    expect(screen.getAllByRole("region", { name: "agentActivity" })).toHaveLength(1);
  });

  it("ignores a response that arrives after a newer one", async () => {
    ctx.open = true;
    let resolveSlow: (v: unknown) => void = () => {};
    fetchAction
      .mockReturnValueOnce(new Promise((r) => (resolveSlow = r)))
      .mockResolvedValueOnce({ success: true, data: [worker("fresh")] });
    render(<PixelCanvasWidget defaultScope={P} />);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["fresh"]);
    await act(async () => resolveSlow({ success: true, data: [worker("stale")] }));
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["fresh"]);
  });

  it("fetches the new default scope at once on a switch and drops the old project's response", async () => {
    ctx.open = true;
    let resolveOld: (v: unknown) => void = () => {};
    fetchAction.mockReturnValueOnce(new Promise((r) => (resolveOld = r)));
    const { rerender } = render(<PixelCanvasWidget defaultScope={scopeOf("p1")} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    fetchAction.mockResolvedValueOnce({ success: true, data: [worker("new-project-agent")] });
    rerender(<PixelCanvasWidget defaultScope={scopeOf("p2")} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchAction).toHaveBeenLastCalledWith(scopeOf("p2"));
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
        reason: "CI is running", entity: { type: "task", uuid: "task-1", title: "Verify build", projectUuid: "p" } }],
    }).mockResolvedValueOnce({
      success: true,
      data: [{ ...worker("a"), activity: "planning", entity: { type: "idea", uuid: "idea-1", title: "Plan build", projectUuid: "p" } }],
    }).mockResolvedValueOnce({
      success: true,
      data: [{ ...worker("a"), activity: "researching", source: "reported",
        relatedEntity: { type: "task", uuid: "task-1", title: "Verify build", projectUuid: "p" } }],
    });
    render(<PixelCanvasWidget defaultScope={P} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    act(() => canvasProps.last!.onAgentsSelect(["a"]));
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

const options = {
  groups: [
    { uuid: "g1", name: "Alpha group", projects: [{ uuid: "pa", name: "Alpha one" }, { uuid: "p", name: "Current" }] },
  ],
  ungrouped: [{ uuid: "pu", name: "Loose" }],
};
const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const emit = (event: Record<string, unknown>) => act(() => { stream.listeners.forEach((cb) => cb(event)); });
const change = (projectUuid: string, extra: Record<string, unknown> = {}) =>
  ({ entityType: "task", entityUuid: "t", action: "updated", projectUuid, ...extra });

describe("PixelCanvasWidget scope", () => {
  beforeEach(() => {
    ctx.open = true;
    optionsAction.mockResolvedValue({ success: true, data: options });
  });

  it("opens on the default scope and names it in the title, never leaving it empty", async () => {
    const { unmount } = render(<PixelCanvasWidget defaultScope={defaultWorkspaceScope(null)} />);
    await flush();
    expect(fetchAction).toHaveBeenLastCalledWith({ kind: "all" });
    expect(screen.getByText("scopeAll — title")).toBeTruthy();
    unmount();

    optionsAction.mockResolvedValue({ success: false });
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(fetchAction).toHaveBeenLastCalledWith(P);
    expect(screen.getByText("scopeProjectFallback — title")).toBeTruthy();
  });

  it("lists all projects, then groups, then projects, and titles the project by name", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(screen.getByText("Current — title")).toBeTruthy();
    // Every button but the size toggle is a scope option here.
    const labels = screen.getAllByRole("button").map((b) => b.textContent).filter((label) => label !== "fullSize");
    expect(labels).toEqual(["scopeAll", "Alpha group", "Alpha one", "Current", "Loose"]);
  });

  it("switches scope in place: refetches for it, retitles, and leaves the view open", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Alpha group" }));
    await flush();
    expect(fetchAction).toHaveBeenLastCalledWith({ kind: "group", groupUuid: "g1" });
    expect(screen.getByText("Alpha group — title")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "scopeAll" }));
    await flush();
    expect(fetchAction).toHaveBeenLastCalledWith({ kind: "all" });
    expect(screen.getByText("scopeAll — title")).toBeTruthy();
    expect(ctx.setOpen).not.toHaveBeenCalled();
  });

  it("drops the previous scope's roster on a switch", async () => {
    fetchAction.mockResolvedValueOnce({ success: true, data: [worker("here")] });
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["here"]);
    fetchAction.mockResolvedValueOnce({ success: true, data: [] });
    fireEvent.click(screen.getByRole("button", { name: "Loose" }));
    await flush();
    expect(canvasProps.last!.agents).toEqual([]);
  });

  it("re-applies the default scope each time the view opens", async () => {
    const { rerender } = render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "scopeAll" }));
    await flush();
    expect(fetchAction).toHaveBeenLastCalledWith({ kind: "all" });

    ctx.open = false;
    rerender(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    ctx.open = true;
    rerender(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(fetchAction).toHaveBeenLastCalledWith(P);
  });

  it("links a multi-project entity to its own project", async () => {
    fetchAction.mockResolvedValueOnce({
      success: true,
      data: [{ ...worker("a"), entity: { type: "task", uuid: "t9", title: "Elsewhere", projectUuid: "pa" } }],
    });
    render(<PixelCanvasWidget defaultScope={{ kind: "all" }} />);
    await flush();
    act(() => canvasProps.last!.onAgentsSelect(["a"]));
    expect(screen.getByRole("link", { name: "Elsewhere" }).getAttribute("href")).toBe("/projects/pa/tasks/t9");
  });
});

describe("PixelCanvasWidget live refresh", () => {
  beforeEach(() => {
    ctx.open = true;
    optionsAction.mockResolvedValue({ success: true, data: options });
  });

  it("rides the shell stream without opening an EventSource", async () => {
    const eventSource = vi.fn();
    vi.stubGlobal("EventSource", eventSource);
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(stream.listeners.size).toBe(1);
    expect(eventSource).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("refreshes on a change event from the project scope, coalescing a burst, and ignores other projects", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fetchAction.mockClear();
    await emit(change("other"));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(fetchAction).not.toHaveBeenCalled();

    await emit(change("p"));
    await emit(change("p", { entityUuid: "t2" }));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(fetchAction).toHaveBeenCalledTimes(1);
  });

  it("refreshes a group scope on any of its projects' events but not an outside project's", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Alpha group" }));
    await flush();
    fetchAction.mockClear();
    await emit(change("pu"));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(fetchAction).not.toHaveBeenCalled();
    await emit(change("pa"));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(fetchAction).toHaveBeenCalledTimes(1);
  });

  it("refreshes all projects on any change event, and ignores presence, execution and untagged traffic", async () => {
    render(<PixelCanvasWidget defaultScope={{ kind: "all" }} />);
    await flush();
    fetchAction.mockClear();
    await emit({ type: "presence", ...change("pu") });
    await emit({ type: "execution", connectionUuid: "c" });
    await emit({ type: "notification" });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(fetchAction).not.toHaveBeenCalled();
    await emit(change("pu"));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(fetchAction).toHaveBeenCalledTimes(1);
  });

  it("reads the roster again after the stream reconnects, and stops listening when closed", async () => {
    const { rerender } = render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fetchAction.mockClear();
    stream.openGeneration = 2;
    rerender(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(fetchAction).toHaveBeenCalledTimes(1);

    ctx.open = false;
    rerender(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(stream.listeners.size).toBe(0);
  });
});

describe("PixelCanvasWidget refresh scheduling", () => {
  beforeEach(() => {
    ctx.open = true;
    optionsAction.mockResolvedValue({ success: true, data: options });
  });

  it("waits for a running fetch instead of superseding it under steady events", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    let resolveSlow: (v: unknown) => void = () => {};
    fetchAction.mockClear().mockReturnValueOnce(new Promise((r) => (resolveSlow = r)));
    await emit(change("p"));
    await act(() => vi.advanceTimersByTimeAsync(1_000)); // starts the slow fetch
    expect(fetchAction).toHaveBeenCalledTimes(1);
    await emit(change("p"));
    await act(() => vi.advanceTimersByTimeAsync(3_000)); // still running: no second fetch
    expect(fetchAction).toHaveBeenCalledTimes(1);
    fetchAction.mockResolvedValueOnce({ success: true, data: [worker("late")] });
    await act(async () => resolveSlow({ success: true, data: [worker("slow")] }));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(fetchAction).toHaveBeenCalledTimes(2);
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["late"]);
  });

  it("keeps a pending refresh when the option list lands after an event", async () => {
    let resolveOptions: (v: unknown) => void = () => {};
    optionsAction.mockReturnValue(new Promise((r) => (resolveOptions = r)));
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fetchAction.mockClear();
    await emit(change("p"));
    await act(() => vi.advanceTimersByTimeAsync(500));
    await act(async () => resolveOptions({ success: true, data: options }));
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(fetchAction).toHaveBeenCalledTimes(1);
  });
});
