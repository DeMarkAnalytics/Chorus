// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  authFetch: vi.fn(),
  pathname: "/projects",
  recordVisit: vi.fn(async () => {}),
  realQuickAccess: false,
  wrapper: ({ children }: { children?: ReactNode }) => <>{children}</>,
  nothing: () => null,
}));
vi.mock("next/navigation", () => ({ usePathname: () => mocks.pathname }));
vi.mock("next/link", () => import("@/__test-utils__/next-link"));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("@/lib/auth-client", () => ({ authFetch: mocks.authFetch, logout: vi.fn(), clearUserManager: vi.fn() }));
vi.mock("@/contexts/auth-context", () => ({ AuthProvider: mocks.wrapper }));
vi.mock("@/contexts/realtime-context", () => ({ RealtimeProvider: mocks.wrapper, useRealtimeEntityTypeEvent: mocks.nothing }));
vi.mock("@/contexts/agent-presence-context", () => ({ AgentPresenceProvider: mocks.wrapper }));
vi.mock("@/contexts/pixel-activity-context", () => ({ PixelActivityProvider: mocks.wrapper }));
vi.mock("@/contexts/pixel-view-preference-context", () => ({ PixelViewPreferenceProvider: mocks.wrapper }));
vi.mock("@/contexts/unsent-text-context", () => ({ UnsentTextProvider: mocks.wrapper }));
vi.mock("@/contexts/notification-context", () => ({ NotificationProvider: mocks.wrapper }));
vi.mock("@/contexts/pending-count-context", () => ({ PendingCountProvider: mocks.wrapper }));
vi.mock("@/contexts/dashboard-event-context", () => ({ DashboardEventProvider: mocks.wrapper }));
vi.mock("@/contexts/project-quick-access-context", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/contexts/project-quick-access-context")>();
  return {
    ProjectQuickAccessProvider: (props: { children: ReactNode }) =>
      mocks.realQuickAccess ? <real.ProjectQuickAccessProvider {...props} /> : props.children,
    useProjectQuickAccess: () => mocks.realQuickAccess ? real.useProjectQuickAccess() : {
      recordVisit: mocks.recordVisit,
      pinned: [{ uuid: "pinned", name: "Customer portal", groupUuid: null, groupName: null }],
      recent: [{ uuid: "recent", name: "Newsletter", groupUuid: null, groupName: null }],
    },
  };
});
vi.mock("@/components/page-transition", () => ({ PageTransition: mocks.wrapper }));
vi.mock("@/components/pixel-canvas-widget", () => ({ PixelCanvasWidget: mocks.nothing }));
vi.mock("@/components/user-identity-avatar", () => ({ UserIdentityAvatar: mocks.nothing }));
vi.mock("@/components/user-identity-name", () => ({ UserIdentityName: mocks.nothing }));
vi.mock("@/components/daemon-presence-entry", () => ({ DaemonPresenceEntry: mocks.nothing }));
vi.mock("@/components/sidebar-preferences", () => ({ SidebarPreferences: mocks.nothing }));
vi.mock("@/components/workspace-users-navigation", () => ({ WorkspaceUsersNavigation: mocks.nothing }));
vi.mock("@/components/agent-presence", () => ({ AgentConnectionsModal: mocks.nothing }));
vi.mock("@/components/pending-nav-badge", () => ({ PendingNavBadge: () => <span data-testid="pending-count" /> }));
vi.mock("@/components/pending-header-button", () => ({ PendingHeaderButton: mocks.nothing }));
vi.mock("@/components/notification-bell", () => ({ NotificationBell: mocks.nothing }));
vi.mock("@/components/global-search", () => ({
  GlobalSearch: ({ currentProjectName, currentGroupName }: { currentProjectName?: string; currentGroupName?: string }) => (
    <i data-testid="search" data-project={currentProjectName} data-group={currentGroupName} />
  ),
}));
vi.mock("@/components/swarm/swarm-modal-context", () => ({
  SwarmModalProvider: ({ children }: { children?: ReactNode }) => <div data-testid="swarm-provider">{children}</div>,
}));
vi.mock("@/components/swarm/swarm-run-modal", () => ({ SwarmRunModal: () => <div data-testid="swarm-run" /> }));
vi.mock("@/components/swarm/swarm-plan-dialog", () => ({ SwarmPlanDialog: () => <div data-testid="swarm-plan" /> }));
vi.mock("@/components/source-code-notice", () => ({ SourceCodeNotice: mocks.nothing }));

