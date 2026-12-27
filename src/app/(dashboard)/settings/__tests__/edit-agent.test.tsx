// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { humanDesignPermissions } from "@/lib/authz/permissions";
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
// The role menu needs these two.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.scrollIntoView ??= () => {};

type Person = { workspaceAdmin?: boolean; designer?: boolean };

async function openEditor(roles: string[], permissions: string[], person: Person = { workspaceAdmin: true }) {
  actions.getApiKeysAction.mockResolvedValue({
    success: true,
    ownDesignPermissions: [...humanDesignPermissions(person)],
    data: [{
      uuid: "key-1", agentUuid: "agent-1", name: "Scout", keyPrefix: "cho_1", lastUsed: null, expiresAt: null,
      createdAt: "2026-12-01T00:00:00Z", roles, permissions,
      persona: "Careful",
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

  const ticked = () => (["read", "write", "admin"] as const).filter((action) => designBox(action).getAttribute("data-state") === "checked");
  const enabled = () => (["read", "write", "admin"] as const).filter((action) => !designBox(action).hasAttribute("disabled"));

  it.each([
    ["admin_agent", ["design:admin"], {}, ["read"], ["read"], en.agent.permissions.presetAdmin],
    ["designer_agent", [], {}, ["read"], ["read"], en.agent.permissions.presetDesigner],
    ["admin_agent", ["design:admin"], { designer: true }, ["read", "write"], ["read", "write"], en.agent.permissions.presetAdmin],
    ["admin_agent", ["design:admin"], { workspaceAdmin: true }, ["read", "write", "admin"], ["read", "write", "admin"], en.agent.permissions.presetAdmin],
  ])("shows a %s that stores %j with the design access of its owner (%j)", async (role, stored, person, shown, usable, label) => {
    await openEditor([role], stored, person);
    expect(preset()).toHaveTextContent(label);
    expect(ticked()).toEqual(shown);
    expect(enabled()).toEqual(usable);
  });

  it("keeps the stored design permissions the owner can't use when another box changes", async () => {
    const user = await openEditor(["developer_agent"], ["design:admin"], {});
    expect(preset()).toHaveTextContent(en.agent.permissions.presetCustom);
    expect(ticked()).toEqual(["read"]);
    await user.click(screen.getByRole("checkbox", { name: `${en.agent.permissions.resources.task} ${en.agent.permissions.actions.admin}` }));
    await user.click(screen.getByRole("button", { name: en.settings.saveChanges }));
    await waitFor(() => expect(actions.updateAgentAction).toHaveBeenCalledWith(expect.objectContaining({
      roles: [], permissions: expect.arrayContaining(["design:admin", "task:admin"]),
    })));
  });

  it("keeps showing the owner's design access after a role is saved", async () => {
    const user = await openEditor(["developer_agent"], [], {});
    expect(screen.getByRole("grid")).toHaveAccessibleDescription(en.agent.permissions.ownerLimit.viewOnly);
    await user.click(preset());
    await user.click(await screen.findByText(en.agent.permissions.presetAdmin, { selector: "span" }));
    expect(ticked()).toEqual(["read"]);
    await user.click(screen.getByRole("button", { name: en.settings.saveChanges }));
    await waitFor(() => expect(actions.updateAgentAction).toHaveBeenCalledWith(expect.objectContaining({ roles: ["admin_agent"], permissions: ["design:admin"] })));

    await user.click(await screen.findByRole("button", { name: en.settings.editAgent }));
    expect(preset()).toHaveTextContent(en.agent.permissions.presetAdmin);
    expect(ticked()).toEqual(["read"]);
  });
});
