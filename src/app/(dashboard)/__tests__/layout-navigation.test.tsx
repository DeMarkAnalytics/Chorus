// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  authFetch: vi.fn(),
  wrapper: ({ children }: { children?: ReactNode }) => <>{children}</>,
  nothing: () => null,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/projects" }));
vi.mock("next/link", () => import("@/__test-utils__/next-link"));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("@/lib/auth-client", () => ({ authFetch: mocks.authFetch, logout: vi.fn(), clearUserManager: vi.fn() }));
vi.mock("@/contexts/auth-context", () => ({ AuthProvider: mocks.wrapper }));
vi.mock("@/contexts/realtime-context", () => ({ RealtimeProvider: mocks.wrapper }));
vi.mock("@/contexts/agent-presence-context", () => ({ AgentPresenceProvider: mocks.wrapper }));
vi.mock("@/contexts/pixel-activity-context", () => ({ PixelActivityProvider: mocks.wrapper }));
vi.mock("@/contexts/pixel-view-preference-context", () => ({ PixelViewPreferenceProvider: mocks.wrapper }));
vi.mock("@/contexts/unsent-text-context", () => ({ UnsentTextProvider: mocks.wrapper }));
vi.mock("@/contexts/notification-context", () => ({ NotificationProvider: mocks.wrapper }));
vi.mock("@/contexts/pending-count-context", () => ({ PendingCountProvider: mocks.wrapper }));
vi.mock("@/contexts/dashboard-event-context", () => ({ DashboardEventProvider: mocks.wrapper }));
vi.mock("@/contexts/project-quick-access-context", () => ({
  ProjectQuickAccessProvider: mocks.wrapper, useProjectQuickAccess: () => ({ recordVisit: async () => {} }),
}));
vi.mock("@/components/page-transition", () => ({ PageTransition: mocks.wrapper }));
vi.mock("@/components/pixel-canvas-widget", () => ({ PixelCanvasWidget: mocks.nothing }));
vi.mock("@/components/user-identity-avatar", () => ({ UserIdentityAvatar: mocks.nothing }));
vi.mock("@/components/user-identity-name", () => ({ UserIdentityName: mocks.nothing }));
vi.mock("@/components/daemon-presence-entry", () => ({ DaemonPresenceEntry: mocks.nothing }));
vi.mock("@/components/sidebar-preferences", () => ({ SidebarPreferences: mocks.nothing }));
vi.mock("@/components/workspace-users-navigation", () => ({ WorkspaceUsersNavigation: mocks.nothing }));
vi.mock("@/components/agent-presence", () => ({ AgentConnectionsModal: mocks.nothing }));
vi.mock("@/components/pending-nav-badge", () => ({ PendingNavBadge: mocks.nothing }));
vi.mock("@/components/pending-header-button", () => ({ PendingHeaderButton: mocks.nothing }));
vi.mock("@/components/sidebar-project-quick-access", () => ({ SidebarProjectQuickAccess: mocks.nothing }));
vi.mock("@/components/notification-bell", () => ({ NotificationBell: mocks.nothing }));
vi.mock("@/components/global-search", () => ({ GlobalSearch: mocks.nothing }));
vi.mock("@/components/swarm/swarm-modal-context", () => ({
  SwarmModalProvider: ({ children }: { children?: ReactNode }) => <div data-testid="swarm-provider">{children}</div>,
}));
vi.mock("@/components/swarm/swarm-run-modal", () => ({ SwarmRunModal: () => <div data-testid="swarm-run" /> }));
vi.mock("@/components/swarm/swarm-plan-dialog", () => ({ SwarmPlanDialog: () => <div data-testid="swarm-plan" /> }));
vi.mock("@/components/source-code-notice", () => ({ SourceCodeNotice: mocks.nothing }));

import DashboardLayout from "../layout";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows Agents and Schedules in the navigation to every signed-in user", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  mocks.authFetch.mockImplementation(async () => Response.json({
    success: true, data: { user: { uuid: "member", email: "member@example.test", name: "Member" }, company: { uuid: "company" } },
  }));
  render(<NextIntlClientProvider locale="en" messages={en} timeZone="UTC"><DashboardLayout>page</DashboardLayout></NextIntlClientProvider>);

  expect(await screen.findByRole("link", { name: en.nav.agents })).toHaveAttribute("href", "/agents");
  expect(screen.getByRole("link", { name: en.nav.schedules })).toHaveAttribute("href", "/schedules");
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