import DashboardLayout from "../layout";

const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const PROJECT_B = "22222222-2222-4222-8222-222222222222";
const PROJECTS = [en.nav.projects, "/projects"];
const BELOW_PROJECTS = [
  [en.nav.pending, "/pending"],
  [en.nav.agents, "/agents"],
  [en.nav.schedules, "/schedules"],
];
const MAIN_FOUR = [PROJECTS, ...BELOW_PROJECTS];
const projectOptions = (uuid: string) => [
  [en.nav.overview, `/projects/${uuid}/dashboard`],
  [en.nav.documents, `/projects/${uuid}/documents`],
  [en.nav.proposals, `/projects/${uuid}/proposals`],
  [en.nav.tasks, `/projects/${uuid}/tasks`],
  [en.nav.graph, `/projects/${uuid}/graph`],
  [en.nav.activity, `/projects/${uuid}/activity`],
];
const insideProject = (uuid: string) => [PROJECTS, ...projectOptions(uuid), ...BELOW_PROJECTS];

// Answers by URL. A URL that is not listed never answers, like a slow request.
let replies: Record<string, unknown>;
const project = (uuid: string, name: string, groupUuid: string | null = null) => ({ uuid, name, groupUuid });

const tree = () => (
  <NextIntlClientProvider locale="en" messages={en} timeZone="UTC"><DashboardLayout>page</DashboardLayout></NextIntlClientProvider>
);
async function open(pathname: string) {
  mocks.pathname = pathname;
  const view = render(tree());
  await screen.findByRole("navigation");
  return {
    goTo(next: string) {
      mocks.pathname = next;
      view.rerender(tree());
    },
  };
}
const links = (root: HTMLElement) =>
  within(root).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]);
const linksWith = (root: HTMLElement, selector: string) =>
  within(root).getAllByRole("link").filter((link) => link.querySelector(selector)).map((link) => link.textContent);
// The selected entry: the fill of the sidebar's accent role, and the word in the role that belongs on that fill.
const highlighted = (root: HTMLElement) => linksWith(root, ".bg-sidebar-accent");
const inSelectedWord = (root: HTMLElement) => linksWith(root, ".text-sidebar-accent-foreground.hover\\:text-sidebar-accent-foreground");
const inActiveColor = (root: HTMLElement) => linksWith(root, ".font-medium:has(svg.text-primary)");
// An entry in the usual text color, without the fill of the selected entry.
const inTextColor = (root: HTMLElement) => linksWith(root, ".text-foreground.font-medium:not(:has(.bg-sidebar-accent))");
// The project or group name that the search in the sidebar and the one in the phone header get.
const searchNames = (kind: "project" | "group" = "project") => screen.getAllByTestId("search").map((search) => search.dataset[kind]);
// The pinned and recent projects, shown as an open list: a title that is not a control, and every row.
function expectOpenProjectList(root: HTMLElement) {
  const title = within(root).getByText(en.quickAccess.title);
  expect(title.closest("button")).toBeNull();
  const rows = links(title.parentElement!);
  expect(rows.map(([, href]) => href)).toEqual(["/projects/pinned/dashboard", "/projects/recent/dashboard"]);
  expect(title.parentElement).toHaveTextContent(/Customer portal.*Newsletter/);
  return title;
}

beforeEach(() => {
  replies = {
    "/api/session": { user: { uuid: "member", email: "member@example.test", name: "Member" }, company: { uuid: "company" } },
  };
  mocks.authFetch.mockImplementation((url: string) =>
    url in replies ? Promise.resolve(Response.json({ success: true, data: replies[url] })) : new Promise(() => {}));
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
});

