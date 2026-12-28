// @vitest-environment jsdom
//
// Live structural updates — verifies the resource-graph wires its re-fetch +
// reconcile loop to the existing project SSE entity-change delivery, and that
// expand/collapse survivor state is preserved across a live refetch (NOT
// cleared like the initial-mount / project-change path does).
//
// Rendering is delegated to the dynamically-imported mind-map canvas (exported
// under the preserved `ForceGraphCanvas` alias). We mock that canvas so the
// test runs headless and can assert on the exact node/link set it receives —
// which is the data contract that matters here (the canvas's own deterministic
// painting is its concern). The signals under test:
//   - useRealtimeEntityTypeEvent is subscribed for all four entity types
//   - firing any subscriber triggers exactly one re-fetch through the SAME
//     aggregation endpoint (no new transport)
//   - a re-fetch reconciles into the canvas: a new node appears, a removed
//     node drops out

import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, waitFor, act, fireEvent } from "@testing-library/react";

// Capture realtime subscribers so a test can fire a refetch on demand, keyed
// by entityType. Mirrors the idea-tracker test pattern.
const realtimeCallbacks = new Map<string, () => void>();
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityTypeEvent: (type: string, cb: () => void) => {
    realtimeCallbacks.set(type, cb);
  },
}));

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

// next/dynamic — return the resolved module's component synchronously so the
// canvas mock renders inline (no Suspense/loading dance in the test).
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<unknown>) => {
    // The real call is dynamic(() => import(...).then(m => m.ForceGraphCanvas)).
    // We don't actually invoke the loader — we return our stub directly.
    void loader;
    return MockForceGraphCanvas;
  },
}));

// Capture the nodes/links the canvas receives on each render so tests can
// assert reconcile behavior. The mock serializes `id:status` per node so a
// status-only change (no count change) is observable from the DOM.
function MockForceGraphCanvas({
  nodes,
  onNodeClick,
  fitRequest,
  selectedId,
  chainOf,
}: {
  nodes: { id: string; type: string; status?: string }[];
  fitRequest: number;
  chainOf?: (id: string) => Set<string>;
  links: unknown[];
  selectedId: string | null;
  onNodeClick: (id: string, type: string, onAffordance: boolean) => void;
}) {
  return (
    <div
      data-testid="force-canvas"
      data-node-count={nodes.length}
      data-fit-request={fitRequest}
      data-selected-chain={selectedId ? [...(chainOf?.(selectedId) ?? [])].sort().join(",") : ""}
      data-selected-id={selectedId ?? ""}
      data-node-statuses={nodes
        .map((n) => `${n.id}:${n.status ?? ""}`)
        .join(",")}
    >
      {nodes.map(({ id, type }) => (
        <button key={id} type="button" data-testid={`card-${id}`} onClick={() => onNodeClick(id, type, false)} />
      ))}
      {nodes.some((n) => n.id === "task-1") && (
        <button type="button" data-testid="open-task-1" onClick={() => onNodeClick("task-1", "task", false)} />
      )}
    </div>
  );
}

// Mirror panel addresses and allow a deep link to replace the current panel.
vi.mock("@/hooks/use-panel-url", async () => {
  const { useEffect, useState } = await import("react");
  return {
    usePanelUrl() {
      const [panel, setPanel] = useState<{ selectedId: string; selectedTab: string } | null>(null);
      useEffect(() => {
        const read = () => {
          const url = new URLSearchParams(location.search);
          const selectedId = url.get("panel");
          setPanel(selectedId ? { selectedId, selectedTab: url.get("tab") ?? "" } : null);
        };
        window.addEventListener("popstate", read);
        return () => window.removeEventListener("popstate", read);
      }, []);
      return {
        selectedId: panel?.selectedId ?? null,
        selectedTab: panel?.selectedTab ?? null,
        openPanel: (selectedId: string, selectedTab = "") => setPanel({ selectedId, selectedTab }),
        closePanel: () => setPanel(null),
      };
    },
  };
});

