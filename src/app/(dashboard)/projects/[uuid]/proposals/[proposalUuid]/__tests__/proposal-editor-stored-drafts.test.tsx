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

const server = vi.hoisted(() => ({ tasks: [] as Draft[], docs: [] as Doc[], refuse: false }));
const graph = vi.hoisted(() => ({ onConnect: undefined as Connect | undefined }));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join(" ")}` : key),
}));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/hooks/use-presence", () => ({ usePresence: () => ({ getPresence: () => [] }), injectPresence: vi.fn() }));
vi.mock("@/hooks/use-dark-class", () => ({ useDarkClass: () => false }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: vi.fn() }));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => true }));
vi.mock("@/components/ui/presence-indicator", () => ({ PresenceIndicator: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/components/export-dropdown", () => ({ ExportDropdown: () => null }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@xyflow/react/dist/style.css", () => ({}));
vi.mock("@xyflow/react", async () => {
  const React = await import("react");
  return {
    ReactFlow: ({ onConnect }: { onConnect: Connect }) => {
      graph.onConnect = onConnect;
      return null;
    },
    Background: () => null,
    Controls: () => null,
    Handle: () => null,
    Position: {},
    useNodesState: (initial: unknown[]) => [...React.useState(initial), vi.fn()],
    useEdgesState: (initial: unknown[]) => [...React.useState(initial), vi.fn()],
  };
});
// A plain list: the Radix menu does not open in jsdom.
vi.mock("@/components/ui/select", () => {
  type Kids = { children?: React.ReactNode };
  return {
    Select: ({ value, onValueChange, children }: Kids & { value?: string; onValueChange: (value: string) => void }) => (
      <select value={value ?? ""} onChange={(event) => onValueChange(event.target.value)}>
        <option value="" />
        {children}
      </select>
    ),
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: ({ children }: Kids) => <>{children}</>,
    SelectItem: ({ value }: { value: string }) => <option value={value}>{value}</option>,
  };
});
// Stands in for the server: a value of undefined does not arrive, and null leaves the draft without the field.
vi.mock("../actions", () => {
  const arrived = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  const withoutNulls = <T extends object>(draft: T) => Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== null)) as T;
  const answer = () => (server.refuse ? { success: false, error: "refused by the server" } : { success: true, proposal: arrived({ taskDrafts: server.tasks, documentDrafts: server.docs }) });
  return {
    getProposalDraftsAction: vi.fn(),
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
const choose = (value: string) => user.selectOptions(within(panel()).getByRole("option", { name: value }).closest("select")!, value);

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
    await waitFor(() => expect(stored("c")?.dependsOnDraftUuids).toEqual(["a"]));
    await act(async () => {});
    await act(() => graph.onConnect!({ source: "b", target: "c" }));

    await waitFor(() => expect(stored("c")?.dependsOnDraftUuids).toEqual(["a", "b"]));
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
});
