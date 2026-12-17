// @vitest-environment jsdom
// Drag-and-drop reorder of projects inside a group on /projects.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";

const dnd = vi.hoisted(() => ({
  onDragEnd: null as null | ((result: unknown) => void),
  disabled: new Map<string, boolean>(),
  refetch: null as null | (() => void),
}));
vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ onDragEnd, children }: { onDragEnd: (r: unknown) => void; children: React.ReactNode }) => {
    dnd.onDragEnd = onDragEnd;
    return <>{children}</>;
  },
  Droppable: ({ children }: { children: (p: unknown, s: unknown) => React.ReactNode }) =>
    <>{children({ innerRef: () => {}, droppableProps: {}, placeholder: null }, { isDraggingOver: false })}</>,
  Draggable: ({ draggableId, isDragDisabled, children }: { draggableId: string; isDragDisabled?: boolean; children: (p: unknown, s: unknown) => React.ReactNode }) => {
    dnd.disabled.set(draggableId, isDragDisabled === true);
    return <>{children({ innerRef: () => {}, draggableProps: {}, dragHandleProps: {} }, { isDragging: false })}</>;
  },
}));
const toast = vi.hoisted(() => ({ error: vi.fn() }));
const viewport = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => viewport.mobile }));
vi.mock("sonner", () => ({ toast }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: (_types: unknown, cb: () => void) => { dnd.refetch = cb; } }));
vi.mock("@/contexts/project-quick-access-context", () => ({
  useProjectQuickAccess: () => ({ isPinned: () => false, pin: vi.fn(), unpin: vi.fn() }),
}));
vi.mock("@/components/create-project-dialog", () => ({ CreateProjectDialog: () => null }));
vi.mock("@/components/create-project-group-dialog", () => ({ CreateProjectGroupDialog: () => null }));
// The real dialog needs a preview endpoint; this one confirms straight away.
vi.mock("@/components/move-project-confirm-dialog", () => ({
  MoveProjectConfirmDialog: ({ open, projectUuid, targetGroupUuid, onConfirm }: { open: boolean; projectUuid: string; targetGroupUuid: string | null; onConfirm: (token: string) => Promise<void> }) =>
    open ? (
      <div data-testid="move-dialog" data-project={projectUuid} data-target={String(targetGroupUuid)}>
        <button onClick={() => void onConfirm("tok")}>confirm</button>
      </div>
    ) : null,
}));

import ProjectsPage from "../page";

const group = (uuid: string) => ({
  uuid, name: `Group ${uuid}`, description: null, projectCount: 1, visibility: "public",
  canManage: true, canCreateProject: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
});
// `age` days old: a bigger number is older, so API order is the lowest first.
const project = (uuid: string, groupUuid: string | null, sortOrder: number | null = null, canManage = true, age = 1) => ({
  uuid, name: `Project ${uuid}`, description: null, groupUuid, visibility: "public", sortOrder, canManage,
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: new Date(Date.UTC(2026, 5, 30 - age)).toISOString(),
  counts: { ideas: 0, documents: 0, tasks: 1, doneTasks: 0, proposals: 0 },
});

type Call = { url: string; method: string; body: Record<string, unknown> };
let calls: Call[];
const failGets = { on: false };
type Respond = (call: Call) => unknown;
const okPosition = () => ({ success: true, data: {} });

function mockFetch(groups: unknown[], projects: unknown[], respond: Respond) {
  calls = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      const call = { url, method: "PATCH", body: JSON.parse(String(init.body)) };
      calls.push(call);
      const out = await respond(call);
      if (out instanceof Error) throw out;
      return { json: async () => out } as Response;
    }
    if (failGets.on && !init?.method) throw new Error("offline");
    const data = url.startsWith("/api/projects") ? { data: projects }
      : url.startsWith("/api/project-groups") ? { groups }
      : { data: [] };
    return { json: async () => ({ success: true, data }) } as Response;
  }) as unknown as typeof fetch;
}

const drop = (draggableId: string, fromId: string, from: number, toId: string, to: number | null) =>
  act(async () => {
    dnd.onDragEnd!({
      type: "PROJECT", draggableId, reason: "DROP", mode: "FLUID", combine: null,
      source: { droppableId: fromId, index: from },
      destination: to === null ? null : { droppableId: toId, index: to },
    });
  });
const names = () => screen.queryAllByText(/^Project /).map((n) => n.textContent);

