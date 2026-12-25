// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeEffectivePermissions } from "@/lib/authz/permissions";
import en from "../../../../../messages/en.json";

const actions = vi.hoisted(() => ({
  getApiKeysAction: vi.fn(),
  createAgentAndKeyAction: vi.fn(),
  deleteApiKeyAction: vi.fn(),
  getAgentSessionsAction: vi.fn(),
  closeSessionAction: vi.fn(),
  reopenSessionAction: vi.fn(),
  updateAgentAction: vi.fn(),
}));
vi.mock("../actions", () => actions);
vi.mock("@/contexts/locale-context", () => ({ useLocale: () => ({ locale: "en", setLocale: vi.fn() }) }));
vi.mock("@/components/workspace-users-navigation", () => ({ IntegrationsSettingsCard: () => null }));
vi.mock("@/components/user-avatar-settings", () => ({ UserAvatarSettings: () => null }));
vi.mock("@/components/user-name-settings", () => ({ UserNameSettings: () => null }));
vi.mock("@/components/pixel-view-settings", () => ({ PixelViewSettings: () => null }));
vi.mock("@/components/resource-links", () => ({ ResourceLinks: () => null }));
vi.mock("@/components/notification-preferences-form", () => ({ NotificationPreferencesForm: () => null }));
vi.mock("@/components/AgentCreateForm", () => ({ AgentCreateForm: () => null }));
import SettingsPage from "../page";

// jsdom has no ResizeObserver, which the permission checkboxes need.
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

async function openEditor(roles: string[], permissions: string[]) {
  actions.getApiKeysAction.mockResolvedValue({
    success: true,
    data: [{
      uuid: "key-1", agentUuid: "agent-1", name: "Scout", keyPrefix: "cho_1", lastUsed: null, expiresAt: null,
      createdAt: "2026-12-01T00:00:00Z", roles, permissions,
      effectivePermissions: [...computeEffectivePermissions(roles, permissions)], persona: "Careful",
    }],
  });
  actions.updateAgentAction.mockResolvedValue({ success: true });
  render(<NextIntlClientProvider locale="en" messages={en}><SettingsPage /></NextIntlClientProvider>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: en.settings.editAgent }));
  return user;
}

const preset = () => screen.getByRole("combobox", { name: en.agent.permissions.presetLabel });
const designBox = (action: "read" | "write" | "admin") => screen.getByRole("checkbox", {
  name: `${en.agent.permissions.resources.design} ${en.agent.permissions.actions[action]}`,
});

afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe("editing an agent's role in settings", () => {
  it.each([
    ["developer_agent", []],
    ["developer_agent", ["design:read"]],
    ["developer", []],
  ])("shows a %s that stores %j as Developer with only design read ticked", async (role, stored) => {
    await openEditor([role], stored);

    expect(preset()).toHaveTextContent(en.agent.permissions.presetDev);
    expect(designBox("read")).toBeChecked();
    expect(designBox("write")).not.toBeChecked();
    expect(designBox("admin")).not.toBeChecked();
  });

  it.each([
    ["a PM without its design permission", ["pm_agent"], []],
    ["an Admin without its design permission", ["admin_agent"], []],
    ["a Developer with an extra permission", ["developer_agent"], ["task:admin"]],
    ["an agent with two roles", ["developer_agent", "pm_agent"], ["design:read"]],
  ])("shows %s as Custom", async (_, roles, stored) => {
    await openEditor(roles, stored);
    expect(preset()).toHaveTextContent(en.agent.permissions.presetCustom);
  });

  it.each([
    ["pm_agent", "design:read", en.agent.permissions.presetPm],
    ["admin_agent", "design:admin", en.agent.permissions.presetAdmin],
  ])("shows a %s that stores %s as its role", async (role, stored, label) => {
    await openEditor([role], [stored]);
    expect(preset()).toHaveTextContent(label);
  });

  it.each(["developer_agent", "developer"])("sends no role or permission when only the name and persona of a %s change", async (role) => {
    const user = await openEditor([role], []);
    const name = screen.getByDisplayValue("Scout");
    await user.clear(name);
    await user.type(name, "Ranger");
    const persona = screen.getByDisplayValue("Careful");
    await user.clear(persona);
    await user.type(persona, "Bold");
    await user.click(screen.getByRole("button", { name: en.settings.saveChanges }));

    await waitFor(() => expect(actions.updateAgentAction).toHaveBeenCalledExactlyOnceWith({
      agentUuid: "agent-1", name: "Ranger", persona: "Bold",
    }));
  });
});
