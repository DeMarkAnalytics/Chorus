// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";

const fetchAction = vi.hoisted(() => vi.fn());
const optionsAction = vi.hoisted(() => vi.fn());
const ctx = vi.hoisted(() => ({ open: true, setOpen: vi.fn() }));
// Opens and closes the scope dropdown, as Radix reports it.
const picker = vi.hoisted(() => ({ setOpen: (() => {}) as (open: boolean) => void }));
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
    Select: ({ onValueChange, onOpenChange, children }: Kids & { onValueChange: (v: string) => void; onOpenChange?: (open: boolean) => void }) => {
      // Only the scope dropdown reports its opening.
      if (onOpenChange) picker.setOpen = onOpenChange;
      return <Change.Provider value={onValueChange}>{children}</Change.Provider>;
    },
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

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));

beforeEach(() => {
  vi.useFakeTimers();
  fetchAction.mockReset().mockResolvedValue({ success: true, data: [] });
  // With no list to go by, the view opens on the page's project.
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
    await flush();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchAction).toHaveBeenCalledTimes(3);
  });

  it("waits while closed and reads the roster as soon as the dialog opens", async () => {
    ctx.open = false;
    const { rerender } = render(<PixelCanvasWidget defaultScope={P} />);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchAction).not.toHaveBeenCalled();
    expect(optionsAction).not.toHaveBeenCalled();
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

  it("keeps the seats when the view is closed and opened again on the same scope, and drops them on another", async () => {
    ctx.open = true;
    const roster = (n: number) => Array.from({ length: n }, (_, i) => worker(`agent-${i}`));
    const homes = () => new Map(canvasProps.last!.agents.map((a) => [a.key, a.home]));
    fetchAction.mockResolvedValueOnce({ success: true, data: roster(60) });
    const { rerender } = render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    // Five agents left in seats spread over a floor laid out for sixty: a fresh seating would not put them there.
    fetchAction.mockResolvedValueOnce({ success: true, data: roster(5) });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    const before = homes();
    expect(before.size).toBe(5);
    fetchAction.mockResolvedValue({ success: true, data: roster(5) });

    await reopen(rerender);
    expect(homes()).toEqual(before);

    // Another scope seats the same five from scratch.
    fireEvent.click(screen.getByRole("button", { name: "scopeAll" }));
    await flush();
    expect(homes().size).toBe(5);
    expect(homes()).not.toEqual(before);
  });

  it.each<[string, WorkspaceScope]>([
    ["another project's page", scopeOf("pu")],
    ["a page with no project", { kind: "all" }],
  ])("drops the seats when the view is closed and opened again from %s", async (_from, next) => {
    ctx.open = true;
    const roster = (n: number) => Array.from({ length: n }, (_, i) => worker(`agent-${i}`));
    const homes = () => new Map(canvasProps.last!.agents.map((a) => [a.key, a.home]));
    fetchAction.mockResolvedValueOnce({ success: true, data: roster(60) });
    const { rerender } = render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fetchAction.mockResolvedValue({ success: true, data: roster(5) });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    const before = homes();

    ctx.open = false;
    rerender(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    ctx.open = true;
    rerender(<PixelCanvasWidget defaultScope={next} />);
    await flush();
    expect(fetchAction).toHaveBeenLastCalledWith(next);
    expect(homes().size).toBe(5);
    expect(homes()).not.toEqual(before);
  });

  it("keeps the scope's name while the view closes, and empties the scene", async () => {
    ctx.open = true;
    optionsAction.mockResolvedValue(loaded("p", "pu"));
    fetchAction.mockResolvedValue({ success: true, data: [worker("a")] });
    const { rerender } = render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(heading()).toBe("Current — title");
    expect(canvasProps.last!.agents).toHaveLength(1);

    ctx.open = false;
    rerender(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(heading()).toBe("Current — title");
    expect(canvasProps.last!.agents).toEqual([]);
    expect(entries()).toEqual(["scopeAll", "Alpha group", "Current", "Loose"]);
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
    await flush();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["fresh"]);
    await act(async () => resolveSlow({ success: true, data: [worker("stale")] }));
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["fresh"]);
  });

  it("stays on its scope when the page's project changes behind the open view", async () => {
    ctx.open = true;
    fetchAction.mockResolvedValueOnce({ success: true, data: [worker("first-project-agent")] });
    const { rerender } = render(<PixelCanvasWidget defaultScope={scopeOf("p1")} />);
    await flush();
    rerender(<PixelCanvasWidget defaultScope={scopeOf("p2")} />);
    await flush();
    rerender(<PixelCanvasWidget defaultScope={defaultWorkspaceScope(null)} />);
    await flush();
    expect(fetchAction).toHaveBeenCalledTimes(1);
    expect(fetchAction).toHaveBeenCalledWith(scopeOf("p1"));
    expect(canvasProps.last!.agents.map((a) => a.key)).toEqual(["first-project-agent"]);
    // The next refresh is still for the scope the view opened on.
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(fetchAction).toHaveBeenLastCalledWith(scopeOf("p1"));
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

// Two groups and a loose project. Agents are working in the projects named in `active`.
const list = (...active: string[]) => {
  const mark = (project: { uuid: string; name: string }) => ({ ...project, active: active.includes(project.uuid) });
  return {
    groups: [
      { uuid: "g1", name: "Alpha group", projects: [{ uuid: "pa", name: "Alpha one" }, { uuid: "p", name: "Current" }].map(mark) },
      { uuid: "g2", name: "Quiet group", projects: [{ uuid: "pq", name: "Quiet one" }].map(mark) },
    ],
    ungrouped: [{ uuid: "pu", name: "Loose" }].map(mark),
  };
};
const loaded = (...active: string[]) => ({ success: true, data: list(...active) });
// Agents work in the page's project and in a loose one; "Alpha one" and the whole Quiet group are idle.
const options = list("p", "pu");
const ALL = { kind: "all" } as const;
// The two ways a list request comes back without a list.
const LIST_FAILURES = [
  ["is refused", () => optionsAction.mockResolvedValue({ success: false })],
  ["fails", () => optionsAction.mockRejectedValue(new Error("network"))],
] as const;
// Close the view and open it again from the page's project; `whileClosed` runs in between.
const reopen = async (rerender: (ui: ReactElement) => void, whileClosed: () => void = () => {}) => {
  ctx.open = false;
  rerender(<PixelCanvasWidget defaultScope={P} />);
  await flush();
  whileClosed();
  ctx.open = true;
  rerender(<PixelCanvasWidget defaultScope={P} />);
  await flush();
};
const emit = (event: Record<string, unknown>) => act(() => { stream.listeners.forEach((cb) => cb(event)); });
const change = (projectUuid: string, extra: Record<string, unknown> = {}) =>
  ({ entityType: "task", entityUuid: "t", action: "updated", projectUuid, ...extra });
// A request that stays in flight until the test answers it.
function pending<T>(mock: typeof optionsAction) {
  let answer: (value: T) => void = () => {};
  mock.mockReturnValueOnce(new Promise<T>((resolve) => (answer = resolve)));
  return (value: T) => act(async () => answer(value));
}
// Every button but the size toggle is a scope entry here (no agents, so no inspect list).
const entries = () => screen.getAllByRole("button").map((b) => b.textContent).filter((label) => label !== "fullSize");
// The window title; the hidden description repeats the bare view name after it.
const heading = () => screen.getAllByText(/title$/)[0].textContent;
const scopesFetched = () => fetchAction.mock.calls.map(([scope]) => scope);
const recheck = () => act(() => vi.advanceTimersByTimeAsync(30_000));

describe("PixelCanvasWidget scope", () => {
  beforeEach(() => {
    ctx.open = true;
    optionsAction.mockResolvedValue({ success: true, data: options });
  });

  it("opens on the default scope and names it in the title, never leaving it empty", async () => {
    const { unmount } = render(<PixelCanvasWidget defaultScope={defaultWorkspaceScope(null)} />);
    await flush();
    expect(fetchAction).toHaveBeenLastCalledWith(ALL);
    expect(heading()).toBe("scopeAll — title");
    unmount();

    optionsAction.mockResolvedValue({ success: false });
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(fetchAction).toHaveBeenLastCalledWith(P);
    expect(heading()).toBe("scopeProjectFallback — title");
    expect(entries()).toEqual(["scopeAll", "scopeProjectFallback"]);
  });

  it("lists all projects, then the groups and projects where agents are working, and titles the project by name", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(heading()).toBe("Current — title");
    expect(entries()).toEqual(["scopeAll", "Alpha group", "Current", "Loose"]);
  });

  it("lists only all projects when nobody is working anywhere", async () => {
    optionsAction.mockResolvedValue(loaded());
    render(<PixelCanvasWidget defaultScope={defaultWorkspaceScope(null)} />);
    await flush();
    expect(entries()).toEqual(["scopeAll"]);
  });

  it("switches scope in place: refetches for it, retitles, and leaves the view open", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Alpha group" }));
    await flush();
    expect(fetchAction).toHaveBeenLastCalledWith({ kind: "group", groupUuid: "g1" });
    expect(heading()).toBe("Alpha group — title");
    fireEvent.click(screen.getByRole("button", { name: "scopeAll" }));
    await flush();
    expect(fetchAction).toHaveBeenLastCalledWith(ALL);
    expect(heading()).toBe("scopeAll — title");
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

  it("links a multi-project entity to its own project", async () => {
    fetchAction.mockResolvedValueOnce({
      success: true,
      data: [{ ...worker("a"), entity: { type: "task", uuid: "t9", title: "Elsewhere", projectUuid: "pa" } }],
    });
    render(<PixelCanvasWidget defaultScope={ALL} />);
    await flush();
    act(() => canvasProps.last!.onAgentsSelect(["a"]));
    expect(screen.getByRole("link", { name: "Elsewhere" }).getAttribute("href")).toBe("/projects/pa/tasks/t9");
  });
});

describe("PixelCanvasWidget opening", () => {
  beforeEach(() => {
    ctx.open = true;
  });

  it("opens on the page's project when agents are working in it, once this opening's list has loaded", async () => {
    const answer = pending(optionsAction);
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    // Undecided: no project is named or fetched, and the scene is empty.
    expect(heading()).toBe("title");
    expect(entries()).toEqual(["scopeAll"]);
    expect(fetchAction).not.toHaveBeenCalled();
    expect(canvasProps.last!.agents).toEqual([]);

    await answer(loaded("p"));
    expect(scopesFetched()).toEqual([P]);
    expect(heading()).toBe("Current — title");
  });

  it("opens on all projects when nobody is working in the page's project, without fetching or showing it first", async () => {
    const answer = pending(optionsAction);
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(screen.queryByText(/Current|scopeProjectFallback/)).toBeNull();
    await answer(loaded("pu"));
    expect(scopesFetched()).toEqual([ALL]);
    expect(heading()).toBe("scopeAll — title");
    expect(entries()).toEqual(["scopeAll", "Loose"]);
    await recheck();
    expect(scopesFetched()).toEqual([ALL, ALL]);
  });

  it.each(LIST_FAILURES)("opens on the page's project when the list for this opening %s", async (_how, fail) => {
    fail();
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(scopesFetched()).toEqual([P]);
    expect(heading()).toBe("scopeProjectFallback — title");
  });

  it("opens on all projects at once from a page outside any project, before the list has loaded", async () => {
    const answer = pending(optionsAction);
    render(<PixelCanvasWidget defaultScope={defaultWorkspaceScope(null)} />);
    await flush();
    expect(scopesFetched()).toEqual([ALL]);
    expect(heading()).toBe("scopeAll — title");
    await answer(loaded("p"));
    expect(scopesFetched()).toEqual([ALL]);
    expect(entries()).toEqual(["scopeAll", "Alpha group", "Current"]);
  });

  it("decides again on a second opening, after the project stopped and after it started being active", async () => {
    optionsAction.mockResolvedValue(loaded("p", "pu"));
    const { rerender } = render(<PixelCanvasWidget defaultScope={P} />);
    const again = () => reopen(rerender, () => fetchAction.mockClear());
    await flush();
    expect(scopesFetched()).toEqual([P]);

    // Work stopped while the view was closed. The earlier list said active; it must not be used.
    let answer = pending(optionsAction);
    await again();
    expect(heading()).toBe("title");
    expect(entries()).toEqual(["scopeAll"]);
    expect(fetchAction).not.toHaveBeenCalled();
    await answer(loaded("pu"));
    expect(scopesFetched()).toEqual([ALL]);
    expect(heading()).toBe("scopeAll — title");

    // And started again before the third opening.
    answer = pending(optionsAction);
    await again();
    expect(fetchAction).not.toHaveBeenCalled();
    await answer(loaded("p"));
    expect(scopesFetched()).toEqual([P]);
    expect(heading()).toBe("Current — title");
  });

  it("re-applies the default each time the view opens, dropping the scope picked before", async () => {
    optionsAction.mockResolvedValue(loaded("p", "pu"));
    const { rerender } = render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Loose" }));
    await flush();
    expect(fetchAction).toHaveBeenLastCalledWith(scopeOf("pu"));

    await reopen(rerender);
    expect(fetchAction).toHaveBeenLastCalledWith(P);
  });

  it("keeps a scope picked while the list is still loading", async () => {
    const answer = pending(optionsAction);
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "scopeAll" }));
    await flush();
    expect(scopesFetched()).toEqual([ALL]);
    await answer(loaded("p"));
    expect(scopesFetched()).toEqual([ALL]);
    expect(heading()).toBe("scopeAll — title");
  });

  it("ignores a list that an earlier opening asked for", async () => {
    const answerFirst = pending(optionsAction);
    const { rerender } = render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    ctx.open = false;
    rerender(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    const answerSecond = pending(optionsAction);
    ctx.open = true;
    rerender(<PixelCanvasWidget defaultScope={P} />);
    await flush();

    await answerFirst(loaded("p"));
    expect(fetchAction).not.toHaveBeenCalled();
    expect(heading()).toBe("title");
    await answerSecond(loaded());
    expect(scopesFetched()).toEqual([ALL]);
  });

  it("decides on the project the view was opened from, even if the page changes before the list loads", async () => {
    const answer = pending(optionsAction);
    const { rerender } = render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    rerender(<PixelCanvasWidget defaultScope={scopeOf("pu")} />);
    await answer(loaded("p", "pu"));
    expect(scopesFetched()).toEqual([P]);
  });
});

describe("PixelCanvasWidget viewed scope", () => {
  beforeEach(() => {
    ctx.open = true;
    optionsAction.mockResolvedValue(loaded("p", "pu"));
  });

  it("keeps the viewed project, with its name and place, when work there stops, and drops it after a switch", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    optionsAction.mockResolvedValue(loaded("pa", "pu"));
    await recheck();
    expect(heading()).toBe("Current — title");
    expect(entries()).toEqual(["scopeAll", "Alpha group", "Alpha one", "Current", "Loose"]);
    expect(scopesFetched()).toEqual([P, P]);

    fireEvent.click(screen.getByRole("button", { name: "Loose" }));
    await flush();
    expect(entries()).toEqual(["scopeAll", "Alpha group", "Alpha one", "Loose"]);
  });

  it("keeps a viewed group whose last active project went quiet, and drops it after a switch", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Alpha group" }));
    await flush();
    optionsAction.mockResolvedValue(loaded("pu"));
    await recheck();
    expect(heading()).toBe("Alpha group — title");
    expect(entries()).toEqual(["scopeAll", "Alpha group", "Loose"]);
    expect(fetchAction).toHaveBeenLastCalledWith({ kind: "group", groupUuid: "g1" });

    fireEvent.click(screen.getByRole("button", { name: "scopeAll" }));
    await flush();
    expect(entries()).toEqual(["scopeAll", "Loose"]);
  });

  it("stays on all projects when the page's project becomes active while the view is open", async () => {
    optionsAction.mockResolvedValue(loaded("pu"));
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    optionsAction.mockResolvedValue(loaded("p", "pu"));
    await recheck();
    expect(heading()).toBe("scopeAll — title");
    expect(scopesFetched()).toEqual([ALL, ALL]);
    // It is offered now, but only the person moves the view there.
    expect(entries()).toEqual(["scopeAll", "Alpha group", "Current", "Loose"]);
  });

  it.each([
    ["project", null, "scopeProjectFallback"],
    ["group", "Alpha group", "scopeGroupFallback"],
  ])("shows a plain entry, never a blank, when the viewed %s is gone from a reloaded list", async (_kind, pick, fallback) => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    if (pick) {
      fireEvent.click(screen.getByRole("button", { name: pick }));
      await flush();
    }
    // Deleted, or access lost: the reloaded list has neither the project nor its group.
    optionsAction.mockResolvedValue({ success: true, data: { groups: [], ungrouped: list("pu").ungrouped } });
    await recheck();
    expect(heading()).toBe(`${fallback} — title`);
    expect(entries()).toEqual(["scopeAll", fallback, "Loose"]);
    // Still viewed until the person switches; the roster then reports the lost access by itself.
    expect(fetchAction).toHaveBeenLastCalledWith(pick ? { kind: "group", groupUuid: "g1" } : P);

    fireEvent.click(screen.getByRole("button", { name: "Loose" }));
    await flush();
    expect(entries()).toEqual(["scopeAll", "Loose"]);
  });

  it.each(LIST_FAILURES)("keeps the last list and the viewed scope when a refresh %s", async (_how, fail) => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fail();
    await recheck();
    expect(entries()).toEqual(["scopeAll", "Alpha group", "Current", "Loose"]);
    expect(heading()).toBe("Current — title");
    // The next good list is applied again.
    optionsAction.mockResolvedValue(loaded("p"));
    await recheck();
    expect(entries()).toEqual(["scopeAll", "Alpha group", "Current"]);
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

  it("refreshes a group scope when work starts in a quiet project of the group, but not for an outside project", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Alpha group" }));
    await flush();
    fetchAction.mockClear();
    await emit(change("pu"));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(fetchAction).not.toHaveBeenCalled();
    // "Alpha one" is not active, so it is not in the dropdown; its events still belong to the group.
    expect(entries()).not.toContain("Alpha one");
    await emit(change("pa"));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(fetchAction).toHaveBeenCalledTimes(1);
    expect(fetchAction).toHaveBeenLastCalledWith({ kind: "group", groupUuid: "g1" });
  });

  it("refreshes all projects on any change event, and ignores presence, execution and untagged traffic", async () => {
    render(<PixelCanvasWidget defaultScope={ALL} />);
    await flush();
    fetchAction.mockClear();
    optionsAction.mockClear();
    await emit({ type: "presence", ...change("pu") });
    await emit({ type: "execution", connectionUuid: "c" });
    await emit({ type: "notification" });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(fetchAction).not.toHaveBeenCalled();
    expect(optionsAction).not.toHaveBeenCalled();
    await emit(change("pu"));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(fetchAction).toHaveBeenCalledTimes(1);
  });

  it("reads the roster and the list again after the stream reconnects, and stops listening when closed", async () => {
    const { rerender } = render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fetchAction.mockClear();
    optionsAction.mockClear();
    stream.openGeneration = 2;
    rerender(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(fetchAction).toHaveBeenCalledTimes(1);
    expect(optionsAction).toHaveBeenCalledTimes(1);

    ctx.open = false;
    rerender(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    expect(stream.listeners.size).toBe(0);
    optionsAction.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(optionsAction).not.toHaveBeenCalled();
  });
});