async function renderPage(groups: ReturnType<typeof group>[], projects: ReturnType<typeof project>[], respond: Respond = okPosition) {
  mockFetch(groups, projects, respond);
  render(<ProjectsPage />);
  await waitFor(() => expect(screen.getByText(`Group ${groups[0].uuid}`)).toBeTruthy());
}
// Three positioned projects in group "a", then the shown order is p1, p2, p3.
const three = () => [project("p1", "a", 0), project("p2", "a", 1), project("p3", "a", 2)];

beforeEach(() => {
  vi.clearAllMocks();
  dnd.disabled.clear();
  viewport.mobile = false;
  failGets.on = false;
  localStorage.clear();
  localStorage.setItem("chorus_projects_expanded_groups", JSON.stringify(["a", "b", "__ungrouped__"]));
});

describe("ProjectsPage same-group project reorder (list view)", () => {
  it("sorts a group with the shared comparator: unpositioned first, newest first, then by position", async () => {
    await renderPage([group("a")], [
      project("old", "a", null, true, 5), project("new", "a", null, true, 1), project("pos1", "a", 1), project("pos0", "a", 0),
    ]);
    expect(names()).toEqual(["Project new", "Project old", "Project pos0", "Project pos1"]);
  });

  it.each([
    ["first", "p3", 2, 0, null, ["p3", "p1", "p2"]],
    ["middle", "p1", 0, 1, "p2", ["p2", "p1", "p3"]],
    ["last", "p1", 0, 2, "p3", ["p2", "p3", "p1"]],
  ])("a drop to %s sends the right afterProjectUuid and shows the new order", async (_n, moved, from, to, after, order) => {
    await renderPage([group("a")], three());
    await drop(moved, "a", from, "a", to);
    expect(calls).toEqual([{ url: `/api/projects/${moved}/position`, method: "PATCH", body: { afterProjectUuid: after } }]);
    expect(names()).toEqual(order.map((u) => `Project ${u}`));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("reorders within Ungrouped", async () => {
    await renderPage([group("a")], [project("u1", null, 0), project("u2", null, 1), project("u3", null, 2)]);
    await drop("u3", "__ungrouped__", 2, "__ungrouped__", 0);
    expect(calls).toEqual([{ url: "/api/projects/u3/position", method: "PATCH", body: { afterProjectUuid: null } }]);
    expect(names()).toEqual(["Project u3", "Project u1", "Project u2"]);
  });

  it("orders from the visible list, so unpositioned projects get a slot too", async () => {
    // API order is updatedAt desc; both are unpositioned, so p2 (newer) shows first.
    await renderPage([group("a")], [project("p2", "a", null, true, 1), project("p1", "a", null, true, 3)]);
    expect(names()).toEqual(["Project p2", "Project p1"]);
    await drop("p2", "a", 0, "a", 1);
    expect(calls[0].body).toEqual({ afterProjectUuid: "p1" });
    expect(names()).toEqual(["Project p1", "Project p2"]);
  });

  it("adopts the positions the server returns", async () => {
    await renderPage([group("a")], three(), () => ({ success: true, data: { projects: [
      { uuid: "p3", sortOrder: 0 }, { uuid: "p1", sortOrder: 1 }, { uuid: "p2", sortOrder: 2 },
    ] } }));
    await drop("p1", "a", 0, "a", 1);
    await waitFor(() => expect(names()).toEqual(["Project p3", "Project p1", "Project p2"]));
  });

  it.each([
    ["an API rejection", () => ({ success: false, error: { code: "FORBIDDEN" } })],
    ["a network error", () => new Error("offline")],
  ])("restores the previous order and toasts on %s", async (_n, respond) => {
    await renderPage([group("a")], three(), respond);
    await drop("p1", "a", 0, "a", 2);
    expect(calls).toHaveLength(1);
    await waitFor(() => expect(names()).toEqual(["Project p1", "Project p2", "Project p3"]));
    expect(toast.error).toHaveBeenCalledWith("projectGroups.projectReorderFailed");
  });

  it("restores a failed save on Ungrouped too", async () => {
    await renderPage([group("a")], [project("u1", null, 0), project("u2", null, 1), project("u3", null, 2)], () => new Error("offline"));
    await drop("u3", "__ungrouped__", 2, "__ungrouped__", 0);
    await waitFor(() => expect(names()).toEqual(["Project u1", "Project u2", "Project u3"]));
    expect(toast.error).toHaveBeenCalledWith("projectGroups.projectReorderFailed");
  });

  it("refetches after a rejected save and keeps positions the refetch already refreshed", async () => {
    const rows = three();
    await renderPage([group("a")], rows, async () => {
      // someone else reordered the group while the save was in flight
      rows.splice(0, rows.length, project("p3", "a", 0), project("p1", "a", 1), project("p2", "a", 2));
      dnd.refetch!();
      await waitFor(() => expect(names()).toEqual(["Project p3", "Project p1", "Project p2"]));
      return { success: false, error: { code: "CONFLICT" } };
    });
    await drop("p1", "a", 0, "a", 2);
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(names()).toEqual(["Project p3", "Project p1", "Project p2"]);
  });

  it("keeps refreshed positions when the follow-up refetch fails too", async () => {
    const rows = three();
    await renderPage([group("a")], rows, async () => {
      rows.splice(0, rows.length, project("p1", "a", 2), project("p2", "a", 0), project("p3", "a", 1));
      dnd.refetch!();
      await waitFor(() => expect(names()).toEqual(["Project p2", "Project p3", "Project p1"]));
      failGets.on = true; // the reconciliation read after the rejection fails; the refreshed ranks equal the optimistic ones
      return { success: false, error: { code: "CONFLICT" } };
    });
    await drop("p1", "a", 0, "a", 2);
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(names()).toEqual(["Project p2", "Project p3", "Project p1"]);
  });

  it("does not let a delayed save response overwrite a newer order a refetch loaded", async () => {
    const rows = three();
    await renderPage([group("a")], rows, async () => {
      rows.splice(0, rows.length, project("p3", "a", 0), project("p1", "a", 1), project("p2", "a", 2)); // another user's order
      dnd.refetch!();
      await waitFor(() => expect(names()).toEqual(["Project p3", "Project p1", "Project p2"]));
      return { success: true, data: { projects: [{ uuid: "p2", sortOrder: 0 }, { uuid: "p1", sortOrder: 1 }, { uuid: "p3", sortOrder: 2 }] } };
    });
    await drop("p1", "a", 0, "a", 2);
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => {});
    expect(names()).toEqual(["Project p3", "Project p1", "Project p2"]);
  });

  it("holds the in-flight guard until the reconciliation refetch lands", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await renderPage([group("a")], three(), () => ({ success: false, error: { code: "CONFLICT" } }));
    const get = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (!init?.method && String(url).startsWith("/api/projects?")) await gate;
      return get(url, init);
    }) as unknown as typeof fetch;
    await drop("p1", "a", 0, "a", 2);
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await drop("p2", "a", 1, "a", 0); // the refetch is still pending
    expect(calls).toHaveLength(1);
    await act(async () => { release(); });
  });

  it("refetches the list when the save is rejected", async () => {
    await renderPage([group("a")], three(), () => ({ success: false, error: { code: "CONFLICT" } }));
    const before = vi.mocked(globalThis.fetch).mock.calls.filter(([u]) => String(u).startsWith("/api/projects?")).length;
    await drop("p1", "a", 0, "a", 2);
    await waitFor(() => expect(vi.mocked(globalThis.fetch).mock.calls.filter(([u]) => String(u).startsWith("/api/projects?")).length).toBe(before + 1));
  });

  it("keeps a project a refetch added while the save was in flight when it rolls back", async () => {
    const rows = three();
    await renderPage([group("a")], rows, async () => {
      rows.push(project("p4", "a", 3));
      dnd.refetch!();
      await waitFor(() => expect(names()).toContain("Project p4"));
      return { success: false, error: { code: "FORBIDDEN" } };
    });
    await drop("p1", "a", 0, "a", 2);
    await waitFor(() => expect(names()).toEqual(["Project p1", "Project p2", "Project p3", "Project p4"]));
    expect(toast.error).toHaveBeenCalled();
  });

  it("moves the project named by draggableId and clamps an index past the end", async () => {
    await renderPage([group("a")], three());
    await drop("p2", "a", 0, "a", 9); // index 0 is p1 in the current list; the dragged item was p2
    expect(calls).toEqual([{ url: "/api/projects/p2/position", method: "PATCH", body: { afterProjectUuid: "p3" } }]);
    expect(names()).toEqual(["Project p1", "Project p3", "Project p2"]);
  });

  it.each([
    ["dropped outside any list", null],
    ["dropped at its own index", 1],
  ])("sends nothing when a project is %s", async (_n, to) => {
    await renderPage([group("a")], three());
    await drop("p2", "a", 1, "a", to);
    expect(calls).toEqual([]);
    expect(names()).toEqual(["Project p1", "Project p2", "Project p3"]);
  });

  it("sends nothing for a project that is no longer in the list", async () => {
    await renderPage([group("a")], three());
    await drop("gone", "a", 0, "a", 2);
    expect(calls).toEqual([]);
  });

  it("ignores a second drop while the first save is in flight", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await renderPage([group("a")], three(), async () => { await gate; return okPosition(); });
    await drop("p1", "a", 0, "a", 2);
    await drop("p2", "a", 0, "a", 1);
    expect(calls).toHaveLength(1);
    await act(async () => { release(); });
  });
});

