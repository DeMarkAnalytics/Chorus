// @vitest-environment jsdom
// Drag-and-drop reorder of project groups on /projects.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";

const dnd = vi.hoisted(() => ({
  onDragEnd: null as null | ((result: unknown) => void),
  droppableTypes: new Map<string, string | undefined>(),
  disabled: new Map<string, boolean>(),
  refetch: null as null | (() => void),
}));
vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ onDragEnd, children }: { onDragEnd: (r: unknown) => void; children: React.ReactNode }) => {
    dnd.onDragEnd = onDragEnd;
    return <>{children}</>;
  },
  Droppable: ({ droppableId, type, children }: { droppableId: string; type?: string; children: (p: unknown, s: unknown) => React.ReactNode }) => {
    dnd.droppableTypes.set(droppableId, type);
    return <>{children({ innerRef: () => {}, droppableProps: {}, placeholder: null }, { isDraggingOver: false })}</>;
  },
  Draggable: ({ draggableId, isDragDisabled, children }: { draggableId: string; isDragDisabled?: boolean; children: (p: unknown, s: unknown) => React.ReactNode }) => {
    dnd.disabled.set(draggableId, isDragDisabled === true);
    return <>{children(
      { innerRef: () => {}, draggableProps: {}, dragHandleProps: { tabIndex: 0, role: "button" } }, // always given, so the page itself must withhold the handle
      { isDragging: false },
    )}</>;
  },
}));
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: (_types: unknown, cb: () => void) => { dnd.refetch = cb; } }));
vi.mock("@/contexts/project-quick-access-context", () => ({
  useProjectQuickAccess: () => ({ isPinned: () => false, pin: vi.fn(), unpin: vi.fn() }),
}));
vi.mock("@/components/create-project-dialog", () => ({ CreateProjectDialog: () => null }));
vi.mock("@/components/create-project-group-dialog", () => ({ CreateProjectGroupDialog: () => null }));
vi.mock("@/components/move-project-confirm-dialog", () => ({
  MoveProjectConfirmDialog: ({ open, projectUuid, targetGroupUuid }: { open: boolean; projectUuid: string; targetGroupUuid: string | null }) =>
    open ? <div data-testid="move-dialog" data-project={projectUuid} data-target={String(targetGroupUuid)} /> : null,
}));

import ProjectsPage from "../page";

const group = (uuid: string, canManage = true) => ({
  uuid, name: `Group ${uuid}`, description: null, projectCount: 1, visibility: "public",
  canManage, canCreateProject: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
});
const project = (uuid: string, groupUuid: string | null) => ({
  uuid, name: `Project ${uuid}`, description: null, groupUuid, visibility: "public",
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  counts: { ideas: 0, documents: 0, tasks: 1, doneTasks: 0, proposals: 0 },
});

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
let positionCalls: { url: string; body: unknown }[];
type Position = (url: string, body: { afterGroupUuid: string | null }) => unknown;
function mockFetch(groups: unknown[], projects: unknown[], position: Position) {
  positionCalls = [];
  globalThis.fetch = vi.fn((async (url: string, init?: RequestInit) => {
    if (url.includes("/position")) {
      const body = JSON.parse(String(init?.body));
      positionCalls.push({ url, body });
      const out = await position(url, body);
      if (out instanceof Error) throw out;
      return { json: async () => out } as Response;
    }
    const data = url.startsWith("/api/projects") ? { data: projects }
      : url.startsWith("/api/project-groups") ? { groups: [...groups] }
      : { data: [] };
    return { json: async () => ({ success: true, data }) } as Response;
  }) as Fetch) as unknown as typeof fetch;
}

const drop = (type: string, from: number, to: number | null, draggableId = "x", fromId = "group-list", toId = "group-list") =>
  act(async () => {
    dnd.onDragEnd!({
      type, draggableId, reason: "DROP", mode: "FLUID", combine: null,
      source: { droppableId: fromId, index: from },
      destination: to === null ? null : { droppableId: toId, index: to },
    });
  });
const headings = () => screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
const ok = (groups: unknown[]) => ({ success: true, data: { groups } });

async function renderPage(groups: ReturnType<typeof group>[], projects: ReturnType<typeof project>[] = [], position: Position = () => ({ success: true, data: {} })) {
  mockFetch(groups, projects, position);
  render(<ProjectsPage />);
  await waitFor(() => expect(screen.getByText(`Group ${groups[0].uuid}`)).toBeTruthy());
}

beforeEach(() => {
  vi.clearAllMocks();
  dnd.droppableTypes.clear();
  dnd.disabled.clear();
  localStorage.setItem("chorus_projects_expanded_groups", JSON.stringify(["a", "b", "c", "__ungrouped__"]));
});

