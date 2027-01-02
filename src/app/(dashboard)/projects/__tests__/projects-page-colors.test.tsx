// @vitest-environment jsdom
// The project list: progress has a color only when it is complete, and the marks "Empty" and "Complete"
// are pills of a state with an outline.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { ICON_COLORS } from "@/lib/icon-colors";

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: () => {} }));
vi.mock("@/contexts/project-quick-access-context", () => ({
  useProjectQuickAccess: () => ({ isPinned: () => false, pin: vi.fn(), unpin: vi.fn() }),
}));
vi.mock("@/components/create-project-dialog", () => ({ CreateProjectDialog: () => null }));
vi.mock("@/components/create-project-group-dialog", () => ({ CreateProjectGroupDialog: () => null }));
vi.mock("@/components/move-project-confirm-dialog", () => ({ MoveProjectConfirmDialog: () => null }));

import ProjectsPage from "../page";

const project = (name: string, tasks: number, doneTasks: number) => ({
  uuid: name, name, description: null, groupUuid: null, visibility: "public",
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  counts: { ideas: 0, documents: 0, tasks, doneTasks, proposals: 0 },
});

beforeEach(() => {
  localStorage.setItem("chorus_projects_expanded_groups", JSON.stringify(["__ungrouped__"]));
  globalThis.fetch = vi.fn(async (url: string) => {
    const body = String(url).startsWith("/api/projects")
      ? { success: true, data: { data: [project("Alpha", 4, 4), project("Beta", 4, 1), project("Docs", 0, 0)] } }
      : String(url).startsWith("/api/project-groups") ? { success: true, data: { groups: [] } } : { success: true, data: { data: [] } };
    return { json: async () => body } as Response;
  }) as unknown as typeof fetch;
});
afterEach(cleanup);

// The row or card of a project: the closest part that holds its progress bars.
const entry = (name: string) => {
  let part = screen.getByText(name) as HTMLElement;
  while (!part.querySelector("[data-slot=progress]")) part = part.parentElement!;
  return part;
};
const classes = (element: Element) => element.className.split(" ");

describe.each(["list", "grid"])("the project %s", (viewMode) => {
  beforeEach(async () => {
    localStorage.setItem("chorus_projects_view_mode", viewMode);
    render(<ProjectsPage />);
    await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());
  });

  it.each([
    ["Alpha", "100%", true],
    ["Beta", "25%", false],
    ["Docs", "0%", false],
  ])("shows the progress of %s (%s) in green only when it is complete", (name, percent, complete) => {
    const part = entry(name);
    const bars = [...part.querySelectorAll("[data-slot=progress]")];
    expect(bars.length).toBeGreaterThan(0);
    for (const bar of bars) {
      // The track is the one of the shared bar, and the bar has the main color unless it is complete.
      expect(classes(bar)).toContain("bg-secondary");
      expect(classes(bar).includes("[--progress-indicator:var(--success-text)]")).toBe(complete);
      expect(bar.getAttribute("style")).toBeNull();
    }
    const numbers = [...part.querySelectorAll("span")].filter((span) => span.textContent === percent);
    expect(numbers.length).toBeGreaterThan(0);
    for (const number of numbers) {
      expect(classes(number)).toContain(complete ? "text-success-text" : "text-muted-foreground");
      expect(number.getAttribute("style")).toBeNull();
    }
  });

  it("marks a complete and an empty project with a pill that has its outline", () => {
    const complete = screen.getAllByText("projects.complete");
    const empty = screen.getAllByText("projects.empty");
    expect(complete.every((mark) => entry("Alpha").contains(mark))).toBe(true);
    expect(empty.every((mark) => entry("Docs").contains(mark))).toBe(true);
    expect(entry("Beta").querySelector("[data-slot=badge]")).toBeNull();
    for (const mark of complete) expect(classes(mark)).toEqual(expect.arrayContaining(["border-success-border", "bg-success-surface", "text-success-text"]));
    for (const mark of empty) expect(classes(mark)).toEqual(expect.arrayContaining(["border-border", "bg-secondary", "text-muted-foreground"]));
    for (const mark of [...complete, ...empty]) expect(classes(mark).filter((name) => name === "border-0" || /^dark:(?:bg|text|border)-/.test(name))).toEqual([]);
  });

  it("gives each project icon one of the eight color pairs", () => {
    for (const name of ["Alpha", "Beta", "Docs"]) {
      const icon = entry(name).querySelector<HTMLElement>(".project-icon")!;
      const pair = ICON_COLORS.find(({ variables }) => variables.surface === icon.style.getPropertyValue("--icon-bg"))!;
      expect(pair).toBeDefined();
      expect(icon.style.getPropertyValue("--icon-text")).toBe(pair.variables.text);
    }
  });
});

describe("the handle that moves a project group", () => {
  it("has the full gray of secondary text, and the usual text color under the pointer", async () => {
    const group = { uuid: "g1", name: "Shop", description: null, projectCount: 0, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", visibility: "public", canManage: true };
    const list = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string) =>
      String(url).startsWith("/api/project-groups") ? ({ json: async () => ({ success: true, data: { groups: [group] } }) } as Response) : list(url)) as unknown as typeof fetch;
    render(<ProjectsPage />);

    const handle = await screen.findByTestId("group-drag-handle");
    expect(classes(handle)).toEqual(expect.arrayContaining(["text-muted-foreground", "hover:text-foreground"]));
    // A role with an opacity is weaker than the role: "muted-foreground/60" was under 3 to 1 in the light theme.
    expect(classes(handle).filter((name) => /text-[a-z-]+\/|opacity-/.test(name))).toEqual([]);
  });
});
