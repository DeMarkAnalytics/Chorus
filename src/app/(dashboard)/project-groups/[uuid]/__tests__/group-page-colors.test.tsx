// @vitest-environment jsdom
// The page of a project group: the dot of an activity says what kind of item it is about, and the
// completion rate has a color only when everything is done.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const mockAuthFetch = vi.hoisted(() => vi.fn());

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("next/navigation", () => ({ useParams: () => ({ uuid: "group-1" }) }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/auth-client", () => ({ authFetch: mockAuthFetch }));
vi.mock("@/components/manage-project-group-dialog", () => ({ ManageProjectGroupDialog: () => null }));
vi.mock("@/components/create-project-dialog", () => ({ CreateProjectDialog: () => null }));

import ProjectGroupDashboardPage from "../page";

const KINDS = ["task", "idea", "proposal", "document", "comment"];
async function open(completionRate: number) {
  mockAuthFetch.mockResolvedValue({
    ok: true,
    json: async () => ({
      success: true,
      data: {
        group: { uuid: "group-1", name: "Group One", description: null },
        stats: { projectCount: 1, totalTasks: 8, completedTasks: 2, completionRate, openIdeas: 3, activeProposals: 1 },
        projects: [{ uuid: "p1", name: "Website relaunch", visibility: "public", taskCount: 8, completionRate }],
        recentActivity: KINDS.map((targetType) => ({
          uuid: `a-${targetType}`, projectUuid: "p1", projectName: "Website relaunch", targetType, targetUuid: "t", action: "created",
          createdAt: "2026-01-01T00:00:00.000Z",
        })),
      },
    }),
  });
  render(<ProjectGroupDashboardPage />);
  await screen.findAllByText("Group One");
}
afterEach(cleanup);

describe("the recent activity of a group", () => {
  it("gives each dot the color of its kind, and a gray one to a kind without a color", async () => {
    await open(25);

    const dots = screen.getAllByTestId("group-activity-dot");
    expect(dots.map((dot) => dot.className.split(" ").filter((name) => name.startsWith("bg-")))).toEqual([
      ["bg-kind-task"], ["bg-kind-idea"], ["bg-kind-proposal"], ["bg-kind-document"], ["bg-muted-foreground"],
    ]);
    for (const dot of dots) expect(dot.getAttribute("style")).toBeNull();
  });
});

describe("the completion rate of a group", () => {
  it.each([
    [0, "text-muted-foreground"],
    [25, "text-muted-foreground"],
    [100, "text-success-text"],
  ])("shows %s%% in %s", async (rate, color) => {
    await open(rate);

    const label = screen.getByText("groupDashboard.statCompletionRate");
    const value = [...label.parentElement!.querySelectorAll("*")].find((part) => part.textContent === `${rate}%` && part.children.length === 0)!;
    expect(value.className.split(" ").filter((name) => name.startsWith("text-") && !/^text-\[?\d/.test(name))).toEqual([color]);
  });
});