describe("PixelCanvasWidget live list", () => {
  beforeEach(() => {
    ctx.open = true;
    optionsAction.mockResolvedValue({ success: true, data: options });
  });

  it("follows a task change in any visible project, one reload for a burst, without touching the viewed scope", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fetchAction.mockClear();
    optionsAction.mockClear().mockResolvedValue(loaded("p", "pq"));
    // Work starts in a project outside the viewed scope, and stops in another.
    await emit(change("pq"));
    await emit(change("pu"));
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(optionsAction).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(optionsAction).toHaveBeenCalledTimes(1);
    expect(entries()).toEqual(["scopeAll", "Alpha group", "Quiet group", "Current", "Quiet one"]);
    expect(heading()).toBe("Current — title");
    expect(fetchAction).not.toHaveBeenCalled();
  });

  it("rechecks the list every 30s, for agents that went online or offline without an event", async () => {
    render(<PixelCanvasWidget defaultScope={ALL} />);
    await flush();
    expect(optionsAction).toHaveBeenCalledTimes(1);
    optionsAction.mockResolvedValue(loaded("pu"));
    await recheck();
    expect(optionsAction).toHaveBeenCalledTimes(2);
    expect(entries()).toEqual(["scopeAll", "Loose"]);
    await recheck();
    expect(optionsAction).toHaveBeenCalledTimes(3);
  });

  it("asks for the roster before the list on an event, so the scene does not wait for the list", async () => {
    const order: string[] = [];
    render(<PixelCanvasWidget defaultScope={ALL} />);
    await flush();
    fetchAction.mockImplementation(async () => { order.push("roster"); return { success: true, data: [] }; });
    optionsAction.mockImplementation(async () => { order.push("list"); return { success: true, data: options }; });
    await emit(change("pu"));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(order).toEqual(["roster", "list"]);
  });

  it("ignores a list that arrives after a newer one", async () => {
    render(<PixelCanvasWidget defaultScope={ALL} />);
    await flush();
    const answerSlow = pending(optionsAction);
    await recheck();
    optionsAction.mockResolvedValue(loaded("pq"));
    await recheck();
    expect(entries()).toEqual(["scopeAll", "Quiet group", "Quiet one"]);
    await answerSlow(loaded("p", "pa", "pu"));
    expect(entries()).toEqual(["scopeAll", "Quiet group", "Quiet one"]);
  });

  it("waits for a running list request instead of superseding it under steady events", async () => {
    render(<PixelCanvasWidget defaultScope={ALL} />);
    await flush();
    optionsAction.mockClear();
    const answerSlow = pending(optionsAction);
    await emit(change("pu"));
    await act(() => vi.advanceTimersByTimeAsync(1_000)); // starts the slow request
    await emit(change("pu"));
    await act(() => vi.advanceTimersByTimeAsync(3_000)); // still running: no second request
    expect(optionsAction).toHaveBeenCalledTimes(1);
    optionsAction.mockResolvedValue(loaded("pq"));
    await answerSlow(loaded("pu"));
    expect(entries()).toEqual(["scopeAll", "Loose"]);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(optionsAction).toHaveBeenCalledTimes(2);
    expect(entries()).toEqual(["scopeAll", "Quiet group", "Quiet one"]);
  });
});

