// @vitest-environment jsdom
// The editor skips its realtime refresh while the draft panel is open, so after a save the panel and the cards
// must take the stored drafts from the action's answer. Otherwise the next edit builds on values that are gone.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockDesktopPanelViewport } from "@/__test-utils__/resizable-panel";

type Draft = { uuid: string; title: string; description?: string; storyPoints?: number; priority?: string; dependsOnDraftUuids?: string[] };
type Doc = { uuid: string; type: string; title: string; content: string };
type Connect = (connection: { source: string; target: string }) => Promise<void>;

const server = vi.hoisted(() => ({ tasks: [] as Draft[], docs: [] as Doc[], refuse: false, readFails: false, wait: undefined as Promise<void> | undefined }));
const graph = vi.hoisted(() => ({ onConnect: undefined as Connect | undefined, onNodeClick: undefined as ((event: unknown, node: { id: string }) => void) | undefined, connectable: true }));
const refreshPage = vi.hoisted(() => vi.fn());
const realtime = vi.hoisted(() => ({ notify: undefined as ((event: { action: string }) => Promise<void>) | undefined }));
const presence = vi.hoisted(() => ({ agents: [] as { agentUuid: string; agentName: string }[], mark: vi.fn() }));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join(" ")}` : key),
}));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: refreshPage, push: vi.fn() }) }));
vi.mock("@/hooks/use-presence", () => ({ usePresence: () => ({ getPresence: () => presence.agents }), injectPresence: presence.mark }));
vi.mock("@/hooks/use-dark-class", () => ({ useDarkClass: () => false }));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityEvent: (_type: string, _uuid: string, notify: (event: { action: string }) => Promise<void>) => {
    realtime.notify = notify;
  },
}));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => true }));
vi.mock("@/components/ui/presence-indicator", () => ({ PresenceIndicator: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/components/export-dropdown", () => ({ ExportDropdown: () => null }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@xyflow/react/dist/style.css", () => ({}));
vi.mock("@xyflow/react", async () => {
  const React = await import("react");
  return {
    // As the library does, the graph hands `nodesConnectable` to each node as `isConnectable`.
    ReactFlow: (props: {
      onConnect: Connect; onNodeClick: typeof graph.onNodeClick; nodesConnectable: boolean;
      nodes: { id: string; data: unknown }[]; nodeTypes: Record<string, React.ComponentType<{ data: unknown; isConnectable: boolean }>>;
    }) => {
      Object.assign(graph, { onConnect: props.onConnect, onNodeClick: props.onNodeClick, connectable: props.nodesConnectable });
      const GraphNode = props.nodeTypes.taskDraftNode;
      return <>{props.nodes.map((node) => <GraphNode key={node.id} data={node.data} isConnectable={props.nodesConnectable} />)}</>;
    },
    Background: () => null,
    Controls: () => null,
    Handle: ({ type, isConnectable }: { type: string; isConnectable?: boolean }) => <i data-handle={type} data-takes-connection={String(isConnectable ?? true)} />,
    Position: {},
    useNodesState: (initial: unknown[]) => [...React.useState(initial), vi.fn()],
    useEdgesState: (initial: unknown[]) => [...React.useState(initial), vi.fn()],
  };
});
// A plain list: the Radix menu does not open in jsdom. The trigger is the part that takes the focus; here it hands it to the list.
vi.mock("@/components/ui/select", async () => {
  const React = await import("react");
  type Kids = { children?: React.ReactNode };
  const List = React.createContext<React.RefObject<HTMLSelectElement | null> | null>(null);
  return {
    Select: ({ value, disabled, onValueChange, children }: Kids & { value?: string; disabled?: boolean; onValueChange: (value: string) => void }) => {
      const list = React.useRef<HTMLSelectElement>(null);
      return (
        <List.Provider value={list}>
          <select ref={list} value={value ?? ""} disabled={disabled} onChange={(event) => onValueChange(event.target.value)}>
            <option value="" />
            {children}
          </select>
        </List.Provider>
      );
    },
    SelectTrigger: ({ ref }: { ref?: React.Ref<{ focus: () => void }> }) => {
      const list = React.useContext(List);
      React.useImperativeHandle(ref, () => ({ focus: () => list?.current?.focus() }));
      return null;
    },
    SelectValue: () => null,
    SelectContent: ({ children }: Kids) => <>{children}</>,
    SelectItem: ({ value }: { value: string }) => <option value={value}>{value}</option>,
  };
});
// Stands in for the server: a value of undefined does not arrive, and null leaves the draft without the field.
vi.mock("../actions", () => {
  const arrived = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  const withoutNulls = <T extends object>(draft: T) => Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== null)) as T;
  const answer = async () => {
    await server.wait;
    return server.refuse ? { success: false, error: "refused by the server" } : { success: true, proposal: arrived({ taskDrafts: server.tasks, documentDrafts: server.docs }) };
  };
  return {
    // A read that fails answers empty lists, as the real action does.
    getProposalDraftsAction: vi.fn(async () =>
      server.readFails ? { status: null, documentDrafts: [], taskDrafts: [] } : { status: "draft", ...arrived({ taskDrafts: server.tasks, documentDrafts: server.docs }) }),
    addTaskDraftAction: vi.fn(async (_proposal: string, draft: Omit<Draft, "uuid">) => {
      if (!server.refuse) server.tasks = [...server.tasks, { ...arrived(draft), uuid: `new-${server.tasks.length}` }];
      return answer();
    }),
    updateTaskDraftAction: vi.fn(async (_proposal: string, uuid: string, updates: Partial<Draft>) => {
      if (!server.refuse) server.tasks = server.tasks.map((draft) => (draft.uuid === uuid ? withoutNulls({ ...draft, ...arrived(updates) }) : draft));
      return answer();
    }),
    removeTaskDraftAction: vi.fn(async (_proposal: string, uuid: string) => {
      if (!server.refuse) server.tasks = server.tasks.filter((draft) => draft.uuid !== uuid);
      return answer();
    }),
    addDocumentDraftAction: vi.fn(async (_proposal: string, doc: Omit<Doc, "uuid">) => {
      if (!server.refuse) server.docs = [...server.docs, { ...arrived(doc), uuid: `new-${server.docs.length}` }];
      return answer();
    }),
    updateDocumentDraftAction: vi.fn(async (_proposal: string, uuid: string, updates: Partial<Doc>) => {
      if (!server.refuse) server.docs = server.docs.map((doc) => (doc.uuid === uuid ? { ...doc, ...arrived(updates) } : doc));
      return answer();
    }),
    removeDocumentDraftAction: vi.fn(async (_proposal: string, uuid: string) => {
      if (!server.refuse) server.docs = server.docs.filter((doc) => doc.uuid !== uuid);
      return answer();
    }),
  };
});

import { ProposalEditor } from "../proposal-editor";

const first: Draft = { uuid: "a", title: "First", description: "old text", storyPoints: 5, priority: "medium" };
const second: Draft = { uuid: "b", title: "Second" };
const third: Draft = { uuid: "c", title: "Third" };
const doc: Doc = { uuid: "d", type: "prd", title: "Old document", content: "Body" };

let restore: () => void;
let user: ReturnType<typeof userEvent.setup>;
beforeEach(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  restore = mockDesktopPanelViewport(640);
  server.tasks = [first, second, third];
  server.docs = [doc];
  server.refuse = false;
  server.readFails = false;
  server.wait = undefined;
  presence.agents = [];
  vi.clearAllMocks();
  user = userEvent.setup();
});
afterEach(() => {
  cleanup();
  restore();
  vi.restoreAllMocks();
});

const open = () => render(<ProposalEditor proposalUuid="p1" projectUuid="pr1" status="draft" documentDrafts={server.docs} taskDrafts={server.tasks} />);
const stored = (uuid: string) => server.tasks.find((draft) => draft.uuid === uuid);
// The cards come first in the page; the open panel follows them.
const card = (title: string) => screen.getAllByText(title)[0].closest(".cursor-pointer") as HTMLElement;
const panel = () => document.querySelector(".fixed.right-0") as HTMLElement;
const openPanel = (title: string) => user.click(card(title));
const edit = () => user.click(within(panel()).getAllByRole("button", { name: /common\.edit/ })[0]);
const save = async () => {
  await user.click(within(panel()).getByRole("button", { name: /common\.save/ }));
  await waitFor(() => expect(within(panel()).queryByRole("button", { name: /common\.save/ })).toBeNull());
};
const description = () => within(panel()).getByLabelText("proposals.taskDescription");
const storyPoints = () => within(panel()).getByLabelText("proposals.taskStoryPoints");
const list = (value: string) => within(panel()).getByRole("option", { name: value }).closest("select")!;
// The list is off while a save is on its way.
const choose = async (value: string) => {
  await waitFor(() => expect(list(value)).toHaveProperty("disabled", false));
  await user.selectOptions(list(value), value);
};
// The fade-out of a draft that is gone takes 500 ms. This holds each until the test lets it end, the oldest first.
const holdFades = () => {
  const fades: (() => void)[] = [];
  const schedule = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== 500) return schedule(run, ms, ...rest);
    fades.push(run);
    return 0;
  }) as typeof setTimeout);
  return (count = fades.length) => act(() => fades.splice(0, count).forEach((run) => run()));
};

describe("after a save in the draft panel", () => {
  it("shows the stored values in the panel and on the card", async () => {
    open();
    await openPanel("First");
    await edit();
    await user.clear(description());
    await user.type(description(), "new text");
    await user.clear(storyPoints());
    await user.type(storyPoints(), "8");
    await save();

    expect(within(card("First")).getByText("new text")).toBeTruthy();
    expect(within(card("First")).getByText("8 SP")).toBeTruthy();
    expect(within(panel()).getByText("new text")).toBeTruthy();
    expect(within(panel()).getByText("8 SP")).toBeTruthy();
    expect(screen.queryByText("old text")).toBeNull();
  });

  it("keeps a new description when the next edit changes only the priority", async () => {
    open();
    await openPanel("First");
    await edit();
    await user.clear(description());
    await user.type(description(), "new text");
    await save();

    await edit();
    expect(description()).toHaveProperty("value", "new text");
    await choose("high");
    await save();

    expect(stored("a")).toEqual({ ...first, description: "new text", priority: "high" });
  });

  it("stores no description and no story points after both were cleared", async () => {
    open();
    await openPanel("First");
    await edit();
    await user.clear(description());
    await user.clear(storyPoints());
    await save();

    expect(stored("a")).toEqual({ uuid: "a", title: "First", priority: "medium" });
    expect(screen.queryByText("old text")).toBeNull();
    expect(screen.queryByText("5 SP")).toBeNull();
  });

  it("sends story points that are typed again after they were cleared", async () => {
    open();
    await openPanel("First");
    await edit();
    await user.clear(storyPoints());
    await save();
    expect(stored("a")).not.toHaveProperty("storyPoints");

    await edit();
    expect(storyPoints()).toHaveProperty("value", "");
    await user.type(storyPoints(), "5");
    await save();

    expect(stored("a")?.storyPoints).toBe(5);
    expect(within(card("First")).getByText("5 SP")).toBeTruthy();
  });

  it("shows them at once when the answer also shows another draft gone", async () => {
    const endFades = holdFades();
    open();
    await openPanel("First");
    await edit();
    await user.clear(description());
    await user.type(description(), "new text");
    server.tasks = [first, third]; // someone else deleted a draft; the open panel kept the realtime refresh away
    await save();

    expect(card("Second").className).toContain("opacity-0");
    expect(within(panel()).getByText("new text")).toBeTruthy();
    await edit();
    expect(description()).toHaveProperty("value", "new text");
    endFades();
    expect(screen.queryByText("Second")).toBeNull();
    expect(description()).toHaveProperty("value", "new text");
  });

  it("keeps the cards and the open form when the save is refused", async () => {
    open();
    await openPanel("First");
    await edit();
    await user.clear(description());
    await user.type(description(), "new text");
    server.refuse = true;
    await user.click(within(panel()).getByRole("button", { name: /common\.save/ }));

    expect(await within(panel()).findByText("refused by the server")).toBeTruthy();
    expect(description()).toHaveProperty("value", "new text");
    expect(within(card("First")).getByText("old text")).toBeTruthy();
    expect(card("Second")).toBeTruthy();
    expect(card("Third")).toBeTruthy();
  });
});

describe("a dependency change", () => {
  const dependencyRow = (title: string) => within(panel()).getByText(title).closest(".group") as HTMLElement;

  it("keeps both dependencies that are added one after the other in the panel", async () => {
    open();
    await openPanel("Third");
    await choose("a");
    await waitFor(() => expect(dependencyRow("First")).toBeTruthy());
    await choose("b");
    await waitFor(() => expect(dependencyRow("Second")).toBeTruthy());

    expect(stored("c")?.dependsOnDraftUuids).toEqual(["a", "b"]);
    expect(dependencyRow("First")).toBeTruthy();
    expect(within(card("Third")).getByText("proposals.depCount 2")).toBeTruthy();
  });

  it("gives the focus back to the picker after a dependency was added", async () => {
    open();
    await openPanel("First");
    await choose("b");
    await waitFor(() => expect(stored("a")?.dependsOnDraftUuids).toEqual(["b"]));

    await waitFor(() => expect(document.activeElement).toBe(list("c")));
  });

  it("leaves the focus alone after a dependency was removed", async () => {
    server.tasks = [first, second, { ...third, dependsOnDraftUuids: ["a"] }];
    open();
    await openPanel("Third");
    await user.click(within(dependencyRow("First")).getByRole("button"));
    await waitFor(() => expect(within(panel()).queryByText("First")).toBeNull());
    await waitFor(() => expect(list("a")).toHaveProperty("disabled", false));

    expect(document.activeElement).toBe(document.body);
  });

  it("keeps the other dependency when one is removed in the panel", async () => {
    server.tasks = [first, second, { ...third, dependsOnDraftUuids: ["a"] }];
    open();
    await openPanel("Third");
    await choose("b");
    await waitFor(() => expect(dependencyRow("Second")).toBeTruthy());
    await user.click(within(dependencyRow("First")).getByRole("button"));
    await waitFor(() => expect(within(panel()).queryByText("First")).toBeNull());

    expect(stored("c")?.dependsOnDraftUuids).toEqual(["b"]);
    expect(dependencyRow("Second")).toBeTruthy();
    expect(within(card("Third")).getByText("proposals.depCount 1")).toBeTruthy();
  });

  it("keeps both dependencies that are connected one after the other in the graph", async () => {
    open();
    await user.click(screen.getByRole("button", { name: "DAG" }));
    await act(() => graph.onConnect!({ source: "a", target: "c" }));
    // The graph takes no connection until the first answer is on the page.
    await waitFor(() => expect(graph.connectable).toBe(true));
    await act(() => graph.onConnect!({ source: "b", target: "c" }));

    await waitFor(() => expect(stored("c")?.dependsOnDraftUuids).toEqual(["a", "b"]));
  });

  describe("while the change before it is being saved", () => {
    let answer: () => void;
    beforeEach(() => {
      server.wait = new Promise((resolve) => { answer = resolve; });
    });
    const sent = async () => vi.mocked((await import("../actions")).updateTaskDraftAction).mock.calls.map(([, uuid, updates]) => [uuid, updates.dependsOnDraftUuids]);

    it("keeps the list in the panel off", async () => {
      open();
      await openPanel("Third");
      await choose("a");

      expect(list("b")).toHaveProperty("disabled", true);
      answer();
      await waitFor(() => expect(dependencyRow("First")).toBeTruthy());
      await waitFor(() => expect(list("b")).toHaveProperty("disabled", false));
    });

    it("leaves the focus where the user put it in that time", async () => {
      open();
      await openPanel("Third");
      await choose("a");
      const editButton = within(panel()).getAllByRole("button", { name: /common\.edit/ })[0];
      editButton.focus();
      answer();
      await waitFor(() => expect(dependencyRow("First")).toBeTruthy());
      await waitFor(() => expect(list("b")).toHaveProperty("disabled", false));

      expect(document.activeElement).toBe(editButton);
    });

    it("takes no connection in the graph", async () => {
      open();
      await user.click(screen.getByRole("button", { name: "DAG" }));
      const handles = () => [...document.querySelectorAll("[data-handle]")].map((handle) => handle.getAttribute("data-takes-connection"));
      expect(handles()).toEqual(Array(6).fill("true"));
      await act(() => graph.onConnect!({ source: "a", target: "c" }));
      expect(graph.connectable).toBe(false);
      expect(handles()).toEqual(Array(6).fill("false"));
      await act(() => graph.onConnect!({ source: "b", target: "c" }));
      await act(async () => answer());

      await waitFor(() => expect(graph.connectable).toBe(true));
      expect(handles()).toEqual(Array(6).fill("true"));
      expect(await sent()).toEqual([["c", ["a"]]]);
      expect(stored("c")?.dependsOnDraftUuids).toEqual(["a"]);
    });

    it("keeps the list in the panel off after a connection in the graph", async () => {
      open();
      await user.click(screen.getByRole("button", { name: "DAG" }));
      await act(() => graph.onConnect!({ source: "a", target: "c" }));
      await act(async () => graph.onNodeClick!({}, { id: "c" }));

      expect(list("b")).toHaveProperty("disabled", true);
      await act(async () => answer());
      await waitFor(() => expect(dependencyRow("First")).toBeTruthy());
      await choose("b");
      await waitFor(() => expect(stored("c")?.dependsOnDraftUuids).toEqual(["a", "b"]));
    });

    it("takes no connection in the graph after a choice in the panel", async () => {
      open();
      await user.click(screen.getByRole("button", { name: "DAG" }));
      await act(async () => graph.onNodeClick!({}, { id: "c" }));
      await choose("a");
      await user.click(document.querySelector(".fixed.inset-0")!); // closes the panel
      expect(panel()).toBeNull();
      expect(graph.connectable).toBe(false);
      await act(() => graph.onConnect!({ source: "b", target: "c" }));
      await act(async () => answer());

      await waitFor(() => expect(graph.connectable).toBe(true));
      expect(await sent()).toEqual([["c", ["a"]]]);
    });
  });
});

describe("a draft that is created or deleted", () => {
  it("shows the new draft on a card and closes the panel", async () => {
    open();
    await user.click(screen.getByRole("button", { name: /proposals\.addTaskDraft/ }));
    await user.type(within(panel()).getByLabelText(/proposals\.taskTitle/), "Fourth");
    await user.click(within(panel()).getByRole("button", { name: /common\.create/ }));

    await waitFor(() => expect(panel()).toBeNull());
    expect(card("Fourth")).toBeTruthy();
    expect(card("First")).toBeTruthy();
  });

  it("takes the card of a deleted draft away and closes the panel", async () => {
    open();
    await openPanel("Second");
    await user.click(panel().querySelector('[aria-haspopup="dialog"]')!);
    await user.click(await screen.findByRole("button", { name: "common.delete" }));

    // The card fades out first, as it does when the realtime refresh finds a draft gone.
    await waitFor(() => expect(panel()).toBeNull());
    expect(card("Second").className).toContain("opacity-0");
    await waitFor(() => expect(screen.queryByText("Second")).toBeNull());
    expect(card("First")).toBeTruthy();
    expect(card("Third")).toBeTruthy();
  });
});

describe("the realtime refresh", () => {
  it("shows a draft that someone else changed", async () => {
    open();
    server.tasks = [{ ...first, description: "changed elsewhere" }, second, third];
    await act(() => realtime.notify!({ action: "updated" }));

    expect(within(card("First")).getByText("changed elsewhere")).toBeTruthy();
  });

  it("gives each draft its full fade-out when a second one goes while the first is fading", async () => {
    const endFades = holdFades();
    open();
    server.tasks = [first, third];
    await act(() => realtime.notify!({ action: "updated" }));
    server.tasks = [first];
    await act(() => realtime.notify!({ action: "updated" }));
    expect(card("Second").className).toContain("opacity-0");
    expect(card("Third").className).toContain("opacity-0");

    endFades(1);
    expect(screen.queryByText("Second")).toBeNull();
    expect(card("Third").className).toContain("opacity-0");
    endFades(1);
    expect(screen.queryByText("Third")).toBeNull();
    expect(card("First").className).not.toContain("opacity-0");
  });

  it("does the same for document drafts", async () => {
    server.docs = [doc, { ...doc, uuid: "e", title: "Second document" }, { ...doc, uuid: "f", title: "Third document" }];
    const endFades = holdFades();
    open();
    for (const left of [["d", "f"], ["d"]]) {
      server.docs = server.docs.filter(({ uuid }) => left.includes(uuid));
      await act(() => realtime.notify!({ action: "updated" }));
    }
    endFades(1);
    expect(screen.queryByText("Second document")).toBeNull();
    expect(screen.queryByText("Third document")).not.toBeNull();
    endFades(1);
    expect(screen.queryByText("Third document")).toBeNull();
    expect(screen.queryByText("Old document")).not.toBeNull();
  });

  it("fades a draft out again when it comes back and goes once more", async () => {
    const endFades = holdFades();
    open();
    const show = async (...drafts: Draft[]) => {
      server.tasks = drafts;
      await act(() => realtime.notify!({ action: "updated" }));
    };
    await show(first, third);
    await show(first, second, third);
    expect(card("Second").className).not.toContain("opacity-0");
    // Back and gone while its first fade-out runs, and with another draft fading.
    await show(first, second);
    await show(first);
    expect(card("Second").className).toContain("opacity-0");
    endFades();
    expect(screen.queryByText("Second")).toBeNull();
    // Back and gone after that fade-out has ended.
    await show(first, second);
    await show(first);
    expect(card("Second").className).toContain("opacity-0");
    endFades();
    expect(screen.queryByText("Second")).toBeNull();
  });

  it("shows the newest drafts when a fade-out that began before them ends", async () => {
    const endFades = holdFades();
    open();
    server.tasks = [first, third];
    await act(() => realtime.notify!({ action: "updated" }));
    expect(card("Second").className).toContain("opacity-0");
    // Neither refresh during the fade begins another one for the same draft.
    for (const text of ["changed once", "changed twice"]) {
      server.tasks = [{ ...first, description: text }, third];
      await act(() => realtime.notify!({ action: "updated" }));
    }

    endFades();
    expect(screen.queryByText("Second")).toBeNull();
    expect(within(card("First")).queryByText("changed twice")).not.toBeNull();
  });

  it("gives the agent's mark to each draft that came onto the page with a save's answer", async () => {
    presence.agents = [{ agentUuid: "agent-1", agentName: "Agent" }];
    open();
    await openPanel("First");
    await edit();
    // An agent added two drafts; the open panel kept the realtime refresh away.
    server.tasks = [...server.tasks, { uuid: "e", title: "Fifth" }];
    server.docs = [...server.docs, { uuid: "f", type: "prd", title: "Agent document", content: "Body" }];
    await save();
    expect(card("Fifth")).toBeTruthy();
    expect(screen.getByText("Agent document")).toBeTruthy();
    expect(presence.mark).not.toHaveBeenCalled();
    await user.click(document.querySelector(".fixed.inset-0")!);
    await act(() => realtime.notify!({ action: "updated" }));

    expect(presence.mark.mock.calls.map(([mark]) => [mark.subEntityUuid, mark.agentUuid])).toEqual([["f", "agent-1"], ["e", "agent-1"]]);
    await act(() => realtime.notify!({ action: "updated" }));
    expect(presence.mark).toHaveBeenCalledTimes(2);
  });

  it("keeps the page when its read fails", async () => {
    open();
    server.readFails = true;
    await act(() => realtime.notify!({ action: "updated" }));

    for (const title of ["First", "Second", "Third"]) expect(card(title).className).not.toContain("opacity-0");
    expect(screen.getByText("Old document")).toBeTruthy();
    // The proposal may be gone or closed to this user: the server decides what the page shows.
    expect(refreshPage).toHaveBeenCalled();
  });
});

describe("a document draft", () => {
  it("shows the stored title after a save", async () => {
    open();
    await user.click(screen.getByRole("button", { name: "proposals.editDraft" }));
    const dialog = await screen.findByRole("dialog");
    const title = within(dialog).getByPlaceholderText("proposals.titlePlaceholder");
    await user.clear(title);
    await user.type(title, "New document");
    await user.click(within(dialog).getByRole("button", { name: "common.save" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("New document")).toBeTruthy();
    expect(screen.queryByText("Old document")).toBeNull();
  });

  it("takes a deleted document away", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    open();
    await user.click(screen.getByRole("button", { name: "proposals.deleteDraft" }));

    await waitFor(() => expect(screen.queryByText("Old document")).toBeNull());
  });

  it.each([
    ["prd", "lucide-clipboard-list", "proposals.docSubtitlePrd"],
    ["guide", "lucide-book-marked", "proposals.docSubtitleGuide"],
    // A type without a long name shows the name of its type.
    ["design", "lucide-palette", "documents.typeDesign"],
    // A type that the list does not know is "Other" with the plain file icon, not a guide.
    ["memo", "lucide-file", "documents.typeOther"],
    ["constructor", "lucide-file", "documents.typeOther"],
  ])("shows a document of the type %s with the icon %s on a gray tile", (type, icon, words) => {
    server.docs = [{ ...doc, type }];
    open();

    const row = screen.getByText("Old document").closest("button")!;
    const icons = [...row.querySelectorAll("svg")].filter((svg) => svg.parentElement!.classList.contains("bg-secondary"));
    expect(icons).toHaveLength(1);
    expect(icons[0].classList.contains(icon)).toBe(true);
    // A type has no color of its own.
    expect(icons[0].classList.contains("text-muted-foreground")).toBe(true);
    expect(within(row).getByText(words)).toBeDefined();
  });
});