afterEach(() => {
  cleanup();
  mocks.realQuickAccess = false;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("outside a project", () => {
  it.each([...MAIN_FOUR, [en.nav.agents, `/agents/${PROJECT_A}`]])("marks %s and shows the project list on %s", async (label, pathname) => {
    await open(pathname);

    const nav = screen.getByRole("navigation");
    expect(links(nav)).toEqual(MAIN_FOUR);
    expect(highlighted(nav)).toEqual([label]);
    expect(inSelectedWord(nav)).toEqual([label]);
    expect(inActiveColor(nav)).toEqual([label]);
    expect(inTextColor(nav)).toEqual([]);
    expectOpenProjectList(document.body);
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(screen.queryByTestId("project-name-row")).not.toBeInTheDocument();
  });
});

describe("inside a project", () => {
  it("shows the project name and its options between Projects and Pending", async () => {
    replies[`/api/projects/${PROJECT_A}`] = project(PROJECT_A, "Website relaunch");
    await open(`/projects/${PROJECT_A}/dashboard`);

    const options = await screen.findByRole("group", { name: "Website relaunch" });
    expect(links(options)).toEqual(projectOptions(PROJECT_A));
    const nav = screen.getByRole("navigation");
    expect(links(nav)).toEqual(insideProject(PROJECT_A));
    expect(within(screen.getByRole("link", { name: en.nav.pending })).getByTestId("pending-count")).toBeInTheDocument();
    const inOrder = [
      screen.getByRole("link", { name: en.nav.projects }), screen.getByText("Website relaunch"), options,
      screen.getByRole("link", { name: en.nav.schedules }), expectOpenProjectList(document.body),
    ];
    for (const [i, element] of inOrder.slice(1).entries()) {
      expect(inOrder[i].compareDocumentPosition(element)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
    expect(mocks.recordVisit.mock.calls).toEqual([[PROJECT_A]]);
  });

  it.each(projectOptions(PROJECT_A))("highlights only %s on its page and keeps Projects in the active color", async (label, href) => {
    await open(href);

    const nav = screen.getByRole("navigation");
    expect(links(nav)).toHaveLength(10);
    expect(highlighted(nav)).toEqual([label]);
    expect(inSelectedWord(nav)).toEqual([label]);
    expect(inActiveColor(nav)).toEqual([en.nav.projects, label]);
    expect(inTextColor(nav)).toEqual([en.nav.projects]);
  });

  it("keeps the space of the project name while it loads", async () => {
    await open(`/projects/${PROJECT_A}/dashboard`);

    const row = screen.getByTestId("project-name-row");
    expect(row).toBeEmptyDOMElement();
    expect(row).toHaveClass("h-8");
    const options = screen.getByRole("group");
    expect(links(options)).toEqual(projectOptions(PROJECT_A));
    expect(options).not.toHaveAttribute("aria-labelledby");
  });

  it("keeps the space empty and the options in place when the project can't be loaded", async () => {
    replies[`/api/projects/${PROJECT_A}`] = project(PROJECT_A, "Website relaunch");
    const { goTo } = await open(`/projects/${PROJECT_A}/dashboard`);
    await screen.findByText("Website relaunch");
    const answered = vi.fn(async () => Response.json({ success: false }, { status: 500 }));
    mocks.authFetch.mockImplementation(answered);

    goTo(`/projects/${PROJECT_B}/dashboard`);
    await vi.waitFor(() => expect(answered).toHaveBeenCalledWith(`/api/projects/${PROJECT_B}`));
    await act(() => answered.mock.results[0].value);

    expect(searchNames()).toEqual([undefined, undefined]);
    expect(screen.getByTestId("project-name-row")).toBeEmptyDOMElement();
    expect(links(screen.getByRole("group"))).toEqual(projectOptions(PROJECT_B));
  });

  it("drops the old project name at once when another project opens", async () => {
    replies[`/api/projects/${PROJECT_A}`] = project(PROJECT_A, "Website relaunch");
    const { goTo } = await open(`/projects/${PROJECT_A}/dashboard`);
    await screen.findByText("Website relaunch");
    expect(searchNames()).toEqual(["Website relaunch", "Website relaunch"]);

    goTo(`/projects/${PROJECT_B}/dashboard`);

    expect(screen.queryByText("Website relaunch")).not.toBeInTheDocument();
    expect(searchNames()).toEqual([undefined, undefined]);
    expect(links(screen.getByRole("group"))).toEqual(projectOptions(PROJECT_B));
  });

  it("does not show the old project's list under the new project name", async () => {
    replies[`/api/projects/${PROJECT_A}`] = project(PROJECT_A, "Website relaunch", "group-a");
    replies["/api/project-groups/group-a"] = { projects: [{ uuid: "sibling", name: "Spring campaign" }] };
    replies[`/api/projects/${PROJECT_B}`] = project(PROJECT_B, "Mobile app", "group-b");
    const { goTo } = await open(`/projects/${PROJECT_A}/dashboard`);
    await vi.waitFor(() => {
      fireEvent.click(screen.getByRole("button", { name: "Website relaunch" }));
      expect(screen.getByText("Spring campaign")).toBeInTheDocument();
    });

    goTo(`/projects/${PROJECT_B}/dashboard`);

    await screen.findByRole("group", { name: "Mobile app" });
    expect(screen.queryByText("Spring campaign")).not.toBeInTheDocument();
  });

  it.each([
    ["straight to another project", [PROJECT_B]],
    ["to another project over a page outside", [null, PROJECT_B]],
    ["out of the project and back", [null, PROJECT_A]],
  ])("closes the list under the project name on the way %s", async (_way, stops) => {
    replies[`/api/projects/${PROJECT_A}`] = project(PROJECT_A, "Website relaunch", "group");
    replies[`/api/projects/${PROJECT_B}`] = project(PROJECT_B, "Mobile app", "group");
    replies["/api/project-groups/group"] = { projects: [project(PROJECT_A, "Website relaunch"), project(PROJECT_B, "Mobile app"), { uuid: "sibling", name: "Spring campaign" }] };
    const arrow = () => vi.waitFor(() => expect(screen.getByTestId("project-name-row").querySelector("svg")).toBeInTheDocument());
    const { goTo } = await open(`/projects/${PROJECT_A}/dashboard`);
    await arrow();
    fireEvent.click(screen.getByRole("button", { name: "Website relaunch" }));
    expect(screen.getByText("Spring campaign")).toBeInTheDocument();

    for (const uuid of stops) goTo(uuid ? `/projects/${uuid}/dashboard` : "/agents");

    await arrow();
    expect(screen.queryByText("Spring campaign")).not.toBeInTheDocument();
  });

  it("records a visit each time a project is opened, but not for its other pages", async () => {
    const { goTo } = await open(`/projects/${PROJECT_A}/dashboard`);
    goTo(`/projects/${PROJECT_A}/tasks`);
    expect(mocks.recordVisit.mock.calls).toEqual([[PROJECT_A]]);

    goTo("/projects");
    goTo(`/projects/${PROJECT_A}/dashboard`);
    expect(mocks.recordVisit.mock.calls).toEqual([[PROJECT_A], [PROJECT_A]]);

    goTo(`/projects/${PROJECT_B}/dashboard`);
    expect(mocks.recordVisit.mock.calls).toEqual([[PROJECT_A], [PROJECT_A], [PROJECT_B]]);
  });

  it("brings a project removed from Recent back when it is opened again", async () => {
    mocks.realQuickAccess = true;
    let recent: ReturnType<typeof project>[] = [];
    const answer = mocks.authFetch.getMockImplementation()!;
    mocks.authFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (!url.startsWith("/api/project-visits")) return answer(url);
      const { projectUuid } = JSON.parse(String(init?.body ?? "{}"));
      if (init?.method === "POST" && url === "/api/project-visits/visit") recent = [project(projectUuid, "Website relaunch")];
      if (init?.method === "DELETE" && url === "/api/project-visits") recent = recent.filter(({ uuid }) => uuid !== projectUuid);
      return Promise.resolve(Response.json({ success: true, data: { pinned: [], recent } }));
    });
    const row = { name: /Website relaunch$/ };
    const { goTo } = await open(`/projects/${PROJECT_A}/dashboard`);
    await screen.findByRole("link", row);

    goTo("/projects");
    fireEvent.keyDown(screen.getByRole("button", { name: /Website relaunch/ }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: en.quickAccess.removeFromRecent }));
    await vi.waitFor(() => expect(screen.queryByRole("link", row)).not.toBeInTheDocument());

    goTo(`/projects/${PROJECT_A}/dashboard`);
    expect(await screen.findByRole("link", row)).toBeInTheDocument();
  });

  it("shows the same content in the phone menu", async () => {
    replies[`/api/projects/${PROJECT_A}`] = project(PROJECT_A, "Website relaunch");
    await open(`/projects/${PROJECT_A}/tasks`);
    await screen.findByText("Website relaunch");
    fireEvent.click(screen.getByRole("button", { name: en.nav.openMenu }));

    const menu = await screen.findByRole("dialog");
    expect(links(within(menu).getByRole("navigation"))).toEqual(insideProject(PROJECT_A));
    expect(links(within(menu).getByRole("group", { name: "Website relaunch" }))).toEqual(projectOptions(PROJECT_A));
    expect(highlighted(within(menu).getByRole("navigation"))).toEqual([en.nav.tasks]);
    expectOpenProjectList(menu);
  });
});

describe("the group name in the search", () => {
  const GROUP_A = PROJECT_A, GROUP_B = PROJECT_B;

  it.each([
    ["while the next group loads", () => new Promise<Response>(() => {})],
    ["when the next group can't be loaded", async () => Response.json({ success: false }, { status: 500 })],
  ])("is not the old group's %s", async (_when, answer) => {
    replies[`/api/project-groups/${GROUP_A}`] = { name: "Marketing" };
    const { goTo } = await open(`/project-groups/${GROUP_A}`);
    await vi.waitFor(() => expect(searchNames("group")).toEqual(["Marketing", "Marketing"]));
    mocks.authFetch.mockImplementation(answer);

    goTo(`/project-groups/${GROUP_B}`);
    await act(async () => {});

    expect(mocks.authFetch).toHaveBeenLastCalledWith(`/api/project-groups/${GROUP_B}`);
    expect(searchNames("group")).toEqual([undefined, undefined]);
  });

  it("stays right when the group that was left answers last", async () => {
    const late = Promise.withResolvers<Response>();
    const answer = mocks.authFetch.getMockImplementation()!;
    mocks.authFetch.mockImplementation((url: string) => (url === `/api/project-groups/${GROUP_A}` ? late.promise : answer(url)));
    replies[`/api/project-groups/${GROUP_B}`] = { name: "Research" };
    const { goTo } = await open(`/project-groups/${GROUP_A}`);

    goTo(`/project-groups/${GROUP_B}`);
    await vi.waitFor(() => expect(searchNames("group")).toEqual(["Research", "Research"]));
    await act(async () => late.resolve(Response.json({ success: true, data: { name: "Marketing" } })));

    expect(searchNames("group")).toEqual(["Research", "Research"]);
  });
});

it("mounts no swarm window, and not the provider that shows the swarm buttons", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  mocks.authFetch.mockImplementation(async () => Response.json({
    success: true, data: { user: { uuid: "member", email: "member@example.test", name: "Member" }, company: { uuid: "company" } },
  }));
  render(<NextIntlClientProvider locale="en" messages={en} timeZone="UTC"><DashboardLayout>page</DashboardLayout></NextIntlClientProvider>);

  expect(await screen.findByText("page")).toBeInTheDocument();
  await act(() => vi.dynamicImportSettled()); // the layout loads both windows on demand
  for (const part of ["swarm-provider", "swarm-run", "swarm-plan"]) expect(screen.queryByTestId(part)).not.toBeInTheDocument();
});
