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
  fitBarRef,
  dimSelection,
  onBackgroundClick,
  selectedId,
  chainOf,
  currentMatchId,
  centerNodeId,
}: {
  nodes: { id: string; type: string; status?: string; hasAffordance?: boolean }[];
  fitRequest: number;
  fitBarRef?: React.RefObject<HTMLDivElement | null>;
  dimSelection?: boolean;
  onBackgroundClick?: () => void;
  chainOf?: (id: string) => Set<string>;
  currentMatchId?: string | null;
  centerNodeId?: string | null;
  links: unknown[];
  selectedId: string | null;
  onNodeClick: (id: string, type: string, onAffordance: boolean) => void;
}) {
  return (
    <div
      data-testid="force-canvas"
      data-node-count={nodes.length}
      data-fit-request={fitRequest}
      data-current-match={currentMatchId ?? ""}
      data-center-node={centerNodeId ?? ""}
      data-fit-above-bar={Boolean(fitBarRef)}
      data-dim-selection={dimSelection}
      data-selected-chain={selectedId ? [...(chainOf?.(selectedId) ?? [])].sort().join(",") : ""}
      data-selected-id={selectedId ?? ""}
      data-node-statuses={nodes
        .map((n) => `${n.id}:${n.status ?? ""}`)
        .join(",")}
    >
      <button type="button" data-testid="graph-background" onClick={onBackgroundClick} />
      {nodes.map(({ id, type, hasAffordance }) => (
        <React.Fragment key={id}>
          <button type="button" data-testid={`card-${id}`} onClick={() => onNodeClick(id, type, false)} />
          {hasAffordance && (
            <button type="button" data-testid={`expand-${id}`} onClick={() => onNodeClick(id, type, true)} />
          )}
        </React.Fragment>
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
        read();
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
    IdeaDetailPanel: ({ ideaUuid, onClose, onNavigate }: {
      ideaUuid: string;
      onClose: () => void;
      onNavigate: (id: string) => void;
    }) => (
      <>
        <button data-testid="close-idea-panel" onClick={onClose}>Close</button>
        <button type="button" onClick={() => onNavigate(ideaUuid === "idea-1" ? "idea-2" : "idea-1")}>
          {ideaUuid === "idea-1" ? "Open child idea" : "Open parent idea"}
        </button>
      </>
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
const stableTranslator = (key: string, vars?: { tasks?: number; documents?: number }) =>
  key === "graph.draftCounts" ? `${vars?.tasks} tasks, ${vars?.documents} documents in draft` : key;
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
  push.mockClear();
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
    vi.mocked(getTaskAction)
      .mockResolvedValueOnce(task("done"))
      .mockResolvedValueOnce({ success: false, error: "Unavailable" })
      .mockResolvedValueOnce(task("closed"));

    const { findByTestId } = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    fireEvent.click(await findByTestId("open-task-1"));
    const panel = await findByTestId("refuse-reopen");
    expect(panel.textContent).toBe("done");

    await act(async () => { fireEvent.click(panel); });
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

  it("keeps the selection and both source ideas when the proposal panel closes", async () => {
    vi.stubGlobal("fetch", mockFetchSequence([{
      ...initial,
      nodes: [
        ...initial.nodes.filter(({ uuid }) => uuid !== "survey"),
        { uuid: "idea-2", type: "idea", title: "Second trail" },
        {
          uuid: "survey", type: "proposal", title: "Trail survey",
          sourceIdeaUuids: ["idea-1", "idea-2"], draftCounts: { tasks: 3, documents: 2 },
        },
        { uuid: "sibling", type: "proposal", title: "Other route", sourceIdeaUuids: ["idea-1"] },
      ],
    }]));
    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    fireEvent.click(await view.findByTestId("card-survey"));
    const canvas = view.getByTestId("force-canvas");
    expect(canvas.getAttribute("data-selected-id")).toBe("survey");
    expect(canvas.getAttribute("data-selected-chain")).toBe("idea-1,idea-2,survey");
    expect(canvas.getAttribute("data-dim-selection")).toBe("true");

    const previous = location.pathname + location.search;
    try {
      act(() => {
        history.replaceState(null, "", "?panel=idea-1&tab=overview");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      fireEvent.click(view.getByTestId("close-idea-panel"));
    } finally {
      history.replaceState(null, "", previous);
    }
    expect(canvas.getAttribute("data-selected-id")).toBe("survey");
    expect(canvas.getAttribute("data-selected-chain")).toBe("idea-1,idea-2,survey");
    expect(canvas.getAttribute("data-dim-selection")).toBe("false");
    expect(view.getByRole("button", { name: "graph.chain.showOnly" })).toBeTruthy();
    expect(view.getByText("Trail survey")).toBeTruthy();
    expect(view.getByText("3 tasks, 2 documents in draft")).toBeTruthy();

    fireEvent.click(view.getByTestId("graph-background"));
    expect(canvas.getAttribute("data-selected-id")).toBe("");
    expect(view.queryByRole("button", { name: "graph.chain.showOnly" })).toBeNull();
  });

  it("keeps the newly linked idea selected after its panel closes", async () => {
    vi.stubGlobal("fetch", mockFetchSequence([{
      ...initial,
      nodes: [...initial.nodes, { uuid: "idea-2", type: "idea", title: "Second trail" }],
    }]));
    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    fireEvent.click(await view.findByTestId("card-survey"));

    const previous = location.pathname + location.search;
    try {
      act(() => {
        history.replaceState(null, "", "?panel=idea-2&tab=elaboration");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      fireEvent.click(view.getByTestId("close-idea-panel"));
      const canvas = view.getByTestId("force-canvas");
      expect(canvas.getAttribute("data-selected-id")).toBe("idea-2");
      expect(view.getByTestId("graph-chain-bar").textContent).toContain("Second trail");

      fireEvent.click(view.getByTestId("graph-background"));
      expect(canvas.getAttribute("data-selected-id")).toBe("");
      expect(view.queryByTestId("graph-chain-bar")).toBeNull();
    } finally {
      history.replaceState(null, "", previous);
    }
  });

  it.each([
    ["idea-1", "Open child idea", "idea-2", "Trail overlook"],
    ["idea-2", "Open parent idea", "idea-1", "Idea one"],
  ])("keeps the idea selected after navigating from %s and closing the panel", async (source, action, target, title) => {
    vi.stubGlobal("fetch", mockFetchSequence([{
      ...initial,
      nodes: [...initial.nodes, { uuid: "idea-2", type: "idea", title: "Trail overlook", parentIdeaUuid: "idea-1" }],
    }]));
    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    fireEvent.click(await view.findByTestId(`card-${source}`));
    fireEvent.click(view.getByRole("button", { name: action }));
    fireEvent.click(view.getByTestId("close-idea-panel"));
    const canvas = view.getByTestId("force-canvas");
    expect(canvas.getAttribute("data-selected-id")).toBe(target);
    expect(view.getByTestId("graph-chain-bar").textContent).toContain(title);

    fireEvent.click(view.getByTestId("graph-background"));
    expect(canvas.getAttribute("data-selected-id")).toBe("");
    expect(view.queryByTestId("graph-chain-bar")).toBeNull();
  });

  it.each(["task-1", "loose-brief"])("dims the graph while the %s panel data is pending", async (id) => {
    if (id === "task-1") vi.mocked(getTaskAction).mockImplementationOnce(() => new Promise(() => {}));
    const graphFetch = mockFetchSequence([initial]);
    const documentFetch = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", (url: string) =>
      url === "/api/documents/loose-brief" ? documentFetch() : graphFetch(url));

    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    fireEvent.click(await view.findByTestId(`card-${id}`));

    const canvas = view.getByTestId("force-canvas");
    expect(canvas.getAttribute("data-selected-id")).toBe(id);
    expect(canvas.getAttribute("data-dim-selection")).toBe("true");
    if (id === "loose-brief") {
      expect(documentFetch).toHaveBeenCalledOnce();
    } else {
      expect(getTaskAction).toHaveBeenCalledWith(id);
    }
  });

  it.each(["task-1", "loose-brief"])("stops dimming after a failed %s request and allows another click", async (id) => {
    const taskFetch = vi.mocked(getTaskAction);
    taskFetch.mockClear();
    if (id === "task-1") {
      taskFetch
        .mockResolvedValueOnce({ success: false, error: "Unavailable" })
        .mockImplementationOnce(() => new Promise(() => {}));
    }
    const graphFetch = mockFetchSequence([initial]);
    const documentFetch = vi.fn()
      .mockRejectedValueOnce(new Error("Unavailable"))
      .mockImplementationOnce(() => new Promise(() => {}));
    vi.stubGlobal("fetch", (url: string) =>
      url === "/api/documents/loose-brief" ? documentFetch() : graphFetch(url));

    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    const card = await view.findByTestId(`card-${id}`);
    const canvas = view.getByTestId("force-canvas");
    fireEvent.click(card);
    await waitFor(() => expect(canvas.getAttribute("data-dim-selection")).toBe("false"));
    expect(canvas.getAttribute("data-selected-id")).toBe(id);

    fireEvent.click(card);
    expect(canvas.getAttribute("data-dim-selection")).toBe("true");
    expect(id === "task-1" ? taskFetch : documentFetch).toHaveBeenCalledTimes(2);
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

  it("can follow a proposal without a source idea from search", async () => {
    vi.stubGlobal("fetch", mockFetchSequence([{
      ...initial,
      nodes: [
        ...initial.nodes,
        { uuid: "orphan", type: "proposal", title: "Camp survey" },
        { uuid: "camp-map", type: "document", title: "Camp map", proposalUuid: "orphan" },
      ],
    }]));
    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    fireEvent.change(await view.findByTestId("graph-search-input"), { target: { value: "Camp survey" } });
    fireEvent.click(view.getByRole("button", { name: "graph.chain.showOnly" }));
    expect(view.getByTestId("card-camp-map")).toBeTruthy();
    expect(view.queryByTestId("card-survey")).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });
});

describe("ResourceGraph — chain view", () => {
  const initial = {
    nodes: [
      { uuid: "idea-1", type: "idea", title: "Trail idea" },
      { uuid: "survey", type: "proposal", title: "Trail survey", sourceIdeaUuids: ["idea-1"] },
      { uuid: "brief", type: "document", title: "Survey brief", proposalUuid: "survey" },
      { uuid: "loose", type: "task", title: "Replace batteries" },
    ],
    edges: [],
  };

  it("opens the chain, keeps its target when another card is clicked, and refits on Show all", async () => {
    vi.stubGlobal("fetch", mockFetchSequence([initial]));
    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    const canvas = await view.findByTestId("force-canvas");
    fireEvent.click(view.getByTestId("expand-survey"));
    expect(view.queryByTestId("card-brief")).toBeNull();
    fireEvent.change(view.getByTestId("graph-search-input"), { target: { value: "Trail idea" } });
    expect(view.getByText("Trail idea")).toBeTruthy();
    fireEvent.click(view.getByTestId("card-survey"));
    fireEvent.click(view.getByTestId("close-idea-panel"));
    expect(view.getByText("Trail survey")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "graph.chain.showOnly" }));

    expect(canvas.getAttribute("data-fit-request")).toBe("1");
    expect(canvas.getAttribute("data-fit-above-bar")).toBe("true");
    expect(view.getByTestId("card-brief")).toBeTruthy();
    expect(view.queryByTestId("card-loose")).toBeNull();
    expect(view.getByText("graph.chain.showingOnly")).toBeTruthy();

    fireEvent.click(view.getByTestId("card-idea-1"));
    fireEvent.click(view.getByTestId("close-idea-panel"));
    expect(view.getByText("Trail survey")).toBeTruthy();
    expect(view.queryByText("Trail idea")).toBeNull();

    // A proposal in the chain retains its collapse control.
    fireEvent.click(view.getByTestId("expand-survey"));
    expect(view.queryByTestId("card-brief")).toBeNull();
    fireEvent.click(view.getByTestId("expand-survey"));
    expect(view.getByTestId("card-brief")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "graph.chain.showAll" }));
    expect(view.getByTestId("card-loose")).toBeTruthy();
    expect(canvas.getAttribute("data-fit-request")).toBe("2");
    expect(canvas.getAttribute("data-fit-above-bar")).toBe("false");
  });

  it("reconciles live changes and returns to the full graph when the chain target is deleted", async () => {
    const updated = {
      ...initial,
      nodes: [
        ...initial.nodes.map((node) => node.uuid === "survey" ? { ...node, title: "Revised trail survey" } : node),
        { uuid: "added", type: "task", title: "Place trail markers", proposalUuid: "survey" },
      ],
    };
    vi.stubGlobal("fetch", mockFetchSequence([
      initial,
      updated,
      { ...initial, nodes: initial.nodes.filter(({ uuid }) => uuid !== "survey") },
    ]));
    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    const canvas = await view.findByTestId("force-canvas");
    fireEvent.click(view.getByTestId("card-survey"));
    fireEvent.click(view.getByTestId("close-idea-panel"));
    fireEvent.click(view.getByRole("button", { name: "graph.chain.showOnly" }));

    await act(async () => { realtimeCallbacks.get("task")?.(); });
    expect(view.getByTestId("card-added")).toBeTruthy();
    expect(view.getByText("Revised trail survey")).toBeTruthy();
    expect(view.queryByTestId("card-loose")).toBeNull();
    expect(canvas.getAttribute("data-fit-request")).toBe("1");

    await act(async () => { realtimeCallbacks.get("proposal")?.(); });
    expect(view.getByTestId("card-loose")).toBeTruthy();
    expect(view.queryByRole("button", { name: "graph.chain.showAll" })).toBeNull();
    expect(canvas.getAttribute("data-fit-request")).toBe("2");
    expect(canvas.getAttribute("data-fit-above-bar")).toBe("false");
  });

  it("reveals outside matches under closed hubs before fitting on Show all", async () => {
    const payload = {
      ...initial,
      nodes: [
        ...initial.nodes,
        { uuid: "camp", type: "idea", title: "Campsite idea" },
        { uuid: "record", type: "task", title: "Replace lanterns", ideaUuid: "camp" },
      ],
    };
    vi.stubGlobal("fetch", mockFetchSequence([payload]));
    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    fireEvent.click(await view.findByTestId("expand-camp"));
    fireEvent.click(view.getByTestId("card-survey"));
    fireEvent.click(view.getByTestId("close-idea-panel"));
    fireEvent.click(view.getByRole("button", { name: "graph.chain.showOnly" }));
    fireEvent.change(view.getByTestId("graph-search-input"), { target: { value: "Replace lanterns" } });
    expect(view.getByTestId("graph-search-no-matches")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "graph.chain.showAll" }));
    expect(view.getByTestId("card-record")).toBeTruthy();
    const canvas = view.getByTestId("force-canvas");
    expect(canvas.getAttribute("data-current-match")).toBe("record");
    expect(canvas.getAttribute("data-fit-request")).toBe("2");
    expect(canvas.getAttribute("data-center-node")).toBe("");
  });

  it("does not move the camera when a live update changes the match in a chain", async () => {
    const second = { uuid: "map", type: "document", title: "Survey map", proposalUuid: "survey" };
    vi.stubGlobal("fetch", mockFetchSequence([
      { ...initial, nodes: [...initial.nodes, second] },
      { ...initial, nodes: [...initial.nodes.filter(({ uuid }) => uuid !== "brief"), second] },
    ]));
    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    fireEvent.click(await view.findByTestId("card-survey"));
    fireEvent.click(view.getByTestId("close-idea-panel"));
    fireEvent.click(view.getByRole("button", { name: "graph.chain.showOnly" }));
    const canvas = view.getByTestId("force-canvas");

    vi.useFakeTimers();
    try {
      fireEvent.change(view.getByTestId("graph-search-input"), { target: { value: "Survey " } });
      await act(async () => { await vi.advanceTimersByTimeAsync(250); });
      expect(canvas.getAttribute("data-center-node")).toBe("survey");

      // Step to the first document so deleting it changes the navigation cursor.
      fireEvent.keyDown(view.getByTestId("graph-search-input"), { key: "Enter" });
      expect(canvas.getAttribute("data-center-node")).toBe("brief");
      await act(async () => { realtimeCallbacks.get("document")?.(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(250); });

      expect(canvas.getAttribute("data-current-match")).toBe("map");
      expect(canvas.getAttribute("data-center-node")).toBe("");
      expect(canvas.getAttribute("data-fit-request")).toBe("1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens the next project's full graph and clears the selection on a project switch", async () => {
    const fetchMock = mockFetchSequence([initial, {
      nodes: [
        { uuid: "next-idea", type: "idea", title: "River idea" },
        { uuid: "next-brief", type: "document", title: "River notes" },
      ],
      edges: [],
    }]);
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<ResourceGraph projectUuid={PROJECT} currentUserUuid={USER} />);
    fireEvent.click(await view.findByTestId("card-idea-1"));
    fireEvent.click(view.getByTestId("close-idea-panel"));
    fireEvent.click(view.getByRole("button", { name: "graph.chain.showOnly" }));

    view.rerender(<ResourceGraph projectUuid="next" currentUserUuid={USER} />);
    expect(await view.findByTestId("card-next-brief")).toBeTruthy();
    expect(view.getByTestId("card-next-idea")).toBeTruthy();
    expect(view.getByTestId("force-canvas").getAttribute("data-selected-id")).toBe("");
    expect(view.getByTestId("force-canvas").getAttribute("data-fit-above-bar")).toBe("false");
    expect(view.queryByRole("button", { name: "graph.chain.showAll" })).toBeNull();
  });
});