describe("PixelCanvasWidget open dropdown", () => {
  beforeEach(() => {
    ctx.open = true;
    optionsAction.mockResolvedValue({ success: true, data: options });
  });

  it("holds a new list while the dropdown is open and applies the newest one when it closes", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    const before = entries();
    act(() => picker.setOpen(true));
    optionsAction.mockResolvedValue(loaded("pa"));
    await recheck();
    optionsAction.mockResolvedValue(loaded("pq"));
    await emit(change("pq"));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(optionsAction).toHaveBeenCalledTimes(3);
    expect(entries()).toEqual(before);

    act(() => picker.setOpen(false));
    expect(entries()).toEqual(["scopeAll", "Quiet group", "Current", "Quiet one"]);
    expect(heading()).toBe("Current — title");
  });

  it("keeps the held list when a later refresh fails while the dropdown is open", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    act(() => picker.setOpen(true));
    optionsAction.mockResolvedValue(loaded("pa"));
    await recheck();
    optionsAction.mockResolvedValue({ success: false });
    await recheck();
    act(() => picker.setOpen(false));
    expect(entries()).toEqual(["scopeAll", "Alpha group", "Alpha one", "Current"]);
  });

  it("changes nothing on close when no list arrived, or only a failed refresh", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    const before = entries();
    act(() => picker.setOpen(true));
    act(() => picker.setOpen(false));
    expect(entries()).toEqual(before);
    act(() => picker.setOpen(true));
    optionsAction.mockResolvedValue({ success: false });
    await recheck();
    act(() => picker.setOpen(false));
    expect(entries()).toEqual(before);
    expect(heading()).toBe("Current — title");
    expect(scopesFetched()).toEqual([P, P]);
  });

  it("moves to the entry picked from the list as it was shown, then applies the held list", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    act(() => picker.setOpen(true));
    // "Loose" goes quiet while the dropdown shows it; the click still lands on it.
    optionsAction.mockResolvedValue(loaded("p"));
    await recheck();
    fireEvent.click(screen.getByRole("button", { name: "Loose" }));
    act(() => picker.setOpen(false));
    await flush();
    expect(fetchAction).toHaveBeenLastCalledWith(scopeOf("pu"));
    expect(heading()).toBe("Loose — title");
    expect(entries()).toEqual(["scopeAll", "Alpha group", "Current", "Loose"]);
  });

  it("holds the opening's decision too while the dropdown is open, and a pick made meanwhile wins", async () => {
    let answer = pending(optionsAction);
    const { rerender } = render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    act(() => picker.setOpen(true));
    await answer(loaded("p"));
    expect(heading()).toBe("title");
    expect(entries()).toEqual(["scopeAll"]);
    expect(fetchAction).not.toHaveBeenCalled();
    act(() => picker.setOpen(false));
    await flush();
    expect(scopesFetched()).toEqual([P]);
    expect(heading()).toBe("Current — title");

    await reopen(rerender, () => {
      fetchAction.mockClear();
      answer = pending(optionsAction);
    });
    act(() => picker.setOpen(true));
    await answer(loaded("p"));
    fireEvent.click(screen.getByRole("button", { name: "scopeAll" }));
    act(() => picker.setOpen(false));
    await flush();
    expect(scopesFetched()).toEqual([ALL]);
    expect(heading()).toBe("scopeAll — title");
  });

  it("does not carry a held list or an open dropdown into the next opening", async () => {
    const { rerender } = render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    act(() => picker.setOpen(true));
    optionsAction.mockResolvedValue(loaded("pa"));
    await recheck();
    await reopen(rerender, () => optionsAction.mockResolvedValue(loaded("p", "pq")));
    expect(entries()).toEqual(["scopeAll", "Alpha group", "Quiet group", "Current", "Quiet one"]);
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

  it("keeps a pending refresh when a reloaded list lands after an event", async () => {
    render(<PixelCanvasWidget defaultScope={P} />);
    await flush();
    fetchAction.mockClear();
    const answer = pending(optionsAction);
    await emit(change("p"));
    await act(() => vi.advanceTimersByTimeAsync(1_000)); // roster refresh, and the list reload that stays in flight
    expect(fetchAction).toHaveBeenCalledTimes(1);
    await emit(change("p"));
    await act(() => vi.advanceTimersByTimeAsync(500));
    await answer(loaded("p", "pa"));
    expect(entries()).toContain("Alpha one");
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(fetchAction).toHaveBeenCalledTimes(2);
  });
});