describe("ProjectsPage group reorder", () => {
  it.each([
    ["first", 2, 0, null, ["Group c", "Group a", "Group b"]],
    ["middle", 0, 1, "b", ["Group b", "Group a", "Group c"]],
    ["last", 0, 2, "c", ["Group b", "Group c", "Group a"]],
  ])("a drop to %s sends the right afterGroupUuid and shows the new order", async (_name, from, to, after, order) => {
    await renderPage([group("a"), group("b"), group("c")]);
    expect(headings()).toEqual(["Group a", "Group b", "Group c"]);
    const moved = ["a", "b", "c"][from];
    await drop("GROUP", from, to, moved);
    expect(positionCalls).toEqual([{ url: `/api/project-groups/${moved}/position`, body: { afterGroupUuid: after } }]);
    expect(headings()).toEqual(order);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("adopts the order the server returns", async () => {
    await renderPage([group("a"), group("b"), group("c")], [], () => ok([group("c"), group("b"), group("a")]));
    await drop("GROUP", 0, 1, "a");
    await waitFor(() => expect(headings()).toEqual(["Group c", "Group b", "Group a"]));
  });

  it.each([
    ["an API rejection", () => ({ success: false, error: { code: "FORBIDDEN" } })],
    ["a network error", () => new Error("offline")],
  ])("restores the previous order and toasts on %s", async (_name, position) => {
    await renderPage([group("a"), group("b"), group("c")], [], position);
    await drop("GROUP", 0, 2, "a");
    expect(positionCalls).toHaveLength(1);
    await waitFor(() => expect(headings()).toEqual(["Group a", "Group b", "Group c"]));
    expect(toast.error).toHaveBeenCalledWith("projectGroups.reorderFailed");
  });

  it("moves the group named by draggableId even when the reported source index is stale", async () => {
    await renderPage([group("a"), group("b"), group("c")]);
    await drop("GROUP", 0, 2, "b"); // index 0 is "a" in the current list; the dragged item was "b"
    expect(positionCalls).toEqual([{ url: "/api/project-groups/b/position", body: { afterGroupUuid: "c" } }]);
    expect(headings()).toEqual(["Group a", "Group c", "Group b"]);
  });

  it("clamps a destination index past the end of a list that shrank mid-drag", async () => {
    await renderPage([group("a"), group("b"), group("c")]);
    await drop("GROUP", 0, 9, "a");
    expect(positionCalls).toEqual([{ url: "/api/project-groups/a/position", body: { afterGroupUuid: "c" } }]);
    expect(headings()).toEqual(["Group b", "Group c", "Group a"]);
  });

  it("sends nothing for a draggableId that is no longer in the list", async () => {
    await renderPage([group("a"), group("b"), group("c")]);
    await drop("GROUP", 0, 2, "gone");
    expect(positionCalls).toEqual([]);
    expect(headings()).toEqual(["Group a", "Group b", "Group c"]);
  });

  it("keeps a group a refetch added while the save was in flight when it rolls back", async () => {
    const groups = [group("a"), group("b"), group("c")];
    await renderPage(groups, [], async () => {
      groups.push(group("d"));
      dnd.refetch!();
      await waitFor(() => expect(headings()).toContain("Group d")); // the refetch has landed before the save fails
      return { success: false, error: { code: "FORBIDDEN" } };
    });
    await drop("GROUP", 0, 2, "a");
    await waitFor(() => expect(headings()).toEqual(["Group a", "Group b", "Group c", "Group d"]));
    expect(toast.error).toHaveBeenCalledWith("projectGroups.reorderFailed");
  });

  it.each([
    ["dropped outside any list", null],
    ["dropped at its own index", 1],
  ])("sends nothing when a group is %s", async (_name, to) => {
    await renderPage([group("a"), group("b"), group("c")]);
    await drop("GROUP", 1, to, "b");
    expect(positionCalls).toEqual([]);
    expect(headings()).toEqual(["Group a", "Group b", "Group c"]);
  });

  it("ignores a second drop while the first save is in flight", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await renderPage([group("a"), group("b"), group("c")], [], async () => { await gate; return ok([]); });
    await drop("GROUP", 0, 2, "a");
    await drop("GROUP", 0, 1, "b");
    expect(positionCalls).toHaveLength(1);
    await act(async () => { release(); });
  });
});

describe("ProjectsPage drag handles and droppable types", () => {
  it("renders a handle only for groups the user can manage, and disables the others", async () => {
    await renderPage([group("a"), group("b", false), group("c")]);
    expect(screen.getAllByTestId("group-drag-handle")).toHaveLength(2);
    expect(dnd.disabled.get("a")).toBe(false);
    expect(dnd.disabled.get("b")).toBe(true);
    expect(dnd.disabled.get("c")).toBe(false);
  });

  it("keeps Ungrouped a project-only droppable with no group handle or group draggable", async () => {
    await renderPage([group("a")], [project("u1", null), project("p1", "a")]);
    expect(dnd.droppableTypes.get("group-list")).toBe("GROUP");
    expect(dnd.droppableTypes.get("a")).toBe("PROJECT");
    expect(dnd.droppableTypes.get("__ungrouped__")).toBe("PROJECT");
    expect(screen.getAllByTestId("group-drag-handle")).toHaveLength(1);
    expect(dnd.disabled.has("__ungrouped__")).toBe(false);
  });
});

describe("ProjectsPage project drag regression", () => {
  it("a cross-group project drop opens the existing move confirmation and never calls the position API", async () => {
    await renderPage([group("a"), group("b")], [project("p1", "a")]);
    await drop("PROJECT", 0, 0, "p1", "a", "b");
    const dialog = await screen.findByTestId("move-dialog");
    expect(dialog.getAttribute("data-project")).toBe("p1");
    expect(dialog.getAttribute("data-target")).toBe("b");
    expect(positionCalls).toEqual([]);
    expect(headings()).toEqual(["Group a", "Group b"]);
  });

  it("a project dropped in its own group does nothing", async () => {
    await renderPage([group("a"), group("b")], [project("p1", "a")]);
    await drop("PROJECT", 0, 1, "p1", "a", "a");
    expect(screen.queryByTestId("move-dialog")).toBeNull();
    expect(positionCalls).toEqual([]);
  });
});