describe("ProjectsPage grid view and permissions", () => {
  it("a same-group drop in grid view makes no call and keeps the order", async () => {
    localStorage.setItem("chorus_projects_view_mode", "grid");
    await renderPage([group("a")], three());
    await drop("p1", "a", 0, "a", 2);
    expect(calls).toEqual([]);
    expect([...new Set(names())]).toEqual(["Project p1", "Project p2", "Project p3"]); // grid renders a mobile row and a desktop card per project
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("reorders in grid view on a narrow screen, where the grid renders as a list", async () => {
    localStorage.setItem("chorus_projects_view_mode", "grid");
    viewport.mobile = true;
    await renderPage([group("a")], three());
    await drop("p1", "a", 0, "a", 1);
    expect(calls).toEqual([{ url: "/api/projects/p1/position", method: "PATCH", body: { afterProjectUuid: "p2" } }]);
  });

  it("disables dragging for projects the user cannot manage", async () => {
    await renderPage([group("a")], [project("p1", "a", 0), project("p2", "a", 1, false), project("u1", null, 0, false)]);
    expect(dnd.disabled.get("p1")).toBe(false);
    expect(dnd.disabled.get("p2")).toBe(true);
    expect(dnd.disabled.get("u1")).toBe(true);
  });
});

describe("ProjectsPage cross-group project drop", () => {
  it("ignores a cross-group drop while a reorder save is in flight", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await renderPage([group("a"), group("b")], [project("p1", "a", 0), project("p2", "a", 1), project("t1", "b", 0)], async () => { await gate; return okPosition(); });
    await drop("p1", "a", 0, "a", 1);
    await drop("p2", "a", 0, "b", 0);
    expect(screen.queryByTestId("move-dialog")).toBeNull();
    await act(async () => { release(); });
  });

  const moveBody = () => calls.find((c) => c.url.endsWith("/group"))!;

  it.each([
    ["the first slot", 0, null],
    ["the middle", 1, "t1"],
    ["the last slot", 2, "t2"],
  ])("opens the confirmation, never the position API, and sends the drop slot (%s) on confirm", async (_n, to, after) => {
    await renderPage([group("a"), group("b")], [project("p1", "a", 0), project("t1", "b", 0), project("t2", "b", 1)]);
    await drop("p1", "a", 0, "b", to);
    const dialog = await screen.findByTestId("move-dialog");
    expect(dialog.getAttribute("data-project")).toBe("p1");
    expect(dialog.getAttribute("data-target")).toBe("b");
    expect(calls).toEqual([]);
    await act(async () => { screen.getByText("confirm").click(); });
    expect(calls.map((c) => c.url)).toEqual(["/api/projects/p1/group"]);
    expect(moveBody().body).toEqual({ groupUuid: "b", confirmationToken: "tok", afterProjectUuid: after });
    expect(calls.some((c) => c.url.includes("/position"))).toBe(false);
  });

  it("sends no anchor from grid view, which has no drop position", async () => {
    localStorage.setItem("chorus_projects_view_mode", "grid");
    await renderPage([group("a"), group("b")], [project("p1", "a", 0), project("t1", "b", 0), project("t2", "b", 1)]);
    await drop("p1", "a", 0, "b", 1);
    await screen.findByTestId("move-dialog");
    await act(async () => { screen.getByText("confirm").click(); });
    expect(moveBody().body).toEqual({ groupUuid: "b", confirmationToken: "tok" });
  });

  it("drops into an empty Ungrouped at the first slot", async () => {
    await renderPage([group("a")], [project("p1", "a", 0)]);
    await drop("p1", "a", 0, "__ungrouped__", 0);
    await screen.findByTestId("move-dialog");
    await act(async () => { screen.getByText("confirm").click(); });
    expect(moveBody().body).toEqual({ groupUuid: null, confirmationToken: "tok", afterProjectUuid: null });
  });
});