vi.mock(
  "@/app/(dashboard)/projects/[uuid]/dashboard/panels/idea-detail-panel",
  () => ({
  IdeaDetailPanel: ({ onClose }: { onClose: () => void }) => (
    <button data-testid="close-idea-panel" onClick={onClose}>Close</button>
  ),
}),
);
vi.mock(
  "@/app/(dashboard)/projects/[uuid]/tasks/task-detail-panel",
  () => ({
    TaskDetailPanel: ({ task, onStatusRefused }: { task: { status: string }; onStatusRefused?: () => void }) => (
      <button type="button" data-testid="refuse-reopen" onClick={onStatusRefused}>{task.status}</button>
    ),
  }),
);
vi.mock(
  "@/app/(dashboard)/projects/[uuid]/dashboard/panels/document-panel",
  () => ({ DocumentPanel: () => null }),
);
vi.mock(
  "@/app/(dashboard)/projects/[uuid]/dashboard/panels/actions",
  () => ({ getTaskAction: vi.fn() }),
);

// AnimatedEmptyState wraps children — pass through.
vi.mock("@/components/animated-empty-state", () => ({
  AnimatedEmptyState: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

// Return a STABLE translator function on every render — a fresh closure each
// call churns `t` identity → cascades into reloadGraph's useCallback deps →
// the initial-fetch effect re-runs every render → infinite loop.
const stableTranslator = (key: string) => key;
vi.mock("next-intl", () => ({
  useTranslations: () => stableTranslator,
}));

import { ResourceGraph } from "../resource-graph";
import { getTaskAction } from "@/app/(dashboard)/projects/[uuid]/dashboard/panels/actions";

const PROJECT = "p-0000-0000-0000-000000000001";
const USER = "u-0000-0000-0000-000000000001";

const PAYLOAD_BEFORE = {
  nodes: [
    { uuid: "idea-1", type: "idea", title: "Idea one" },
    { uuid: "task-1", type: "task", title: "Task A", proposalUuid: null },
  ],
  edges: [],
};

const PAYLOAD_AFTER = {
  nodes: [
    { uuid: "idea-1", type: "idea", title: "Idea one" },
    { uuid: "task-1", type: "task", title: "Task A", proposalUuid: null },
    { uuid: "task-2", type: "task", title: "Task B", proposalUuid: null },
  ],
  edges: [{ from: "task-1", to: "task-2", kind: "depends" }],
};

beforeEach(() => {
  realtimeCallbacks.clear();
  vi.restoreAllMocks();

  // jsdom doesn't ship matchMedia — the component uses it for the wide-screen
  // breakpoint that toggles side-by-side mode on Task/Document panels.
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

function mockFetchSequence(payloads: unknown[]) {
  let i = 0;
  return vi.fn((..._args: unknown[]) => {
    void _args;
    const data = payloads[Math.min(i, payloads.length - 1)];
    i++;
    return Promise.resolve({
      ok: true,
      json: async () => ({ success: true, data }),
    });
  });
}

describe("ResourceGraph — live structural updates", () => {
  it("subscribes to all four entity types on the project SSE stream", async () => {
    const fetchMock = mockFetchSequence([PAYLOAD_BEFORE]);
    vi.stubGlobal("fetch", fetchMock);

    render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // The canvas must reuse the existing project SSE entity-change delivery
    // rather than introduce a new transport. The four types are exactly the
    // four it can render (and the four the aggregation returns).
    expect(realtimeCallbacks.has("idea")).toBe(true);
    expect(realtimeCallbacks.has("proposal")).toBe(true);
    expect(realtimeCallbacks.has("task")).toBe(true);
    expect(realtimeCallbacks.has("document")).toBe(true);
  });

  it("re-fetches the aggregation when an entity-change event fires", async () => {
    const fetchMock = mockFetchSequence([PAYLOAD_BEFORE, PAYLOAD_AFTER]);
    vi.stubGlobal("fetch", fetchMock);

    render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe(
      `/api/projects/${PROJECT}/resource-graph`,
    );

    await act(async () => {
      await realtimeCallbacks.get("task")?.();
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1][0]).toBe(
      `/api/projects/${PROJECT}/resource-graph`,
    );
  });

  it("emits the new node into the next render — re-fetch reconciles into the canvas", async () => {
    const fetchMock = mockFetchSequence([PAYLOAD_BEFORE, PAYLOAD_AFTER]);
    vi.stubGlobal("fetch", fetchMock);

    const { getByTestId } = render(
      <ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />,
    );

    // First paint: 2 nodes.
    await waitFor(() => {
      expect(getByTestId("force-canvas").getAttribute("data-node-count")).toBe("2");
    });

    await act(async () => {
      await realtimeCallbacks.get("task")?.();
    });

    // Second paint: 3 nodes (the new task arrived).
    await waitFor(() => {
      expect(getByTestId("force-canvas").getAttribute("data-node-count")).toBe("3");
    });
  });

  it("a status change on a SURVIVING node is reflected after the refetch (Tech Design D4, AC #4)", async () => {
    // Same node set before and after — only `status` flips. The reconcile must
    // carry the new field through (the parent rebuilds forceNodes from the
    // freshly fetched aggregation, replacing node objects wholesale, so this
    // works automatically — the test pins that the contract holds).
    const BEFORE = {
      nodes: [
        {
          uuid: "task-1",
          type: "task",
          title: "Task A",
          status: "in_progress",
          proposalUuid: null,
        },
      ],
      edges: [],
    };
    const AFTER = {
      nodes: [
        {
          uuid: "task-1",
          type: "task",
          title: "Task A",
          status: "done",
          proposalUuid: null,
        },
      ],
      edges: [],
    };
    const fetchMock = mockFetchSequence([BEFORE, AFTER]);
    vi.stubGlobal("fetch", fetchMock);

    const { getByTestId } = render(
      <ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />,
    );

    // First paint: task-1 in_progress.
    await waitFor(() => {
      expect(getByTestId("force-canvas").getAttribute("data-node-statuses")).toBe(
        "task-1:in_progress",
      );
    });

    // SSE fires → re-fetch returns the same node with a new status.
    await act(async () => {
      await realtimeCallbacks.get("task")?.();
    });

    // Second paint: same node count, new status carried through.
    await waitFor(() => {
      expect(getByTestId("force-canvas").getAttribute("data-node-statuses")).toBe(
        "task-1:done",
      );
    });
  });

  it("reloads the open task when a task changes, so its panel shows the task as last saved", async () => {
    vi.stubGlobal("fetch", mockFetchSequence([PAYLOAD_BEFORE, PAYLOAD_BEFORE]));
    const task = (status: string) =>
      ({ success: true, data: { uuid: "task-1", status } }) as unknown as Awaited<ReturnType<typeof getTaskAction>>;
    vi.mocked(getTaskAction).mockResolvedValueOnce(task("open")).mockResolvedValueOnce(task("in_progress"));

    const { findByTestId } = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    fireEvent.click(await findByTestId("open-task-1"));
    const panel = await findByTestId("refuse-reopen");
    expect(panel.textContent).toBe("open");

    await act(async () => { realtimeCallbacks.get("task")!(); });
    await waitFor(() => expect(panel.textContent).toBe("in_progress"));
  });

  it("reloads the open task when its panel reports a refused reopen", async () => {
    vi.stubGlobal("fetch", mockFetchSequence([PAYLOAD_BEFORE]));
    const task = (status: string) =>
      ({ success: true, data: { uuid: "task-1", status } }) as unknown as Awaited<ReturnType<typeof getTaskAction>>;
    vi.mocked(getTaskAction).mockResolvedValueOnce(task("done")).mockResolvedValueOnce(task("closed"));

    const { findByTestId } = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    fireEvent.click(await findByTestId("open-task-1"));
    const panel = await findByTestId("refuse-reopen");
    expect(panel.textContent).toBe("done");

    fireEvent.click(panel);
    await waitFor(() => expect(panel.textContent).toBe("closed"));
  });

  it("a removed node drops out of the next render — reconcile keeps the graph in sync", async () => {
    const REMOVED = {
      nodes: [{ uuid: "idea-1", type: "idea", title: "Idea one" }],
      edges: [],
    };
    const fetchMock = mockFetchSequence([PAYLOAD_BEFORE, REMOVED]);
    vi.stubGlobal("fetch", fetchMock);

    const { getByTestId } = render(
      <ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />,
    );

    await waitFor(() => {
      expect(getByTestId("force-canvas").getAttribute("data-node-count")).toBe("2");
    });

    await act(async () => {
      await realtimeCallbacks.get("task")?.();
    });

    await waitFor(() => {
      expect(getByTestId("force-canvas").getAttribute("data-node-count")).toBe("1");
    });
  });
});

describe("ResourceGraph — open by default and refit", () => {
  const initial = {
    nodes: [
      ...PAYLOAD_BEFORE.nodes,
      { uuid: "survey", type: "proposal", title: "Trail survey", sourceIdeaUuids: ["idea-1"] },
      { uuid: "loose-brief", type: "document", title: "Trail notes" },
    ],
    edges: [],
  };

  it("shows an idea's proposal alongside a loose document and task on the first render", async () => {
    vi.stubGlobal("fetch", mockFetchSequence([initial]));
    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    const canvas = await view.findByTestId("force-canvas");
    expect(canvas.getAttribute("data-node-count")).toBe("4");
    expect(view.getByTestId("card-survey")).toBeTruthy();

    const action = view.getByTestId("graph-expand-toggle");
    expect(action.getAttribute("aria-label")).toBe("graph.collapseAll");
    fireEvent.click(action);
    expect(view.queryByTestId("card-survey")).toBeNull();
    expect(canvas.getAttribute("data-fit-request")).toBe("1");

    fireEvent.click(action);
    expect(view.getByTestId("card-survey")).toBeTruthy();
    expect(canvas.getAttribute("data-fit-request")).toBe("2");
  });

  it("retains a user's closure without refitting on a live update", async () => {
    const updated = {
      ...initial,
      nodes: [...initial.nodes, { uuid: "refine-survey", type: "task", title: "Refine survey", ideaUuid: "idea-1" }],
    };
    vi.stubGlobal("fetch", mockFetchSequence([initial, updated]));
    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    const canvas = await view.findByTestId("force-canvas");
    fireEvent.click(view.getByTestId("graph-expand-toggle"));

    await act(async () => { realtimeCallbacks.get("task")?.(); });
    expect(view.queryByTestId("card-refine-survey")).toBeNull();
    expect(canvas.getAttribute("data-fit-request")).toBe("1");

    fireEvent.click(view.getByTestId("graph-expand-toggle"));
    expect(view.getByTestId("card-refine-survey")).toBeTruthy();
  });

  it("keeps the selected proposal's two-source chain while the idea panel is open", async () => {
    vi.stubGlobal("fetch", mockFetchSequence([{
      ...initial,
      nodes: [
        ...initial.nodes.filter(({ uuid }) => uuid !== "survey"),
        { uuid: "idea-2", type: "idea", title: "Second trail" },
        { uuid: "survey", type: "proposal", title: "Trail survey", sourceIdeaUuids: ["idea-1", "idea-2"] },
        { uuid: "sibling", type: "proposal", title: "Other route", sourceIdeaUuids: ["idea-1"] },
      ],
    }]));
    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    fireEvent.click(await view.findByTestId("card-survey"));
    expect(view.getByTestId("close-idea-panel")).toBeTruthy();
    expect(view.getByTestId("force-canvas").getAttribute("data-selected-id")).toBe("survey");
    expect(view.getByTestId("force-canvas").getAttribute("data-selected-chain")).toBe("idea-1,idea-2,survey");

    const previous = location.pathname + location.search;
    try {
      act(() => {
        history.replaceState(null, "", "?panel=idea-2&tab=elaboration");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      expect(view.getByTestId("force-canvas").getAttribute("data-selected-id")).toBe("idea-2");
    } finally {
      history.replaceState(null, "", previous);
    }
    fireEvent.click(view.getByTestId("close-idea-panel"));
    expect(view.getByTestId("force-canvas").getAttribute("data-selected-id")).toBe("");
  });

  it("opens the proposal itself when its source idea is missing", async () => {
    vi.stubGlobal("fetch", mockFetchSequence([{
      ...initial,
      nodes: [...initial.nodes, { uuid: "orphan", type: "proposal", title: "Camp survey", sourceIdeaUuids: ["deleted"] }],
    }]));
    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    fireEvent.click(await view.findByTestId("card-orphan"));
    expect(push).toHaveBeenCalledWith(`/projects/${PROJECT}/proposals/orphan`);
  });
});
